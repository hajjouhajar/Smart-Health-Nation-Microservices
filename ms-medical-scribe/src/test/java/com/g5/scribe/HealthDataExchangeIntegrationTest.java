package com.g5.scribe;

import com.sun.net.httpserver.HttpServer;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = "scribe.exchange.enabled=true")
@AutoConfigureMockMvc
@ActiveProfiles("test") // No local identity injection: every request must be verified by HDE.
class HealthDataExchangeIntegrationTest {
    static final HttpServer HDE = startHde();
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper mapper;

    @DynamicPropertySource static void properties(DynamicPropertyRegistry registry) {
        registry.add("scribe.exchange.base-url", () -> "http://127.0.0.1:" + HDE.getAddress().getPort());
    }
    @AfterAll static void stop() { HDE.stop(0); }

    private MockHttpServletRequestBuilder doctor(MockHttpServletRequestBuilder builder) {
        return headers(builder, "doctor-token", "HOSPITAL-RABAT", "INS-DEMO-001");
    }
    private MockHttpServletRequestBuilder headers(MockHttpServletRequestBuilder builder, String token, String hospital, String patient) {
        return builder.header("Authorization", "Bearer " + token).header("X-Active-Hospital-Id", hospital).header("X-Patient-Ins", patient);
    }
    private String create(String patient, String encounter) throws Exception {
        String result = mvc.perform(headers(post("/api/v1/scribe/jobs"), "doctor-token", "HOSPITAL-RABAT", patient)
                .contentType("application/json").content("{\"patientIns\":\"" + patient + "\",\"encounterId\":\"" + encounter + "\"}"))
                .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString();
        return mapper.readTree(result).path("id").asText();
    }

    @Test void patientFromHdeCompletesExistingScribeWorkflow() throws Exception {
        mvc.perform(doctor(get("/api/v1/scribe/exchange/context").param("patientIns", "INS-DEMO-001")
                .param("encounterId", "encounter-501"))).andExpect(status().isOk())
                .andExpect(jsonPath("$.patientName").value("Patient HDE"));
        String base = "/api/v1/scribe/jobs/" + create("INS-DEMO-001", "encounter-501");
        mvc.perform(doctor(post(base + "/recording-authorization")).contentType("application/json")
                .content("{\"confirmed\":true}")).andExpect(status().isOk());
        mvc.perform(doctor(multipart(base + "/audio").file(new org.springframework.mock.web.MockMultipartFile(
                "audio", "fictif.webm", "audio/webm", new byte[]{1, 2, 3}))))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("TRANSCRIBED"));
        mvc.perform(doctor(post(base + "/structure"))).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("DRAFT_READY"));
        mvc.perform(doctor(post(base + "/validate")).contentType("application/json").content("{\"confirmed\":true}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.validatedBy").value("INPE-321"));
        byte[] pdf = mvc.perform(doctor(get(base + "/pdf"))).andExpect(status().isOk())
                .andExpect(content().contentType("application/pdf")).andReturn().getResponse().getContentAsByteArray();
        assertThat(new String(pdf, 0, 5, StandardCharsets.US_ASCII)).isEqualTo("%PDF-");
    }

    @Test void tokenAndPhysicianAreRequiredEvenForConfiguration() throws Exception {
        mvc.perform(get("/api/v1/scribe/configuration")).andExpect(status().isUnauthorized());
        mvc.perform(headers(get("/api/v1/scribe/jobs"), "receptionist-token", "HOSPITAL-RABAT", "INS-DEMO-001"))
                .andExpect(status().isForbidden());
        mvc.perform(headers(get("/api/v1/scribe/jobs"), "expired-token", "HOSPITAL-RABAT", "INS-DEMO-001"))
                .andExpect(status().isUnauthorized());
        mvc.perform(headers(get("/api/v1/scribe/jobs"), "unavailable", "HOSPITAL-RABAT", "INS-DEMO-001"))
                .andExpect(status().isBadGateway());
    }

    @Test void listsAndReadsCannotCrossPatientOrHospital() throws Exception {
        String id = create("INS-DEMO-002", "encounter-502");
        mvc.perform(doctor(get("/api/v1/scribe/jobs").param("q", "INS-DEMO-002"))).andExpect(status().isOk())
                .andExpect(jsonPath("$.totalElements").value(0));
        mvc.perform(doctor(get("/api/v1/scribe/jobs/" + id))).andExpect(status().isForbidden());
        mvc.perform(headers(get("/api/v1/scribe/jobs"), "doctor-token", "HOSPITAL-CASA", "INS-DEMO-002"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.totalElements").value(0));
        mvc.perform(headers(get("/api/v1/scribe/jobs/" + id), "doctor-token", "HOSPITAL-CASA", "INS-DEMO-002"))
                .andExpect(status().isForbidden());
    }

    @Test void actualVerifiedIdentifiersAreUsedWithoutDemoAllowlist() throws Exception {
        mvc.perform(headers(post("/api/v1/scribe/jobs"), "hospital-physician", "HOSPITAL-NORD", "INS-REAL-77")
                .contentType("application/json").content("{\"patientIns\":\"INS-REAL-77\",\"encounterId\":\"encounter-900\"}"))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.doctorInpe").value("INPE-9876"))
                .andExpect(jsonPath("$.consultation.fictitious").value(false));
        mvc.perform(doctor(post("/api/v1/scribe/jobs")).contentType("application/json")
                .content("{\"patientIns\":\"INS-DEMO-001\",\"encounterId\":\"unknown\"}"))
                .andExpect(status().isForbidden());
    }

    private static HttpServer startHde() {
        try {
            HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/", exchange -> {
                String token = exchange.getRequestHeaders().getFirst("Authorization");
                String hospital = exchange.getRequestHeaders().getFirst("X-Active-Hospital-Id");
                String path = exchange.getRequestURI().getPath();
                boolean real = "Bearer hospital-physician".equals(token);
                String doctor = real ? "INPE-9876" : "INPE-321";
                int status = 200;
                String body;
                if ("Bearer unavailable".equals(token)) { status = 503; body = "{}"; }
                else if (!real && !"Bearer doctor-token".equals(token) && !"Bearer receptionist-token".equals(token)) {
                    status = 401; body = "{}";
                } else if (path.endsWith("/auth/me")) {
                    body = "{\"userId\":\"verified-user\",\"professionalId\":\"" + doctor + "\",\"roles\":[\"" +
                            ("Bearer receptionist-token".equals(token) ? "RECEPTIONNISTE" : "MEDECIN") +
                            "\"],\"activeHospitalId\":\"" + hospital + "\"}";
                } else if (path.endsWith("/scribe-context")) {
                    String patient = path.split("/")[4];
                    String encounter = real ? "encounter-900" : patient.equals("INS-DEMO-001") ? "encounter-501" : "encounter-502";
                    body = "HOSPITAL-CASA".equals(hospital) ? "[]" : "[{\"patientIns\":\"" + patient +
                            "\",\"encounterId\":\"" + encounter + "\",\"doctorInpe\":\"" + doctor +
                            "\",\"establishment\":\"" + hospital + "\",\"patientName\":\"Patient HDE\",\"fictitious\":" + !real + "}]";
                } else { status = 404; body = "{}"; }
                byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(status, bytes.length);
                exchange.getResponseBody().write(bytes); exchange.close();
            });
            server.start(); return server;
        } catch (IOException e) { throw new IllegalStateException(e); }
    }
}
