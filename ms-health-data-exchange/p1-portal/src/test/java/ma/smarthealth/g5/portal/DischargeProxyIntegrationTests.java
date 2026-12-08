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
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@ActiveProfiles("test")
@AutoConfigureMockMvc
class DischargeProxyIntegrationTests {

    record Captured(String path, String localRole, String activeHospital) {}

    private static final AtomicReference<Captured> LAST_CALL = new AtomicReference<>();
    private static final HttpServer DISCHARGE = startDischargeServer();

    @Autowired
    private MockMvc mvc;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("app.discharge.base-url", () -> "http://127.0.0.1:" + DISCHARGE.getAddress().getPort());
    }

    @AfterAll
    static void stop() {
        DISCHARGE.stop(0);
    }

    private String login(String account) throws Exception {
        String body = mvc.perform(post("/api/v1/auth/mock-login")
                .contentType("application/json")
                .content("{\"demoUserId\":\"" + account + "\"}"))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        return JsonPath.read(body, "$.accessToken");
    }

    @Test
    void unifiedPortalServesDischargeAndReceptionAssets() throws Exception {
        mvc.perform(get("/index.html"))
                .andExpect(status().isOk())
                .andExpect(content().string(org.hamcrest.Matchers.containsString("reception-view")))
                .andExpect(content().string(org.hamcrest.Matchers.containsString("open-discharge")));
        mvc.perform(get("/reception/reception-ui.js")).andExpect(status().isOk());
        mvc.perform(get("/discharge/discharge-ui.js")).andExpect(status().isOk());
    }

    @Test
    void routesDoctorAndReceptionistByRoleAndForwardsPdf() throws Exception {
        String doctorToken = login("doctor-demo");
        String receptionistToken = login("receptionist-demo");

        // Doctor reaches P3 discharge, forbidden on P4 reception
        mvc.perform(get("/api/v1/discharge/my/tracking")
                .header("Authorization", "Bearer " + doctorToken)
                .header("X-Active-Hospital-Id", "HOSPITAL-RABAT"))
                .andExpect(status().isOk());
        assertThat(LAST_CALL.get().localRole()).isEqualTo("MEDECIN");

        mvc.perform(get("/api/reception/discharges")
                .header("Authorization", "Bearer " + doctorToken)
                .header("X-Active-Hospital-Id", "HOSPITAL-RABAT"))
                .andExpect(status().isForbidden());

        // Receptionist reaches P4 reception & PDF, forbidden on P3 medical discharge
        mvc.perform(get("/api/reception/discharges")
                .header("Authorization", "Bearer " + receptionistToken)
                .header("X-Active-Hospital-Id", "HOSPITAL-RABAT"))
                .andExpect(status().isOk());
        assertThat(LAST_CALL.get().localRole()).isEqualTo("RECEPTIONNISTE");

        mvc.perform(get("/api/reception/invoices/1/pdf")
                .header("Authorization", "Bearer " + receptionistToken)
                .header("X-Active-Hospital-Id", "HOSPITAL-RABAT"))
                .andExpect(status().isOk())
                .andExpect(content().contentType("application/pdf"))
                .andExpect(header().string("Content-Disposition", "inline; filename=FAC-TEST.pdf"));

        mvc.perform(get("/api/v1/discharge/my/tracking")
                .header("Authorization", "Bearer " + receptionistToken)
                .header("X-Active-Hospital-Id", "HOSPITAL-RABAT"))
                .andExpect(status().isForbidden());
    }

    private static HttpServer startDischargeServer() {
        try {
            var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/", exchange -> {
                String path = exchange.getRequestURI().getPath();
                var headers = exchange.getRequestHeaders();
                LAST_CALL.set(new Captured(path, headers.getFirst("X-Local-Role"), headers.getFirst("X-Active-Hospital")));
                boolean pdf = path.endsWith("/pdf");
                byte[] body = (pdf ? "%PDF-test" : "[]").getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", pdf ? "application/pdf" : "application/json");
                if (pdf) {
                    exchange.getResponseHeaders().set("Content-Disposition", "inline; filename=FAC-TEST.pdf");
                }
                exchange.sendResponseHeaders(200, body.length);
                exchange.getResponseBody().write(body);
                exchange.close();
            });
            server.start();
            return server;
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }
}
