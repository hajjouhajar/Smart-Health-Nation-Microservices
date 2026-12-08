package ma.smarthealth.g5.portal.config;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.core.OAuth2TokenValidator;
import org.springframework.security.oauth2.core.OAuth2TokenValidatorResult;
import org.springframework.security.oauth2.jose.jws.MacAlgorithm;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtValidators;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.security.oauth2.jwt.NimbusJwtEncoder;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationConverter;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;
import org.springframework.security.oauth2.jwt.JwsHeader;
import com.nimbusds.jose.jwk.source.ImmutableSecret;

@Configuration
@EnableMethodSecurity
public class SecurityConfiguration {
    @Bean
    SecretKey jwtSecretKey(@Value("${app.auth.mock-secret}") String secret) {
        byte[] keyBytes = secret.getBytes(StandardCharsets.UTF_8);
        if (keyBytes.length < 32) {
            throw new IllegalStateException("app.auth.mock-secret must contain at least 32 bytes");
        }
        return new SecretKeySpec(keyBytes, "HmacSHA256");
    }

    @Bean
    JwtDecoder jwtDecoder(
            SecretKey jwtSecretKey,
            @Value("${app.auth.mode}") String authMode,
            @Value("${app.auth.g1.issuer-uri:}") String issuerUri,
            @Value("${app.auth.g1.jwks-uri:}") String jwksUri,
            @Value("${app.auth.g1.audience:}") String audience,
            Environment environment) {
        if ("mock".equalsIgnoreCase(authMode)) {
            if (!environment.acceptsProfiles(Profiles.of("local & !prod & !production & !mysql"))) {
                throw new IllegalStateException("Mock authentication requires the isolated local profile");
            }
            return NimbusJwtDecoder.withSecretKey(jwtSecretKey)
                    .macAlgorithm(MacAlgorithm.HS256)
                    .build();
        }
        if (!"oidc".equalsIgnoreCase(authMode)) {
            throw new IllegalStateException("Unsupported authentication mode");
        }
        if (issuerUri.isBlank() || audience.isBlank()) {
            throw new IllegalStateException("G1 issuer URI and audience are required when app.auth.mode=oidc");
        }
        String resolvedJwksUri = jwksUri.isBlank()
                ? issuerUri.replaceAll("/+$", "") + "/oauth2/jwks" : jwksUri;
        NimbusJwtDecoder decoder = NimbusJwtDecoder.withJwkSetUri(resolvedJwksUri).build();
        List<OAuth2TokenValidator<Jwt>> validators = new ArrayList<>();
        validators.add(JwtValidators.createDefaultWithIssuer(issuerUri));
        validators.add(jwt -> jwt.getAudience().contains(audience)
                ? OAuth2TokenValidatorResult.success()
                : OAuth2TokenValidatorResult.failure(
                        new OAuth2Error("invalid_token", "Required audience is missing", null)));
        decoder.setJwtValidator(jwt -> {
            for (OAuth2TokenValidator<Jwt> validator : validators) {
                OAuth2TokenValidatorResult result = validator.validate(jwt);
                if (result.hasErrors()) {
                    return result;
                }
            }
            return OAuth2TokenValidatorResult.success();
        });
        return decoder;
    }

    @Bean
    JwtEncoder jwtEncoder(SecretKey jwtSecretKey, @Value("${app.auth.mode}") String authMode) {
        if (!"mock".equalsIgnoreCase(authMode)) {
            return parameters -> {
                throw new IllegalStateException("Local token generation is disabled outside mock mode");
            };
        }
        return new NimbusJwtEncoder(new ImmutableSecret<>(jwtSecretKey));
    }

    @Bean
    JwtAuthenticationConverter jwtAuthenticationConverter(@Value("${app.auth.mode}") String authMode) {
        JwtAuthenticationConverter converter = new JwtAuthenticationConverter();
        converter.setJwtGrantedAuthoritiesConverter(jwt -> authoritiesFrom(jwt, "oidc".equalsIgnoreCase(authMode)));
        return converter;
    }

    @Bean
    SecurityFilterChain securityFilterChain(
            HttpSecurity http,
            JwtAuthenticationConverter jwtAuthenticationConverter) throws Exception {
        return http
                .csrf(AbstractHttpConfigurer::disable)
                .headers(headers -> headers.frameOptions(frame -> frame.sameOrigin()))
                .authorizeHttpRequests(authorize -> authorize
                        .requestMatchers("/", "/index.html", "/app.js", "/styles.css", "/discharge/**", "/reception/**", "/medical-scribe/**", "/branding/smart-health-nation-logo.png",
                                "/api/v1/auth/config", "/favicon.ico").permitAll()
                        .requestMatchers("/api/v1/auth/mock-login").permitAll()
                        .requestMatchers("/api/v1/auth/oidc/token", "/oauth2/callback").permitAll()
                        .requestMatchers("/api/v1/auth/me").authenticated()
                        .requestMatchers("/api/v1/scribe/**", "/api/v1/discharge/**").hasRole("MEDECIN")
                        .requestMatchers("/api/reception/**").hasRole("RECEPTIONNISTE")
                        .requestMatchers("/api/v1/patients/**", "/api/v1/encounters/**",
                                "/api/v1/exchange/**")
                        .hasAnyRole("MEDECIN", "RECEPTIONNISTE")
                        .anyRequest().denyAll())
                .oauth2ResourceServer(resourceServer -> resourceServer
                        .jwt(jwt -> jwt.jwtAuthenticationConverter(jwtAuthenticationConverter)))
                .build();
    }

    private Collection<GrantedAuthority> authoritiesFrom(Jwt jwt, boolean oidcMode) {
        List<String> roles = new ArrayList<>();
        Object role = jwt.getClaim("role");
        if (!oidcMode && role instanceof String value) {
            roles.add(value);
        }
        Object roleList = jwt.getClaim("roles");
        if (roleList instanceof Collection<?> values) {
            values.stream().filter(String.class::isInstance).map(String.class::cast).forEach(roles::add);
        }
        Object realmAccess = jwt.getClaim("realm_access");
        if (!oidcMode && realmAccess instanceof java.util.Map<?, ?> realm
                && realm.get("roles") instanceof Collection<?> values) {
            values.stream().filter(String.class::isInstance).map(String.class::cast).forEach(roles::add);
        }
        return roles.stream()
                .map(String::trim)
                .filter(value -> !value.isBlank())
                .map(value -> value.startsWith("ROLE_") ? value : "ROLE_" + value.toUpperCase())
                .filter(value -> value.equals("ROLE_MEDECIN") || value.equals("ROLE_RECEPTIONNISTE"))
                .distinct()
                .map(SimpleGrantedAuthority::new)
                .map(GrantedAuthority.class::cast)
                .toList();
    }
}
