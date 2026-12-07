package ma.smarthealth.g5.portal;

import com.jayway.jsonpath.JsonPath;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest
@ActiveProfiles("test")
@AutoConfigureMockMvc
class ScribeIntegrationTests {
    record Received(String path, String token, String hospital, String patient, String contentType, String ifMatch, byte[] body) {}
    static final AtomicReference<Received> RECEIVED = new AtomicReference<>();
    static final HttpServer SCRIBE = startScribe();
    @Autowired MockMvc mvc;
    @DynamicPropertySource static void properties(DynamicPropertyRegistry registry) {
        registry.add("app.scribe.base-url", () -> "http://127.0.0.1:" + SCRIBE.getAddress().getPort());
    }
    @AfterAll static void stop() { SCRIBE.stop(0); }

    String login(String account) throws Exception {
        String body = mvc.perform(post("/api/v1/auth/mock-login").contentType("application/json")
                .content("{\"demoUserId\":\"" + account + "\"}")).andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        return JsonPath.read(body, "$.accessToken");
    }

    @Test void portalAllowsOnlySameOriginFramesAndContainsProfessionalNavigation() throws Exception {
        mvc.perform(get("/index.html")).andExpect(status().isOk())
                .andExpect(header().string("X-Frame-Options", "SAMEORIGIN"))
                .andExpect(content().string(org.hamcrest.Matchers.containsString("professional-sidebar")))
                .andExpect(content().string(org.hamcrest.Matchers.containsString("nav-scribe")));
        mvc.perform(get("/medical-scribe/portal.js")).andExpect(status().isOk())
                .andExpect(header().string("X-Frame-Options", "SAMEORIGIN"));
    }

    @Test void contextComesFromExistingPatientAndEncounterPermissions() throws Exception {
        String token = login("doctor-demo");
        mvc.perform(get("/api/v1/auth/me").header("Authorization", "Bearer " + token)
                .header("X-Active-Hospital-Id", "HOSPITAL-RABAT"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.professionalId").value("INPE-DEMO-001"));
        mvc.perform(get("/api/v1/patients/INS-DEMO-001/scribe-context").header("Authorization", "Bearer " + token)
                .header("X-Active-Hospital-Id", "HOSPITAL-RABAT"))
                .andExpect(status().isOk()).andExpect(jsonPath("$[0].patientIns").value("INS-DEMO-001"))
                .andExpect(jsonPath("$[0].encounterId").value("encounter-fhir-demo-501"))
                .andExpect(jsonPath("$[0].doctorInpe").value("INPE-DEMO-001"))
                .andExpect(jsonPath("$[0].fictitious").value(true));
        mvc.perform(get("/api/v1/patients/INS-DEMO-001/scribe-context").header("Authorization", "Bearer " + token)
                .header("X-Active-Hospital-Id", "HOSPITAL-CASA")).andExpect(status().isForbidden());
    }

    @Test void forwardsJsonAudioAndPdfWithoutChangingTheExistingScribeContract() throws Exception {
        String token = login("doctor-demo");
        mvc.perform(put("/api/v1/scribe/jobs/job/draft").header("Authorization", "Bearer " + token)
                .header("X-Active-Hospital-Id", "HOSPITAL-RABAT").header("X-Patient-Ins", "INS-DEMO-001")
                .header("If-Match", "7").contentType("application/json").content("{\"motif\":\"fictif\"}"))
                .andExpect(status().isOk());
        Received json = RECEIVED.get();
        assertThat(json.token()).isEqualTo("Bearer " + token);
        assertThat(json.patient()).isEqualTo("INS-DEMO-001");
        assertThat(json.hospital()).isEqualTo("HOSPITAL-RABAT");
        assertThat(json.ifMatch()).isEqualTo("7");
        assertThat(new String(json.body(), StandardCharsets.UTF_8)).isEqualTo("{\"motif\":\"fictif\"}");
        String audio = "--boundary\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"fictif.webm\"\r\nContent-Type: audio/webm\r\n\r\naudio-bytes\r\n--boundary--\r\n";
        mvc.perform(post("/api/v1/scribe/jobs/job/audio").header("Authorization", "Bearer " + token)
                .header("X-Active-Hospital-Id", "HOSPITAL-RABAT").header("X-Patient-Ins", "INS-DEMO-001")
                .contentType("multipart/form-data; boundary=boundary").content(audio))
                .andExpect(status().isOk());
        assertThat(new String(RECEIVED.get().body(), StandardCharsets.UTF_8)).isEqualTo(audio);
        assertThat(RECEIVED.get().contentType()).contains("boundary=boundary");
        mvc.perform(get("/api/v1/scribe/jobs/job/pdf").header("Authorization", "Bearer " + token)
                .header("X-Active-Hospital-Id", "HOSPITAL-RABAT").header("X-Patient-Ins", "INS-DEMO-001"))
                .andExpect(status().isOk()).andExpect(content().contentType("application/pdf"))
                .andExpect(header().string("Content-Disposition", "inline; filename=report.pdf"))
                .andExpect(content().bytes("%PDF-test".getBytes(StandardCharsets.US_ASCII)));
        mvc.perform(get("/api/v1/scribe/jobs/job/denied").header("Authorization", "Bearer " + token)
                .header("X-Active-Hospital-Id", "HOSPITAL-RABAT").header("X-Patient-Ins", "INS-DEMO-001"))
                .andExpect(status().isForbidden());
    }

    @Test void receptionistAndUnauthenticatedRequestsCannotReachScribe() throws Exception {
        mvc.perform(get("/api/v1/scribe/configuration")).andExpect(status().isUnauthorized());
        String token = login("receptionist-demo");
        mvc.perform(get("/api/v1/scribe/configuration").header("Authorization", "Bearer " + token)
                .header("X-Active-Hospital-Id", "HOSPITAL-RABAT").header("X-Patient-Ins", "INS-DEMO-001"))
                .andExpect(status().isForbidden());
        mvc.perform(get("/api/v1/patients/INS-DEMO-001/scribe-context").header("Authorization", "Bearer " + token)
                .header("X-Active-Hospital-Id", "HOSPITAL-RABAT")).andExpect(status().isForbidden());
    }

    private static HttpServer startScribe() {
        try {
            var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/", exchange -> {
                String path = exchange.getRequestURI().getPath();
                var headers = exchange.getRequestHeaders();
                RECEIVED.set(new Received(path, headers.getFirst("Authorization"), headers.getFirst("X-Active-Hospital-Id"),
                        headers.getFirst("X-Patient-Ins"), headers.getFirst("Content-Type"), headers.getFirst("If-Match"),
                        exchange.getRequestBody().readAllBytes()));
                boolean pdf = path.endsWith("/pdf");
                byte[] body = (pdf ? "%PDF-test" : "{}").getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", pdf ? "application/pdf" : "application/json");
                if (pdf) exchange.getResponseHeaders().set("Content-Disposition", "inline; filename=report.pdf");
                exchange.sendResponseHeaders(path.endsWith("/denied") ? 403 : 200, body.length);
                exchange.getResponseBody().write(body); exchange.close();
            });
            server.start(); return server;
        } catch (IOException e) { throw new IllegalStateException(e); }
    }
}
