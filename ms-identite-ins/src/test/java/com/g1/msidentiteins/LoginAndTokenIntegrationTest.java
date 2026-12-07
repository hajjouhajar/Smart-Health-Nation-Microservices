package com.g1.msidentiteins;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.g1.msidentiteins.entity.User;
import com.g1.msidentiteins.otp.OtpSender;
import com.g1.msidentiteins.support.TestDatabase;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIf;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Real login and token issuance on MySQL, as a browser + frontend would do it: the back-office
 * client creates the accounts, then the authorization-code flow with PKCE logs in with
 * CIN + one-time password (authorize, CIN form, code form, code, token), and the token claims are
 * checked (roles, uid, email, etablissements, etablissement_actif). SUPER_ADMIN logs in with
 * e-mail + password. The OTP "sender" of this test records the codes instead of e-mailing them.
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"eureka.client.enabled=false", "identity.otp.resend-cooldown=0s"})
@ActiveProfiles("dev")
@Import(LoginAndTokenIntegrationTest.RecordingOtpSender.class)
@EnabledIf(value = "com.g1.msidentiteins.support.TestDatabase#available", disabledReason = TestDatabase.DISABLED_REASON)
class LoginAndTokenIntegrationTest {

    private static final String REDIRECT_URI = "http://localhost:3000/callback";
    private static final String RUN = Long.toString(System.currentTimeMillis(), 36);
    private static final long RUN_NUM = System.currentTimeMillis() % 1_000_000;
    private static final Pattern CSRF = Pattern.compile("name=\"_csrf\" type=\"hidden\" value=\"([^\"]+)\"");

    /** Codes "sent" during the test, by account e-mail. */
    static final Map<String, String> SENT_CODES = new ConcurrentHashMap<>();

    @TestConfiguration
    static class RecordingOtpSender {
        @Bean
        @Primary
        OtpSender recordingOtpSender() {
            return (User account, String code, java.time.Duration validity) -> SENT_CODES.put(account.getEmail(), code);
        }
    }

    private final HttpClient http = HttpClient.newHttpClient();

    @LocalServerPort
    private int port;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private org.springframework.jdbc.core.JdbcTemplate jdbcTemplate;

    private String backofficeToken;

    @DynamicPropertySource
    static void database(DynamicPropertyRegistry registry) {
        TestDatabase.register(registry);
    }

    @BeforeEach
    void backofficeClient() throws Exception {
        HttpResponse<String> response = tokenRequest("platform-backoffice", "backoffice-secret",
                "grant_type=client_credentials&scope=comptes.gestion");
        assertThat(response.statusCode()).as(response.body()).isEqualTo(200);
        backofficeToken = objectMapper.readTree(response.body()).path("access_token").asText();
    }

    @Test
    void backofficeTokenCarriesTheManagementScopeAndNoUserClaims() throws Exception {
        JsonNode claims = claims(backofficeToken);
        assertThat(claims.path("scope").toString()).contains("comptes.gestion");
        assertThat(claims.has("uid")).isFalse();
        assertThat(claims.has("roles")).isFalse();
        assertThat(api("GET", "/api/v1/ins/comptes/medecins", null).statusCode()).isEqualTo(200);
    }

    @Test
    void otherGroupsServiceClientsGetTokensWithTheirScopeOnly() throws Exception {
        HttpResponse<String> stats = tokenRequest("entrepot-omop", "entrepot-secret", "grant_type=client_credentials&scope=stats.read");
        assertThat(stats.statusCode()).as(stats.body()).isEqualTo(200);
        JsonNode claims = claims(objectMapper.readTree(stats.body()).path("access_token").asText());
        assertThat(claims.path("scope").toString()).isEqualTo("[\"stats.read\"]");
        assertThat(claims.path("sub").asText()).isEqualTo("entrepot-omop");
        assertThat(claims.path("aud").toString()).contains("platform-api");
        assertThat(claims.has("roles")).isFalse();

        HttpResponse<String> ingest = tokenRequest("dpi-ingest", "dpi-ingest-secret", "grant_type=client_credentials&scope=entrepot.ingest");
        assertThat(ingest.statusCode()).as(ingest.body()).isEqualTo(200);

        // a scope the client was not given is refused, and none of them may manage accounts
        assertThat(tokenRequest("entrepot-omop", "entrepot-secret", "grant_type=client_credentials&scope=entrepot.ingest")
                .statusCode()).isEqualTo(400);
        assertThat(tokenRequest("dpi-ingest", "dpi-ingest-secret", "grant_type=client_credentials&scope=comptes.gestion")
                .statusCode()).isEqualTo(400);
        assertThat(tokenRequest("entrepot-omop", "wrong-secret", "grant_type=client_credentials").statusCode()).isEqualTo(401);

        // alert source without scope: the receiver (S3) identifies it by sub
        HttpResponse<String> alerts = tokenRequest("ms-mdp-clinique", "mdp-clinique-secret", "grant_type=client_credentials");
        assertThat(alerts.statusCode()).as(alerts.body()).isEqualTo(200);
        JsonNode alertClaims = claims(objectMapper.readTree(alerts.body()).path("access_token").asText());
        assertThat(alertClaims.path("sub").asText()).isEqualTo("ms-mdp-clinique");
        assertThat(alertClaims.path("aud").toString()).contains("platform-api");
        assertThat(alertClaims.has("roles")).isFalse();
    }

