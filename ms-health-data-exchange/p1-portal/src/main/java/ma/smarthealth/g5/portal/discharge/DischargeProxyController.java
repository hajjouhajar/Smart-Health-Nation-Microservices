package ma.smarthealth.g5.portal.discharge;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.net.URI;
import java.time.Duration;
import java.util.List;
import ma.smarthealth.g5.portal.security.UserContextResolver;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.server.ResponseStatusException;

/**
 * Same-origin facade forwarding P3 (/api/v1/discharge/**) and P4 (/api/reception/**)
 * calls to ms-hospital-discharge, including PDF invoice downloads.
 */
@RestController
public class DischargeProxyController {

    private static final int MAX_BODY_BYTES = 2 * 1024 * 1024;
    private final UserContextResolver users;
    private final RestClient client;
    private final String baseUrl;
    private final boolean mockAuthMode;

    public DischargeProxyController(
            UserContextResolver users,
            @Value("${app.discharge.base-url:http://localhost:8014}") String baseUrl,
            @Value("${app.auth.mode:oidc}") String authMode) {
        this.users = users;
        this.mockAuthMode = "mock".equalsIgnoreCase(authMode);
        URI uri = URI.create(baseUrl);
        if (!List.of("http", "https").contains(uri.getScheme()) || uri.getHost() == null
                || uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null) {
            throw new IllegalArgumentException("Invalid configured Hospital Discharge URL");
        }
        this.baseUrl = baseUrl.replaceAll("/+$", "");
        var factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(5));
        factory.setReadTimeout(Duration.ofSeconds(30));
        this.client = RestClient.builder().requestFactory(factory).build();
    }

    @RequestMapping(value = "/api/v1/discharge/**", method = {
            RequestMethod.GET, RequestMethod.POST, RequestMethod.PUT, RequestMethod.DELETE})
    public ResponseEntity<byte[]> forwardDoctor(
            HttpServletRequest request,
            @AuthenticationPrincipal Jwt jwt,
            @RequestHeader(name = "X-Active-Hospital-Id", required = false) String hospital) throws IOException {
        var user = users.resolve(jwt, hospital, true);
        if (!user.roles().contains("MEDECIN")) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Physician role required");
        }
        return forward(request, user.accessToken(), "MEDECIN", "DOC-LOCAL-001", "HOSP-001");
    }

    @RequestMapping(value = "/api/reception/**", method = {
            RequestMethod.GET, RequestMethod.POST, RequestMethod.PUT, RequestMethod.DELETE})
    public ResponseEntity<byte[]> forwardReceptionist(
            HttpServletRequest request,
            @AuthenticationPrincipal Jwt jwt,
            @RequestHeader(name = "X-Active-Hospital-Id", required = false) String hospital) throws IOException {
        var user = users.resolve(jwt, hospital, true);
        if (!user.roles().contains("RECEPTIONNISTE")) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Receptionist role required");
        }
        return forward(request, user.accessToken(), "RECEPTIONNISTE", "REC-LOCAL-001", "CHU-TET-01");
    }

    private ResponseEntity<byte[]> forward(
            HttpServletRequest request,
            String bearerToken,
            String localRole,
            String localUid,
            String localHospital) throws IOException {
        String path = request.getRequestURI();
        if ((!path.startsWith("/api/v1/discharge") && !path.startsWith("/api/reception"))
                || path.contains("..") || path.contains("%") || path.contains("\\")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid Discharge route");
        }
        byte[] body = request.getInputStream().readNBytes(MAX_BODY_BYTES + 1);
        if (body.length > MAX_BODY_BYTES) {
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "Request body too large");
        }
        URI target = URI.create(baseUrl + path + (request.getQueryString() == null ? "" : "?" + request.getQueryString()));
        try {
            var call = client.method(HttpMethod.valueOf(request.getMethod())).uri(target).headers(headers -> {
                if (mockAuthMode) {
                    headers.set("X-Local-Role", localRole);
                    headers.set("X-User-Uid", localUid);
                    headers.set("X-User-Roles", localRole);
                    headers.set("X-Active-Hospital", localHospital);
                } else {
                    headers.setBearerAuth(bearerToken);
                }
                for (String name : List.of("Content-Type", "Accept")) {
                    String value = request.getHeader(name);
                    if (value != null) {
                        headers.set(name, value);
                    }
                }
            });
            if (body.length > 0) {
                call.body(body);
            }
            return call.exchange((sent, response) -> {
                HttpHeaders headers = new HttpHeaders();
                for (String name : List.of("Content-Type", "Content-Disposition")) {
                    if (response.getHeaders().containsHeader(name)) {
                        headers.put(name, response.getHeaders().get(name));
                    }
                }
                headers.setCacheControl("no-store");
                return new ResponseEntity<>(response.getBody().readAllBytes(), headers, response.getStatusCode());
            });
        } catch (RestClientException e) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "Service Hospital Discharge indisponible (8014)", e);
        }
    }
}
