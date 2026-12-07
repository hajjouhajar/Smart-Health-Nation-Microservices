package com.g1.msidentiteins.dev;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;
import java.util.List;
import java.util.Map;

/**
 * Login clients of the groups' frontends ({@code identity.frontend-clients.<name>.*}), seeded by
 * {@link DevRegisteredClientSeeder}: {@code authorization_code} with PKCE (S256), users log in on the
 * G1 login page and are sent back to one of the registered {@code redirect-uris}.
 * <ul>
 *     <li>no {@code client-secret}: <b>public</b> client, for an app that exchanges the code in the
 *     browser (React, Vue...). No secret, PKCE mandatory, no refresh token (log in again when the
 *     access token expires);</li>
 *     <li>with a {@code client-secret}: confidential client (the frontend's own server exchanges the
 *     code), refresh tokens rotated.</li>
 * </ul>
 * A client without a client id or without a redirect URI is not created, so a deployment only gets
 * the clients it configures. Adding a frontend = adding an entry in application.yml.
 */
@ConfigurationProperties("identity")
public record FrontendClientsProperties(Map<String, FrontendClient> frontendClients) {

    public FrontendClientsProperties {
        frontendClients = frontendClients == null ? Map.of() : Map.copyOf(frontendClients);
    }

    /**
     * One frontend login client.
     *
     * @param clientId       the {@code client_id} the frontend sends
     * @param clientSecret   empty = public client (PKCE only); otherwise its secret ({@code {bcrypt}}-encoded)
     * @param redirectUris   exact return URLs (character for character the {@code redirect_uri} sent)
     * @param accessTokenTtl access-token lifetime (default 15 min)
     */
    public record FrontendClient(String clientId, String clientSecret, List<String> redirectUris, Duration accessTokenTtl) {

        public FrontendClient {
            redirectUris = redirectUris == null ? List.of()
                    : redirectUris.stream().filter(uri -> uri != null && !uri.isBlank()).map(String::trim).toList();
            accessTokenTtl = accessTokenTtl == null ? ServiceClientsProperties.DEFAULT_TTL : accessTokenTtl;
        }

        boolean configured() {
            return clientId != null && !clientId.isBlank() && !redirectUris.isEmpty();
        }

        boolean isPublic() {
            return clientSecret == null || clientSecret.isBlank();
        }
    }
}
