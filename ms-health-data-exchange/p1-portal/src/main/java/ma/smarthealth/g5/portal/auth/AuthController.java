package ma.smarthealth.g5.portal.auth;

import java.time.Instant;
import java.net.URI;
import java.util.List;
import java.util.Map;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import ma.smarthealth.g5.portal.security.UserContext;
import ma.smarthealth.g5.portal.security.UserContextResolver;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.http.HttpStatus;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtException;
import org.springframework.security.oauth2.jose.jws.MacAlgorithm;
import org.springframework.security.oauth2.jwt.JwsHeader;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtClaimsSet;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {
    private static final long TOKEN_TTL_SECONDS = 1800;
    private final String authMode;
    private final String g4Mode;
    private final JwtEncoder jwtEncoder;
    private final JwtDecoder jwtDecoder;
    private final UserContextResolver contextResolver;
    private final String g1AuthorizationEndpoint;
    private final String g1TokenEndpoint;
    private final String g1ClientId;
    private final String g1ClientSecret;
    private final String g1RedirectUri;
    private final RestClient restClient;

    public AuthController(
            JwtEncoder jwtEncoder,
            JwtDecoder jwtDecoder,
            UserContextResolver contextResolver,
            @Value("${app.auth.mode}") String authMode,
            @Value("${app.g4.mode}") String g4Mode,
            @Value("${app.auth.g1.authorization-endpoint}") String g1AuthorizationEndpoint,
            @Value("${app.auth.g1.token-endpoint}") String g1TokenEndpoint,
            @Value("${app.auth.g1.client-id:}") String g1ClientId,
            @Value("${app.auth.g1.client-secret:}") String g1ClientSecret,
            @Value("${app.auth.g1.redirect-uri:}") String g1RedirectUri) {
        this.jwtEncoder = jwtEncoder;
        this.jwtDecoder = jwtDecoder;
        this.contextResolver = contextResolver;
        this.authMode = authMode;
        this.g4Mode = g4Mode;
        this.g1AuthorizationEndpoint = g1AuthorizationEndpoint;
        this.g1TokenEndpoint = g1TokenEndpoint;
        this.g1ClientId = g1ClientId;
        this.g1ClientSecret = g1ClientSecret;
        this.g1RedirectUri = g1RedirectUri;
        this.restClient = RestClient.create();
    }

    @GetMapping("/config")
    public Map<String, Object> config() {
        return Map.of("mode", authMode.toUpperCase(), "g4Mode", g4Mode.toUpperCase(),
                "mockLoginEnabled", "mock".equalsIgnoreCase(authMode),
                "oidcLoginEnabled", oidcLoginEnabled(),
                "authorizationEndpoint", g1AuthorizationEndpoint,
                "oidcClientId", g1ClientId,
                "oidcRedirectUri", g1RedirectUri);
    }

    @PostMapping("/oidc/token")
    public TokenResponse exchangeAuthorizationCode(@Valid @RequestBody OidcCodeRequest request) {
        if (!oidcLoginEnabled()) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "Le client OIDC G1 n'est pas configuré pour G5");
        }
        try {
            JsonNode response = restClient.post()
                    .uri(URI.create(g1TokenEndpoint))
                    .headers(headers -> headers.setBasicAuth(g1ClientId, g1ClientSecret))
                    .contentType(MediaType.APPLICATION_FORM_URLENCODED)
                    .body(org.springframework.util.MultiValueMap.fromSingleValue(
                            Map.of("grant_type", "authorization_code",
                                    "code", request.code(),
                                    "redirect_uri", g1RedirectUri,
                                    "code_verifier", request.codeVerifier())))
                    .retrieve()
                    .body(JsonNode.class);
            String accessToken = jsonText(response, "access_token");
            String tokenType = jsonText(response, "token_type");
            long expiresIn = response == null ? 0 : response.path("expires_in").asLong(0);
            if (accessToken == null || !"bearer".equalsIgnoreCase(tokenType) || expiresIn <= 0) {
                throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,
                        "G1 returned an incomplete or unsupported OAuth token response");
            }
            var jwt = jwtDecoder.decode(accessToken);
            UserContext context = contextResolver.resolve(jwt, null, false);
            if (context.activeHospitalId() == null && context.hospitalIds().size() > 1) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                        "Reconnectez-vous auprès de G1 en choisissant et transmettant etablissement_id");
            }
            return new TokenResponse(accessToken, tokenType, expiresIn);
        } catch (RestClientResponseException exception) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED,
                    "G1 a refusé l'échange du code d'autorisation");
        } catch (ResourceAccessException exception) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,
                    "Le serveur G1 est indisponible", exception);
        } catch (JwtException exception) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED,
                    "Le jeton reçu de G1 n'a pas pu être validé");
        }
    }

    private boolean oidcLoginEnabled() {
        return "oidc".equalsIgnoreCase(authMode)
                && !g1AuthorizationEndpoint.isBlank() && !g1TokenEndpoint.isBlank()
                && !g1ClientId.isBlank()
                && !g1ClientSecret.isBlank() && !g1RedirectUri.isBlank();
    }

    private String jsonText(JsonNode json, String field) {
        JsonNode value = json == null ? null : json.path(field);
        return value == null || value.isMissingNode() || value.isNull() ? null : value.asString(null);
    }

    @PostMapping("/mock-login")
    public TokenResponse mockLogin(@Valid @RequestBody MockLoginRequest request) {
        if (!"mock".equalsIgnoreCase(authMode)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Local mock login is disabled");
        }
        DemoAccount account = DemoAccount.forId(request.demoUserId());
        Instant now = Instant.now();
        JwtClaimsSet claims = JwtClaimsSet.builder()
                .issuer("g5-local-mock")
                .issuedAt(now)
                .expiresAt(now.plusSeconds(TOKEN_TTL_SECONDS))
                .subject(account.userId())
                .claim("uid", account.userId())
                .claim("name", account.displayName())
                .claim("role", account.role())
                .claim("roles", List.of(account.role()))
                .claim("etablissements", account.hospitalIds())
                .claim("inpe", account.professionalId())
                .build();
        JwsHeader header = JwsHeader.with(MacAlgorithm.HS256).build();
        String token = jwtEncoder.encode(JwtEncoderParameters.from(header, claims)).getTokenValue();
        return new TokenResponse(token, "Bearer", TOKEN_TTL_SECONDS);
    }

    @GetMapping("/me")
    public UserProfile me(
            @AuthenticationPrincipal Jwt jwt,
            @RequestHeader(name = "X-Active-Hospital-Id", required = false) String activeHospitalId) {
        UserContext context = contextResolver.resolve(jwt, activeHospitalId, false);
        return new UserProfile(context.userId(), context.displayName(), context.role(),
                context.roles(), context.hospitalIds(), context.activeHospitalId(), context.professionalId());
    }

    private record DemoAccount(
            String userId, String professionalId, String displayName, String role, List<String> hospitalIds) {
        private static DemoAccount forId(String id) {
            return switch (id) {
                case "doctor-demo" -> new DemoAccount("doctor-100", "INPE-DEMO-001", "Dr Amine Démo", "MEDECIN",
                        List.of("HOSPITAL-RABAT", "HOSPITAL-CASA"));
                case "receptionist-demo" -> new DemoAccount("reception-100", "INPE-DEMO-REC-001",
                        "Salma Réception", "RECEPTIONNISTE",
                        List.of("HOSPITAL-RABAT"));
                default -> throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Unknown local demo account");
            };
        }
    }

    public record UserProfile(String userId, String displayName, String role, List<String> roles,
                              List<String> hospitalIds, String activeHospitalId, String professionalId) {
    }

    public record OidcCodeRequest(
            @NotBlank @Size(max = 2048) String code,
            @NotBlank @Pattern(regexp = "[A-Za-z0-9._~-]{43,128}") String codeVerifier) {
    }
}