    @Test
    void publicFrontendClientLogsInWithPkceAndNoSecret() throws Exception {
        String sentinel = "http://localhost:5173/auth/callback";
        String email = "admin.pharma." + RUN + "@example.ma";
        String cin = cin(7);
        HttpResponse<String> created = api("POST", "/api/v1/ins/comptes/admins-pharmacie", """
                {"nom": "Sentinel", "prenom": "Admin", "cin": "%s", "email": "%s"}
                """.formatted(cin, email));
        assertThat(created.statusCode()).as(created.body()).isEqualTo(201);

        PkceCode code = authorize(openLoginPage("pharmacy-sentinel", sentinel, null), cin, email, true);
        assertThat(code).isNotNull();
        // what the React app sends: client_id + code_verifier in the body, no secret, no Basic header
        HttpResponse<String> token = http.send(HttpRequest.newBuilder(URI.create(url("/oauth2/token")))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString("grant_type=authorization_code&client_id=pharmacy-sentinel&code="
                        + code.code() + "&redirect_uri=" + enc(sentinel) + "&code_verifier=" + code.verifier()))
                .build(), HttpResponse.BodyHandlers.ofString());
        assertThat(token.statusCode()).as(token.body()).isEqualTo(200);
        JsonNode body = objectMapper.readTree(token.body());
        assertThat(body.has("refresh_token")).as("no refresh token for a public client").isFalse();
        JsonNode claims = claims(body.path("access_token").asText());
        assertThat(claims.path("roles").toString()).isEqualTo("[\"ADMIN_PHARMACIE\"]");
        assertThat(claims.path("aud").toString()).contains("platform-api");

