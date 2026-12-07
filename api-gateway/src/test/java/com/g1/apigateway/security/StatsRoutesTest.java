package com.g1.apigateway.security;

import com.github.tomakehurst.wiremock.WireMockServer;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.reactive.AutoConfigureWebTestClient;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.security.oauth2.jwt.BadJwtException;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.ReactiveJwtDecoder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.reactive.server.WebTestClient;
import reactor.core.publisher.Mono;

import java.util.List;
import java.util.Map;

import static com.github.tomakehurst.wiremock.client.WireMock.*;
import static com.github.tomakehurst.wiremock.core.WireMockConfiguration.wireMockConfig;
import static org.mockito.Mockito.when;

@SpringBootTest(properties = "management.health.redis.enabled=false")
@AutoConfigureWebTestClient
@ActiveProfiles("test")
class StatsRoutesTest {

    private static final Map<String, WireMockServer> BACKENDS = Map.of(
            "identite", startBackend(), "amo", startBackend(), "fraude", startBackend());

    @Autowired private WebTestClient client;
    @MockitoBean private ReactiveJwtDecoder decoder;

    @DynamicPropertySource
    static void routes(DynamicPropertyRegistry registry) {
        registry.add("IDENTITY_SERVICE_URI", BACKENDS.get("identite")::baseUrl);
        registry.add("FACTURATION_SERVICE_URI", BACKENDS.get("amo")::baseUrl);
        registry.add("FRAUDE_SERVICE_URI", BACKENDS.get("fraude")::baseUrl);
    }

    @AfterAll
    static void stop() {
        BACKENDS.values().forEach(WireMockServer::stop);
    }

    @ParameterizedTest
    @ValueSource(strings = {"identite", "amo", "fraude"})
    void authorizesAndForwardsWithoutRewriting(String source) {
        String path = "/api/v1/" + source + "/stats";
        WireMockServer backend = BACKENDS.get(source);
        when(decoder.decode("invalid")).thenReturn(Mono.error(new BadJwtException("invalid")));
        when(decoder.decode("patient")).thenReturn(Mono.just(token("patient").claim("roles", List.of("PATIENT")).build()));
        when(decoder.decode("scope")).thenReturn(Mono.just(token("scope").claim("scope", "stats.read").build()));
        when(decoder.decode("supervision")).thenReturn(Mono.just(token("supervision")
                .claim("roles", List.of("ROLE_SUPERVISION")).build()));
        backend.stubFor(get(urlEqualTo(path)).willReturn(okJson("""
                {"source":"%s","genere_le":"2026-12-05T09:00:00Z","elements":[]}
                """.formatted(source))));

        client.get().uri(path).exchange().expectStatus().isUnauthorized();
        client.get().uri(path).headers(h -> h.setBearerAuth("invalid")).exchange().expectStatus().isUnauthorized();
        client.get().uri(path).headers(h -> h.setBearerAuth("patient")).exchange().expectStatus().isForbidden();
        backend.verify(0, getRequestedFor(urlEqualTo(path)));

        for (String bearer : List.of("scope", "supervision")) {
            client.get().uri(path).headers(h -> h.setBearerAuth(bearer)).exchange().expectStatus().isOk()
                    .expectBody().jsonPath("$.source").isEqualTo(source)
                    .jsonPath("$.genere_le").isEqualTo("2026-12-05T09:00:00Z")
                    .jsonPath("$.elements").isArray();
            backend.verify(getRequestedFor(urlEqualTo(path)).withHeader("Authorization", equalTo("Bearer " + bearer)));
        }
    }

    private static Jwt.Builder token(String value) {
        return Jwt.withTokenValue(value).header("alg", "RS256").subject("supervision-test");
    }

    @Test
    void transmetLesDecisionsUniquementPourUnAgentAmoIdentifie() {
        String path = "/api/v1/fraud/cases/test/decision";
        WireMockServer fraude = BACKENDS.get("fraude");
        fraude.stubFor(post(urlEqualTo(path)).willReturn(okJson("{\"statut\":\"APPROVED\"}")));
        when(decoder.decode("patient")).thenReturn(Mono.just(token("patient").claim("roles", List.of("PATIENT")).build()));
        when(decoder.decode("agent")).thenReturn(Mono.just(token("agent")
                .claim("roles", List.of("AGENT_AMO")).claim("uid", "42").build()));
        client.post().uri(path).exchange().expectStatus().isUnauthorized();
        client.post().uri(path).headers(h -> h.setBearerAuth("patient")).exchange().expectStatus().isForbidden();
        client.post().uri(path).headers(h -> h.setBearerAuth("agent"))
                .bodyValue(Map.of("decision", "APPROVED", "justification", "Contrôle effectué"))
                .exchange().expectStatus().isOk().expectBody().jsonPath("$.statut").isEqualTo("APPROVED");
        fraude.verify(1, postRequestedFor(urlEqualTo(path)).withHeader("Authorization", equalTo("Bearer agent")));
    }

    private static WireMockServer startBackend() {
        WireMockServer server = new WireMockServer(wireMockConfig().dynamicPort());
        server.start();
        return server;
    }
}
