package com.g5.scribe.integration.exchange;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.g5.scribe.dto.ConsultationContext;
import com.g5.scribe.exception.ScribeException;
import jakarta.servlet.http.HttpServletRequest;
import java.time.Duration;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.*;

@Component
@ConditionalOnProperty(name = "scribe.exchange.enabled", havingValue = "true")
public class HealthDataExchangeClient {
    private static final String CACHE = HealthDataExchangeClient.class.getName();
    private final HttpServletRequest request;
    private final RestClient client;
    private final ObjectMapper mapper;

    public HealthDataExchangeClient(HttpServletRequest request, ObjectMapper mapper,
            @Value("${scribe.exchange.base-url:http://localhost:8013}") String baseUrl) {
        var uri = java.net.URI.create(baseUrl);
        if (!List.of("http", "https").contains(uri.getScheme()) || uri.getHost() == null
                || uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null)
            throw new IllegalArgumentException("Invalid configured Health Data Exchange URL");
        this.request = request;
        this.mapper = mapper;
        var factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(5));
        factory.setReadTimeout(Duration.ofSeconds(15));
        this.client = RestClient.builder().baseUrl(baseUrl).requestFactory(factory).build();
    }

    public String doctor() {
        if (request.getAttribute(CACHE + ".doctor") instanceof String cached) return cached;
        String token = request.getHeader("Authorization");
        String hospital = request.getHeader("X-Active-Hospital-Id");
        if (token == null || !token.startsWith("Bearer ") || token.length() <= 7)
            throw new ScribeException(HttpStatus.UNAUTHORIZED, "Authentification Health Data Exchange requise");
        if (hospital == null || hospital.isBlank())
            throw new ScribeException(HttpStatus.FORBIDDEN, "Etablissement actif requis");
        JsonNode user = get("/api/v1/auth/me");
        boolean physician = false;
        for (JsonNode role : user.path("roles")) physician |= "MEDECIN".equals(role.asText());
        String inpe = user.path("professionalId").asText("");
        if (!physician || inpe.isBlank() || inpe.length() > 100 || user.path("userId").asText("").isBlank()
                || !hospital.equals(user.path("activeHospitalId").asText()))
            throw new ScribeException(HttpStatus.FORBIDDEN, "Medecin, INPE ou etablissement non autorise par Health Data Exchange");
        request.setAttribute(CACHE + ".doctor", inpe);
        return inpe;
    }

    public String patient() {
        doctor();
        String patient = request.getHeader("X-Patient-Ins");
        if (patient == null || !patient.matches("[A-Za-z0-9-]{3,64}"))
            throw new ScribeException(HttpStatus.BAD_REQUEST, "Patient selectionne requis");
        return patient;
    }

    @SuppressWarnings("unchecked")
    public List<ConsultationContext> consultations() {
        String patient = patient();
        if (request.getAttribute(CACHE + ".contexts") instanceof List<?> cached)
            return (List<ConsultationContext>) cached;
        JsonNode body = get("/api/v1/patients/" + patient + "/scribe-context");
        if (!body.isArray()) throw new ScribeException(HttpStatus.BAD_GATEWAY, "Contexte Health Data Exchange invalide");
        List<ConsultationContext> result;
        try { result = List.of(mapper.treeToValue(body, ConsultationContext[].class)); }
        catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new ScribeException(HttpStatus.BAD_GATEWAY, "Contexte Health Data Exchange invalide");
        }
        String doctor = doctor(), hospital = request.getHeader("X-Active-Hospital-Id");
        if (result.stream().anyMatch(c -> !patient.equals(c.patientIns()) || !doctor.equals(c.doctorInpe())
                || !hospital.equals(c.establishment()) || c.encounterId() == null || c.encounterId().isBlank()))
            throw new ScribeException(HttpStatus.FORBIDDEN, "Contexte patient ou etablissement incoherent");
        request.setAttribute(CACHE + ".contexts", result);
        return result;
    }

    private JsonNode get(String path) {
        try {
            JsonNode body = client.get().uri(path).headers(headers -> {
                headers.set("Authorization", request.getHeader("Authorization"));
                headers.set("X-Active-Hospital-Id", request.getHeader("X-Active-Hospital-Id"));
            }).retrieve().body(JsonNode.class);
            if (body == null) throw new ScribeException(HttpStatus.BAD_GATEWAY, "Reponse Health Data Exchange vide");
            return body;
        } catch (RestClientResponseException e) {
            HttpStatus status = switch (e.getStatusCode().value()) {
                case 401 -> HttpStatus.UNAUTHORIZED;
                case 403 -> HttpStatus.FORBIDDEN;
                case 404 -> HttpStatus.NOT_FOUND;
                default -> HttpStatus.BAD_GATEWAY;
            };
            throw new ScribeException(status, "Health Data Exchange ne peut pas autoriser ce contexte");
        } catch (RestClientException e) {
            throw new ScribeException(HttpStatus.SERVICE_UNAVAILABLE, "Health Data Exchange indisponible");
        }
    }
}