        // an unregistered return URL is refused before any login page
        HttpClient browser = HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).build();
        HttpResponse<String> wrong = browser.send(htmlGet(url("/oauth2/authorize?response_type=code&client_id=pharmacy-sentinel"
                + "&scope=openid&redirect_uri=" + enc("http://evil.example/cb") + "&code_challenge=" + challenge(randomVerifier())
                + "&code_challenge_method=S256")), HttpResponse.BodyHandlers.ofString());
        assertThat(wrong.statusCode()).isEqualTo(400);
        // without PKCE the public client gets nothing
        HttpResponse<String> noPkce = browser.send(htmlGet(url("/oauth2/authorize?response_type=code&client_id=pharmacy-sentinel"
                + "&scope=openid&redirect_uri=" + enc(sentinel))), HttpResponse.BodyHandlers.ofString());
        assertThat(location(noPkce)).as(noPkce.body()).startsWith(sentinel).contains("error=");
    }

    @Test
    void doctorLogsInWithCinAndOneTimePasswordAndGetsAccountClaims() throws Exception {
        String email = "dr.login." + RUN + "@example.ma";
        String cin = cin(1);
        long id = createDoctor(cin, email, "CHU_A_" + RUN, "CHU_B_" + RUN);

        PkceCode code = authorize(cin.toLowerCase(), email, true, "CHU_B_" + RUN);
        assertThat(code).as("login should succeed").isNotNull();
        HttpResponse<String> token = exchange(code);
        assertThat(token.statusCode()).as(token.body()).isEqualTo(200);

        JsonNode claims = claims(objectMapper.readTree(token.body()).path("access_token").asText());
        assertThat(claims.path("roles").toString()).isEqualTo("[\"MEDECIN\"]");
        assertThat(claims.path("uid").asText()).isEqualTo(String.valueOf(id));
        assertThat(claims.path("sub").asText()).isEqualTo(email);
        assertThat(claims.path("email").asText()).isEqualTo(email);
        assertThat(claims.path("inpe").asText()).as("seeded INPE next to uid / email / roles")
                .isEqualTo(String.format("INPE%09d", id));
        assertThat(claims.path("etablissements").toString()).contains("CHU_A_" + RUN, "CHU_B_" + RUN);
        assertThat(claims.path("etablissement_actif").asText()).isEqualTo("CHU_B_" + RUN);
        assertThat(claims.path("aud").toString()).contains("platform-api");
    }

    @Test
    void personWithSeveralRolesGetsThemAllInTheToken() throws Exception {
        String email = "multi." + RUN + "@example.ma";
        String cin = cin(2);
        long id = createDoctor(cin, email, "CHU_M_" + RUN);
        HttpResponse<String> added = api("POST", "/api/v1/ins/comptes/pharmaciens", """
                {"nom": "Ignored", "prenom": "Ignored", "cin": "%s", "email": "%s"}
                """.formatted(cin, email));
        assertThat(added.statusCode()).as(added.body()).isEqualTo(201);
        JsonNode account = objectMapper.readTree(added.body());
        assertThat(account.path("compte").path("id").asLong()).as("same account, not a second one").isEqualTo(id);
        assertThat(account.path("compte").path("roles").toString()).isEqualTo("[\"MEDECIN\",\"PHARMACIEN\"]");
        assertThat(account.path("inpe").asText()).isEqualTo(String.format("INPE%09d", id));

        JsonNode claims = claims(objectMapper.readTree(exchange(authorize(cin, email, true, null)).body())
                .path("access_token").asText());
        assertThat(claims.path("roles").toString()).isEqualTo("[\"MEDECIN\",\"PHARMACIEN\"]");
        assertThat(claims.path("uid").asText()).isEqualTo(String.valueOf(id));
        assertThat(claims.path("etablissements").toString()).isEqualTo("[\"CHU_M_" + RUN + "\"]");
        assertThat(claims.path("inpe").asText()).isEqualTo(String.format("INPE%09d", id));

        // removing one role keeps the account and the other role
        assertThat(api("DELETE", "/api/v1/ins/comptes/pharmaciens/" + id, null).statusCode()).isEqualTo(204);
        claims = claims(objectMapper.readTree(exchange(authorize(cin, email, true, null)).body())
                .path("access_token").asText());
        assertThat(claims.path("roles").toString()).isEqualTo("[\"MEDECIN\"]");
    }

    @Test
    void requestingAnUnauthorisedEtablissementIsRefusedAtTokenIssuance() throws Exception {
        String email = "dr.etab." + RUN + "@example.ma";
        String cin = cin(3);
        createDoctor(cin, email, "CHU_C_" + RUN);

        HttpResponse<String> token = exchange(authorize(cin, email, true, "CHU_OTHER"));

        assertThat(token.statusCode()).isEqualTo(400);
        assertThat(objectMapper.readTree(token.body()).path("error").asText()).isEqualTo("invalid_request");
    }

    @Test
    void wrongCodeUnknownCinPasswordFormAndDeactivatedAccountCannotLogIn() throws Exception {
        String email = "dr.off." + RUN + "@example.ma";
        String cin = cin(4);
        long id = createDoctor(cin, email, "CHU_D_" + RUN);

        assertThat(authorize(cin, email, false, null)).as("wrong code").isNull();
        assertThat(authorize(String.format("ZZ%06d", RUN_NUM), "nobody@example.ma", true, null)).as("unknown CIN").isNull();
        assertThat(passwordLogin(email, "anything")).as("non-admins have no password login").isNull();

        assertThat(api("DELETE", "/api/v1/ins/comptes/medecins/" + id, null).statusCode()).isEqualTo(204);
        SENT_CODES.remove(email);
        assertThat(authorize(cin, email, true, null)).as("deactivated").isNull();
        assertThat(SENT_CODES).as("no code sent to a deactivated account").doesNotContainKey(email);
    }

    @Test
    void superAdminLogsInWithEmailAndPassword() throws Exception {
        PkceCode code = passwordLogin("superadmin@smart-health.local", "superadmin-dev-secret");
        assertThat(code).isNotNull();

        JsonNode claims = claims(objectMapper.readTree(exchange(code).body()).path("access_token").asText());
        assertThat(claims.path("roles").toString()).isEqualTo("[\"SUPER_ADMIN\"]");
        assertThat(claims.has("etablissements")).isFalse();
        assertThat(claims.has("inpe")).as("only MEDECIN / PHARMACIEN have an INPE").isFalse();

        assertThat(passwordLogin("superadmin@smart-health.local", "wrong-password")).isNull();
    }

    @Test
    void patientLogsInWithCinAndGetsTheInsClaimWhichFollowsMerges() throws Exception {
        String cin = cin(5);
        String email = "patient." + RUN + "@example.ma";
        String ins = "INS-LT-" + RUN.toUpperCase() + "-P1";
        insertIdentity(ins, cin.toLowerCase(), "QUALIFIEE", null);

        HttpResponse<String> created = api("POST", "/api/v1/ins/comptes/patients", """
                {"ins": "%s", "email": "%s", "telephone": "+212611111111"}
                """.formatted(ins, email));
        assertThat(created.statusCode()).as(created.body()).isEqualTo(201);
        JsonNode account = objectMapper.readTree(created.body());
        long id = account.path("compte").path("id").asLong();
        assertThat(account.path("ins").asText()).isEqualTo(ins);
        assertThat(account.path("compte").path("cin").asText()).as("CIN = the identity's CNIE").isEqualTo(cin);
        assertThat(account.path("compte").path("nom").asText()).isEqualTo("Patient");
        assertThat(api("POST", "/api/v1/ins/comptes/patients", """
                {"ins": "%s", "email": "other.%s"}
                """.formatted(ins, email)).statusCode()).as("one account per identity").isEqualTo(409);

        String accessToken = objectMapper.readTree(exchange(authorize(cin, email, true, null)).body())
                .path("access_token").asText();
        JsonNode claims = claims(accessToken);
        assertThat(claims.path("roles").toString()).isEqualTo("[\"PATIENT\"]");
        assertThat(claims.path("ins").asText()).isEqualTo(ins);
        assertThat(claims.path("uid").asText()).isEqualTo(String.valueOf(id));
        assertThat(claims.path("email").asText()).isEqualTo(email);
        assertThat(claims.has("inpe")).isFalse();
        assertThat(claims.has("etablissements")).isFalse();

        // the real token opens the patient's own card and consent, not account management
        assertThat(bearer("GET", "/api/v1/ins/" + ins, accessToken).statusCode()).isEqualTo(200);
        assertThat(bearer("GET", "/api/v1/ins/" + ins + "/consent", accessToken).statusCode()).isEqualTo(200);
        assertThat(bearer("GET", "/api/v1/ins/comptes/patients", accessToken).statusCode()).isEqualTo(403);

        // the identity is merged into another one: the next token carries the surviving INS
        String survivor = "INS-LT-" + RUN.toUpperCase() + "-P2";
        insertIdentity(survivor, cin, "QUALIFIEE", null);
        jdbcTemplate.update("UPDATE patient SET statut = 'FUSIONNEE', merged_into_ins = ? WHERE ins = ?", survivor, ins);
        claims = claims(objectMapper.readTree(exchange(authorize(cin, email, true, null)).body()).path("access_token").asText());
        assertThat(claims.path("ins").asText()).isEqualTo(survivor);
        assertThat(objectMapper.readTree(api("GET", "/api/v1/ins/comptes/patients/" + id, null).body())
                .path("ins").asText()).isEqualTo(survivor);
    }

    @Test
    void doctorWhoIsAlsoAPatientGetsBothInpeAndIns() throws Exception {
        String cin = cin(6);
        String email = "dr.patient." + RUN + "@example.ma";
        long id = createDoctor(cin, email, "CHU_P_" + RUN);
        String ins = "INS-LT-" + RUN.toUpperCase() + "-P3";
        insertIdentity(ins, cin, "VALIDEE", null);

        HttpResponse<String> added = api("POST", "/api/v1/ins/comptes/patients", """
                {"ins": "%s", "email": "%s"}
                """.formatted(ins, email));
        assertThat(added.statusCode()).as(added.body()).isEqualTo(201);
        assertThat(objectMapper.readTree(added.body()).path("compte").path("id").asLong()).as("same account").isEqualTo(id);

        JsonNode claims = claims(objectMapper.readTree(exchange(authorize(cin, email, true, null)).body())
                .path("access_token").asText());
        assertThat(claims.path("roles").toString()).isEqualTo("[\"PATIENT\",\"MEDECIN\"]");
        assertThat(claims.path("inpe").asText()).isEqualTo(String.format("INPE%09d", id));
        assertThat(claims.path("ins").asText()).isEqualTo(ins);
    }

    private void insertIdentity(String ins, String cnie, String statut, String mergedInto) {
        jdbcTemplate.update("INSERT INTO patient (ins, cnie, nom, prenom, date_naissance, sexe, statut, merged_into_ins, "
                        + "organisme_amo, droits_ouverts, statut_ald) VALUES (?, ?, 'Patient', 'Test', '1900-01-01', 'F', ?, ?, 'CNSS', true, false)",
                ins, cnie, statut, mergedInto);
    }

    private HttpResponse<String> bearer(String method, String path, String accessToken) throws Exception {
        return http.send(HttpRequest.newBuilder(URI.create(url(path)))
                .header("Authorization", "Bearer " + accessToken)
                .header("Accept", "application/json")
                .method(method, HttpRequest.BodyPublishers.noBody())
                .build(), HttpResponse.BodyHandlers.ofString());
    }

    // ------------------------------------------------------------------ helpers: accounts

    private static String cin(int n) {
        return "LT" + String.format("%06d", (RUN_NUM + n * 7919L) % 1_000_000);
    }

    private long createDoctor(String cin, String email, String... etablissements) throws Exception {
        StringBuilder affectations = new StringBuilder();
        for (String etablissement : etablissements) {
            if (!affectations.isEmpty()) {
                affectations.append(',');
            }
            affectations.append("{\"etablissement_id\": \"").append(etablissement)
                    .append("\", \"service_affectation\": \"Cardiologie\"}");
        }
        HttpResponse<String> created = api("POST", "/api/v1/ins/comptes/medecins", """
                {"compte": {"nom": "Login", "prenom": "Test", "cin": "%s", "email": "%s"},
                 "specialite": "Cardiologie", "affectations": [%s]}
                """.formatted(cin, email, affectations));
        assertThat(created.statusCode()).as(created.body()).isEqualTo(201);
        return objectMapper.readTree(created.body()).path("compte").path("id").asLong();
    }

    private HttpResponse<String> api(String method, String path, String json) throws Exception {
        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(url(path)))
                .header("Authorization", "Bearer " + backofficeToken)
                .header("Accept", "application/json");
        if (json != null) {
            builder.header("Content-Type", "application/json").method(method, HttpRequest.BodyPublishers.ofString(json));
        } else {
            builder.method(method, HttpRequest.BodyPublishers.noBody());
        }
        return http.send(builder.build(), HttpResponse.BodyHandlers.ofString());
    }

    // ------------------------------------------------------------------ helpers: OAuth2 authorization-code + PKCE

    record PkceCode(String code, String verifier) {
    }

    private record Browser(HttpClient client, String verifier, String redirectUri) {
    }

    /** Starts the flow and lands on the login page; returns the browser and the CSRF token of the page. */
    private Map.Entry<Browser, String> openLoginPage(String etablissement) throws Exception {
        return openLoginPage("platform-dev-client", REDIRECT_URI, etablissement);
    }

    private Map.Entry<Browser, String> openLoginPage(String clientId, String redirectUri, String etablissement) throws Exception {
        HttpClient client = HttpClient.newBuilder()
                .cookieHandler(new CookieManager(null, CookiePolicy.ACCEPT_ALL))
                .followRedirects(HttpClient.Redirect.NEVER)
                .build();
        String verifier = randomVerifier();
        String authorize = url("/oauth2/authorize?response_type=code&client_id=" + clientId + "&scope=openid"
                + "&redirect_uri=" + enc(redirectUri) + "&state=st-" + RUN
                + "&code_challenge=" + challenge(verifier) + "&code_challenge_method=S256"
                + (etablissement != null ? "&etablissement_id=" + enc(etablissement) : ""));

        HttpResponse<String> toLogin = client.send(htmlGet(authorize), HttpResponse.BodyHandlers.ofString());
        assertThat(toLogin.statusCode()).isEqualTo(302);
        assertThat(location(toLogin)).endsWith("/login");

        HttpResponse<String> loginPage = client.send(htmlGet(url("/login")), HttpResponse.BodyHandlers.ofString());
        assertThat(loginPage.statusCode()).isEqualTo(200);
        assertThat(loginPage.body()).contains("CIN");
        return Map.entry(new Browser(client, verifier, redirectUri), csrf(loginPage));
    }

    /** CIN + one-time password; returns the authorization code, or null if the login is refused. */
    private PkceCode authorize(String cin, String email, boolean rightCode, String etablissement) throws Exception {
        return authorize(openLoginPage(etablissement), cin, email, rightCode);
    }

    private PkceCode authorize(Map.Entry<Browser, String> start, String cin, String email, boolean rightCode) throws Exception {
        Browser browser = start.getKey();

        SENT_CODES.remove(email);
        HttpResponse<String> sent = post(browser, "/login/otp/send", "cin=" + enc(cin) + "&_csrf=" + enc(start.getValue()));
        assertThat(sent.statusCode()).isEqualTo(302);
        assertThat(location(sent)).as("same answer whether or not the CIN exists").endsWith("/login/otp");

        HttpResponse<String> codePage = browser.client().send(htmlGet(url("/login/otp")), HttpResponse.BodyHandlers.ofString());
        assertThat(codePage.statusCode()).isEqualTo(200);
        String code = SENT_CODES.get(email);
        if (code == null) {
            code = "000000";
        }
        if (!rightCode) {
            code = code.equals("000000") ? "111111" : "000000";
        }
        HttpResponse<String> loggedIn = post(browser, "/login/otp", "code=" + code + "&_csrf=" + enc(csrf(codePage)));
        assertThat(loggedIn.statusCode()).isEqualTo(302);
        if (location(loggedIn).contains("error")) {
            return null;
        }
        return followToCallback(browser, loggedIn);
    }

    /** E-mail + password (SUPER_ADMIN only); returns the authorization code, or null if refused. */
    private PkceCode passwordLogin(String email, String password) throws Exception {
        Map.Entry<Browser, String> start = openLoginPage(null);
        HttpResponse<String> loggedIn = post(start.getKey(), "/login",
                "username=" + enc(email) + "&password=" + enc(password) + "&_csrf=" + enc(start.getValue()));
        assertThat(loggedIn.statusCode()).isEqualTo(302);
        if (location(loggedIn).contains("error")) {
            return null;
        }
        return followToCallback(start.getKey(), loggedIn);
    }

    private PkceCode followToCallback(Browser browser, HttpResponse<String> loggedIn) throws Exception {
        HttpResponse<String> toClient = browser.client().send(
                htmlGet(URI.create(url("/")).resolve(location(loggedIn)).toString()), HttpResponse.BodyHandlers.ofString());
        assertThat(toClient.statusCode()).as(toClient.body()).isEqualTo(302);
        String callback = location(toClient);
        assertThat(callback).startsWith(browser.redirectUri()).contains("state=st-" + RUN);
        Matcher code = Pattern.compile("[?&]code=([^&]+)").matcher(callback);
        assertThat(code.find()).isTrue();
        return new PkceCode(code.group(1), browser.verifier());
    }

    private HttpResponse<String> post(Browser browser, String path, String form) throws Exception {
        return browser.client().send(HttpRequest.newBuilder(URI.create(url(path)))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString(form))
                .build(), HttpResponse.BodyHandlers.ofString());
    }

    private static String csrf(HttpResponse<String> page) {
        Matcher csrf = CSRF.matcher(page.body());
        assertThat(csrf.find()).as("CSRF token on the page").isTrue();
        return csrf.group(1);
    }

    private HttpResponse<String> exchange(PkceCode code) throws Exception {
        return tokenRequest("platform-dev-client", "dev-secret", "grant_type=authorization_code&code=" + code.code()
                + "&redirect_uri=" + enc(REDIRECT_URI) + "&code_verifier=" + code.verifier());
    }

    private HttpResponse<String> tokenRequest(String clientId, String secret, String form) throws Exception {
        String basic = Base64.getEncoder().encodeToString((clientId + ":" + secret).getBytes(StandardCharsets.UTF_8));
        return http.send(HttpRequest.newBuilder(URI.create(url("/oauth2/token")))
                .header("Authorization", "Basic " + basic)
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString(form))
                .build(), HttpResponse.BodyHandlers.ofString());
    }

    private JsonNode claims(String jwt) throws Exception {
        return objectMapper.readTree(Base64.getUrlDecoder().decode(jwt.split("\\.")[1]));
    }

    private static HttpRequest htmlGet(String url) {
        return HttpRequest.newBuilder(URI.create(url)).header("Accept", "text/html").GET().build();
    }

    private static String location(HttpResponse<?> response) {
        return response.headers().firstValue("Location").orElse("");
    }

    private static String randomVerifier() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private static String challenge(String verifier) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII));
        return Base64.getUrlEncoder().withoutPadding().encodeToString(digest);
    }

    private static String enc(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8);
    }

    private String url(String path) {
        return "http://localhost:" + port + path;
    }
}
