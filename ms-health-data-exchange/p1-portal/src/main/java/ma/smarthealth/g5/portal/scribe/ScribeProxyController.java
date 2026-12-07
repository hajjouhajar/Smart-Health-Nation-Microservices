package ma.smarthealth.g5.portal.scribe;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.net.URI;
import java.time.Duration;
import java.util.List;
import ma.smarthealth.g5.portal.security.UserContextResolver;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.*;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.server.ResponseStatusException;

/** Same-origin facade of the existing Scribe API, including binary audio and PDF. */
@RestController
public class ScribeProxyController {
    private static final int MAX_REQUEST = 21 * 1024 * 1024;
    private final UserContextResolver users;
    private final RestClient client;
    private final String baseUrl;

    public ScribeProxyController(UserContextResolver users,
            @Value("${app.scribe.base-url:http://localhost:8015}") String baseUrl) {
        this.users = users;
        URI uri = URI.create(baseUrl);
        if (!List.of("http", "https").contains(uri.getScheme()) || uri.getHost() == null
                || uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null)
            throw new IllegalArgumentException("Invalid configured Medical Scribe URL");
        this.baseUrl = baseUrl.replaceAll("/+$", "");
        var factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(5));
        factory.setReadTimeout(Duration.ofSeconds(380));
        this.client = RestClient.builder().requestFactory(factory).build();
    }

    @RequestMapping(value = "/api/v1/scribe/**", method = {
            RequestMethod.GET, RequestMethod.POST, RequestMethod.PUT, RequestMethod.DELETE})
    public ResponseEntity<byte[]> forward(HttpServletRequest request, @AuthenticationPrincipal Jwt jwt,
            @RequestHeader(name = "X-Active-Hospital-Id", required = false) String hospital) throws IOException {
        var user = users.resolve(jwt, hospital, true);
        if (!user.roles().contains("MEDECIN"))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Physician required");
        String patient = request.getHeader("X-Patient-Ins");
        if (patient == null || !patient.matches("[A-Za-z0-9-]{3,64}"))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Selected patient required");
        String path = request.getRequestURI();
        if (!path.startsWith("/api/v1/scribe/") || path.contains("..") || path.contains("%") || path.contains("\\"))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid Scribe route");
        byte[] body = request.getInputStream().readNBytes(MAX_REQUEST + 1);
        if (body.length > MAX_REQUEST)
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "Audio request exceeds 21 MiB");
        URI target = URI.create(baseUrl + path + (request.getQueryString() == null ? "" : "?" + request.getQueryString()));
        try {
            var call = client.method(HttpMethod.valueOf(request.getMethod())).uri(target).headers(headers -> {
                headers.setBearerAuth(user.accessToken());
                headers.set("X-Active-Hospital-Id", user.activeHospitalId());
                headers.set("X-Patient-Ins", patient);
                for (String name : List.of("Content-Type", "Accept", "If-Match", "X-Scribe-Reformulation-Accepted")) {
                    String value = request.getHeader(name);
                    if (value != null) headers.set(name, value);
                }
            });
            if (body.length > 0) call.body(body);
            return call.exchange((sent, response) -> {
                HttpHeaders headers = new HttpHeaders();
                for (String name : List.of("Content-Type", "Content-Disposition", "ETag")) {
                    if (response.getHeaders().containsHeader(name)) headers.put(name, response.getHeaders().get(name));
                }
                headers.setCacheControl("no-store");
                return new ResponseEntity<>(response.getBody().readAllBytes(), headers, response.getStatusCode());
            });
        } catch (RestClientException e) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "Medical Scribe unavailable", e);
        }
    }
}
