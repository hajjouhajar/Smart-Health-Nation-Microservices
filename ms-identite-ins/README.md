# ms-identite-ins

Identity service of the Smart Health Nation platform. At this stage it is **only the OAuth2 / OpenID Connect authorization server infrastructure**, built on Spring Authorization Server. The account domain (users, roles, registration) will be added later.

## 1. Purpose

**What it does**
- Issues **RS256-signed JWT access tokens** (`client_credentials` today; `authorization_code` with PKCE plus `refresh_token` are configured for the dev client).
- Publishes its **JWK Set** (`/oauth2/jwks`) and **OIDC discovery** (`/.well-known/openid-configuration`).
- Sets `iss` to the configured issuer and `aud` to `platform-api` on every access token.
- Persists registered clients, authorizations and consents in **MySQL** through the JDBC services, and **HTTP sessions** through Spring Session JDBC, so replicas can share state.
- Manages its schema with **Flyway** only (`ddl-auto: validate`).
- Registers with Eureka as `MS-IDENTITE-INS`.
- Manages **user accounts** for every role, patients included (`/api/v1/ins/comptes/**`), one account per person (unique **CIN**) holding one or more roles, **login** by CIN + one-time password (e-mail + password for `SUPER_ADMIN` only) and tokens carrying `roles`, `uid`, `email`, `inpe` (médecins and pharmaciens), `ins` (patients), `etablissements`, `etablissement_actif` (see [11](#11-accounts-login-and-token-claims)).
- Returns **one uniform JSON format for every error** (see [12](#12-error-format)).

**What it deliberately does not do (yet)**
- **Patient login:** a patient's identity stays in the LOT 3 MPI; a SUPER_ADMIN or a receptionist creates their login account from the INS (`/comptes/patients`), and they log in with CIN + one-time password like everyone else. A token with only the PATIENT role sees only its own identity on the LOT 2/3 endpoints.
- It doesn't route traffic or protect other services. The gateway and each business service validate tokens themselves.

## 2. Place in the architecture

```
client ──► api-gateway :8080 ──lb://ms-identite-ins──► ms-identite-ins :8001 ──► MySQL (identity_db)
              │  validates JWT with keys from          │   Flyway, OAuth2 tables, SPRING_SESSION
              └──── GET http://localhost:8001/oauth2/jwks (direct)
                                                       │ register / heartbeat
                                                       ▼
                                              service-registry :8761
```

The issuer is fixed by configuration (`IDENTITY_ISSUER`, default `http://localhost:8001`), so tokens have the same `iss` whether they were requested directly or through the gateway. The gateway sends `X-Forwarded-*` headers, so browser redirects (for example to `/login`) point at the gateway.

**Security filter chains (in order)**
1. **Authorization server** ([`AuthorizationServerConfig`](src/main/java/com/g1/msidentiteins/security/AuthorizationServerConfig.java)): SAS endpoints with OIDC. Unauthenticated HTML requests are redirected to `/login`. Bearer tokens are accepted for `/userinfo`.
2. **Resource server for `/api/**`** ([`ResourceServerConfig`](src/main/java/com/g1/msidentiteins/security/ResourceServerConfig.java)): JWT required (issuer and audience checked, as on the gateway). Stateless, CSRF disabled.
3. **Default** ([`DefaultSecurityConfig`](src/main/java/com/g1/msidentiteins/security/DefaultSecurityConfig.java)): the login pages of the browser authorization-code flow (CIN + one-time password; e-mail + password form for `SUPER_ADMIN`). `/actuator/health`, `/actuator/info` and `/error` are public.

## 3. Tech stack and key dependencies

| | |
|---|---|
| Java / Boot / Cloud | 21 / Spring Boot 3.5.16 / Spring Cloud 2025.0.3 |
| Auth | Spring Authorization Server 1.5.8 (`spring-boot-starter-oauth2-authorization-server`), `spring-boot-starter-oauth2-resource-server`, `spring-boot-starter-security` |
| Persistence | MySQL 8 (`mysql-connector-j`), `spring-boot-starter-data-jpa`, `flyway-core` + `flyway-mysql`, `spring-session-jdbc` |
| Other | `spring-boot-starter-web`, `spring-boot-starter-validation`, `spring-cloud-starter-netflix-eureka-client`, `spring-boot-starter-actuator` |
| Test | `spring-boot-starter-test`, `spring-security-test`, `spring-boot-testcontainers`, Testcontainers `mysql` + `junit-jupiter` |

Package layout:

| Package | Contents |
|---|---|
| `config` | `IdentityProperties` (`identity.*`) |
| `security` | the three filter chains, `JwtConfig` (JWKSource + decoder), `SigningKeys`, `AccessTokenCustomizer`, `TokenClaims`, `AccountUserDetailsService` (login), `MethodSecurityConfig`, `PasswordEncoder` |
| `dev` | dev-profile client seeder |
| `web` | smoke-test controller |

## 4. Configuration

[`application.yml`](src/main/resources/application.yml) holds the shared settings. [`application-dev.yml`](src/main/resources/application-dev.yml) holds dev-only settings: the ephemeral key fallback and the seeded client.

| Environment variable | Default | Description |
|---|---|---|
| `SERVER_PORT` | `8001` | HTTP port. |
| `SPRING_PROFILES_ACTIVE` | *(none)* | `dev` = ephemeral signing key if none configured, OAuth2 clients seeded with local defaults, demo INS data. Empty for a deployment. |
| `DB_URL` | `jdbc:mysql://localhost:3306/identity_db?preserveInstants=true&connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true` | JDBC URL. **Keep the time-zone parameters**; Spring Authorization Server needs them on MySQL to store instants correctly. |
| `DB_USERNAME` | `identity` | DB user (local-dev default only). |
| `DB_PASSWORD` | `identity` | DB password (local-dev default only). |
| `IDENTITY_ISSUER` | `http://localhost:8001` | Token `iss` and discovery issuer. Must equal what the gateway and services validate. |
| `JWT_AUDIENCE` | `platform-api` | `aud` of access tokens. |
| `JWT_KEYSTORE_PATH` | *(empty)* | PKCS12 keystore with the RSA signing key, e.g. `file:/run/secrets/identity-signing.p12`. **Required outside `dev`.** Startup fails without it. |
| `JWT_KEYSTORE_PASSWORD` | *(empty)* | Keystore and key password (required when a path is set). |
| `JWT_KEY_ALIAS` | *(empty)* | Key entry alias. Empty means the keystore's single key entry. |
| `JWT_KEY_ID` | *(empty)* | `kid` in the JWKS and token headers. Empty means the RFC 7638 thumbprint (stable for a given key). |
| `EUREKA_URL` | `http://localhost:8761/eureka/` | Eureka server(s). |
| `EUREKA_INSTANCE_IP_ADDRESS` | *(detected)* | IP advertised in Eureka. **Set it in Docker** to the host's IP (the container IP is not reachable from other hosts). |
| `FORWARD_HEADERS_STRATEGY` | `native` | How `X-Forwarded-*` headers are honoured. With `native`, Tomcat trusts them only from private-range or loopback proxies. |
| `SUPER_ADMIN_EMAIL` / `SUPER_ADMIN_PASSWORD` | *(unset)*; dev: `superadmin@smart-health.local` / `superadmin-dev-secret` | First platform administrator, created at startup when no active `SUPER_ADMIN` exists (section 11). Set both or neither; password min. 8 characters, never logged. |
| `SUPER_ADMIN_NOM` / `SUPER_ADMIN_PRENOM` | `Administrateur` / `Plateforme` | Name of that account. |
| `SMTP_HOST` | *(unset)* | SMTP server that e-mails the one-time passwords. Unset: no code can be delivered (dev: logged instead). |
| `SMTP_PORT` / `SMTP_USERNAME` / `SMTP_PASSWORD` / `SMTP_STARTTLS` | `587` / *(unset)* / *(unset)* / `true` | SMTP port, login (auth enabled when a username is set; password never logged) and STARTTLS (required when `true`). |
| `OTP_MAIL_FROM` / `OTP_MAIL_SUBJECT` | `no-reply@smart-health.local` / `Votre code de connexion Smart Health` | Sender and subject of the OTP e-mail. |
| `OTP_LENGTH` / `OTP_TTL` | `6` / `5m` | Digits of the code; how long it stays valid. |
| `OTP_MAX_ATTEMPTS` / `OTP_RESEND_COOLDOWN` | `5` / `60s` | Wrong codes allowed before the code is refused (it stays refused until a new one is sent); minimum delay between two codes for one account, also after a lockout. |
| `OTP_LOG_CODES` | `false`; dev: `true` | **Dev only.** Without `SMTP_HOST`, write the code to the log (`WARN [DEV] One-time password ...`). Never enable in production. |
| `SEED_CLIENTS` | `false` (dev: `true`) | Create the two OAuth2 clients below at startup if they don't exist. Outside `dev`, the secrets and the redirect URI below have **no default** and startup fails if one is missing. |
| **seeded OAuth2 clients** (dev profile, or `SEED_CLIENTS=true`) | | |
| `DEV_CLIENT_ID` | `platform-dev-client` | Seeded client ID. |
| `DEV_CLIENT_SECRET` | dev: `dev-secret`; otherwise required | Frontend client secret (stored `{bcrypt}`-encoded). |
| `DEV_CLIENT_REDIRECT_URI` | dev: `http://localhost:3000/callback`; otherwise required | Redirect URI for `authorization_code` (the frontend's callback). |
| `DEV_CLIENT_ACCESS_TOKEN_TTL` | `15m` | Access-token lifetime. |
| `DEV_BACKOFFICE_CLIENT_ID` | `platform-backoffice` | Seeded back-office client (`client_credentials`, scope `comptes.gestion`). |
| `DEV_BACKOFFICE_CLIENT_SECRET` | dev: `backoffice-secret`; otherwise required | Its secret. |
| `DEV_BACKOFFICE_CLIENT_ACCESS_TOKEN_TTL` | `15m` | Its access-token lifetime. |
| **other groups' machine clients** (seeded like the clients above, each only if its secret is set) | | |
| `ENTREPOT_CLIENT_ID` / `ENTREPOT_CLIENT_SECRET` | `entrepot-omop` / dev: `entrepot-secret`; otherwise empty = not created | G3 data warehouse, scope `stats.read` (reads the groups' statistics through the gateway). |
| `DPI_INGEST_CLIENT_ID` / `DPI_INGEST_CLIENT_SECRET` | `dpi-ingest` / dev: `dpi-ingest-secret`; otherwise empty = not created | G4 DPI, scope `entrepot.ingest` (pushes FHIR bundles to ms-entrepot-omop). |
| `MDP_CLINIQUE_CLIENT_ID` / `MDP_CLINIQUE_CLIENT_SECRET` | `ms-mdp-clinique` / dev: `mdp-clinique-secret`; otherwise empty = not created | ms-mdp-clinique as an alert source, no scope: ms-macert-soc checks `sub = ms-mdp-clinique`. |
| `ENTREPOT_CLIENT_ACCESS_TOKEN_TTL`, `DPI_INGEST_CLIENT_ACCESS_TOKEN_TTL`, `MDP_CLINIQUE_CLIENT_ACCESS_TOKEN_TTL` | `15m` | Their access-token lifetimes. |
| **groups' frontend login clients** (each only if it has a redirect URI) | | |
| `SENTINEL_CLIENT_ID` / `SENTINEL_REDIRECT_URIS` | `pharmacy-sentinel` / dev: `http://localhost:5173/auth/callback`; otherwise empty = not created | Pharmacy Sentinel (React), **public** client: authorization code + PKCE S256, no secret, no refresh token. Comma-separated exact return URLs. |
| **docker-compose.yml** | | |
| `MYSQL_DATABASE` / `MYSQL_ROOT_PASSWORD` / `MYSQL_HOST_PORT` | `identity_db` / `root-dev-only` / `3306` | MySQL container (bound to `127.0.0.1`). It also uses `DB_USERNAME` and `DB_PASSWORD`. Deployment values: [.env.example](.env.example). |
| **integration test** | | |
| `IT_DB_URL` / `IT_DB_USERNAME` / `IT_DB_PASSWORD` | *(unset)* | Run the integration test against an existing MySQL instead of Testcontainers. |

Other fixed settings:
- Spring Session JDBC uses `initialize-schema: never` (Flyway creates the tables) and `cleanup-cron: "0 * * * * *"`. The session store needs no `store-type` property; that property was removed in Spring Boot 3.0 and the JDBC store is detected automatically.
- Actuator exposes only `health` and `info`, with details `when_authorized`.
- The Eureka instance ID is `ms-identite-ins:<ip>:<port>`, with `prefer-ip-address: true`.

## 5. Running locally

**Deploying on Proxmox (Docker):** see [DEPLOYMENT.md](DEPLOYMENT.md). The [Dockerfile](Dockerfile) builds the image, [docker-compose.yml](docker-compose.yml) runs the service with its MySQL, and [.env.example](.env.example) lists the deployment settings.

Prerequisites: JDK 21, plus Docker (for the bundled MySQL) **or** an existing MySQL 8. Start order: **service-registry → ms-identite-ins → api-gateway**.

```bash
cd ms-identite-ins

# 1. Database
docker compose up -d mysql                # MySQL 8.4 only, db identity_db, user identity/identity
#    port 3306 already taken? ->  MYSQL_HOST_PORT=3307 docker compose up -d mysql
#    and DB_URL='jdbc:mysql://localhost:3307/identity_db?preserveInstants=true&connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true'
#    Existing MySQL instead of Docker:
#      CREATE DATABASE identity_db;
#      CREATE USER 'identity'@'localhost' IDENTIFIED BY 'identity';
#      GRANT ALL ON identity_db.* TO 'identity'@'localhost';

# 2. Start with the dev profile (ephemeral key + seeded clients)
./mvnw spring-boot:run -Dspring-boot.run.profiles=dev     # Windows: mvnw.cmd ...
# or
./mvnw clean package && SPRING_PROFILES_ACTIVE=dev java -jar target/ms-identite-ins-0.0.1-SNAPSHOT.jar
```

Flyway applies `V1` to `V8` on first start. The log then shows a WARN about the **ephemeral** signing key and `Seeded OAuth2 client 'platform-dev-client'`.

Running **without** `dev` requires a real key:

```bash
keytool -genkeypair -alias identity-signing -keyalg RSA -keysize 3072 -storetype PKCS12 \
  -keystore identity-signing.p12 -dname "CN=ms-identite-ins" -validity 825
JWT_KEYSTORE_PATH=file:./identity-signing.p12 JWT_KEYSTORE_PASSWORD=... JWT_KEY_ID=identity-2026-01 \
  java -jar target/ms-identite-ins-0.0.1-SNAPSHOT.jar
```

## 6. Endpoints

All of these are also reachable through the gateway (`http://localhost:8080/...`), except the actuator endpoints.

| URL | Purpose |
|---|---|
| `POST /oauth2/token` | Token endpoint (`client_secret_basic`) |
| `GET /oauth2/authorize` | Authorization endpoint (authorization code + PKCE) |
| `GET /oauth2/jwks` | JWK Set (public key only, with `kid`) |
| `GET /.well-known/openid-configuration`, `/.well-known/oauth-authorization-server` | Discovery metadata |
| `POST /oauth2/introspect`, `POST /oauth2/revoke` | Introspection and revocation (client authentication required) |
| `GET /userinfo`, `/connect/logout` | OIDC UserInfo and RP-initiated logout (not routed through the gateway yet) |
| `GET /login`, `POST /login/otp/send` | Login step 1: CIN form, sends the one-time code (administrators: e-mail + password form, `POST /login`) |
| `GET /login/otp`, `POST /login/otp` | Login step 2: one-time code form and check |
| `POST /logout` | Logout |
| `GET /api/v1/ins/ping` | **Smoke-test endpoint (temporary):** returns `{"status":"ok","subject":…,"audience":…}` for a valid JWT. It exists only to prove end-to-end token validation and can be deleted once real endpoints exist ([`PingController`](src/main/java/com/g1/msidentiteins/web/PingController.java)). |
| `GET /actuator/health` (+ `/liveness`, `/readiness`), `/actuator/info` | Probes |

## 7. Verifying it works

```bash
# Token (directly; use :8080 to go through the gateway)
curl -s -u platform-dev-client:dev-secret -d grant_type=client_credentials http://localhost:8001/oauth2/token
# {"access_token":"eyJ...","token_type":"Bearer","expires_in":900}

TOKEN=$(curl -s -u platform-dev-client:dev-secret -d grant_type=client_credentials \
  http://localhost:8001/oauth2/token | python -c "import sys,json; print(json.load(sys.stdin)['access_token'])")

# Decode the claims: iss = http://localhost:8001, aud = platform-api, sub = platform-dev-client
echo "$TOKEN" | cut -d. -f2 | python -c "import sys,base64,json; s=sys.stdin.read().strip(); print(json.loads(base64.urlsafe_b64decode(s+'='*(-len(s)%4))))"

curl -s http://localhost:8001/oauth2/jwks                                # {"keys":[{"kty":"RSA","kid":"...",...}]}
curl -s http://localhost:8001/.well-known/openid-configuration           # "issuer":"http://localhost:8001"

curl -i http://localhost:8001/api/v1/ins/ping                          # 401, WWW-Authenticate: Bearer
curl -i -H "Authorization: Bearer $TOKEN" http://localhost:8001/api/v1/ins/ping
# 200 {"status":"ok","subject":"platform-dev-client","audience":["platform-api"]}

curl -s -o /dev/null -w "%{http_code}\n" -u platform-dev-client:wrong -d grant_type=client_credentials \
  http://localhost:8001/oauth2/token                                     # 401
```

A single-element `aud` is serialized as a string (`"aud":"platform-api"`). RFC 7519 allows this, and Spring resource servers treat it as a one-element list.

**Automated tests.** `./mvnw clean verify` runs **228 tests** (47 of them need MySQL).

| Test class | Needs DB | Covers |
|---|---|---|
| `AuthorizationServerIntegrationTest` (9) | **yes** | Flyway migrations applied, dev client seeded with a `{bcrypt}` secret, `client_credentials` token (`iss`, `aud`, `kid`, 15 min TTL, persisted), wrong secret → 401, JWKS without private parts, discovery issuer, ping 200/401, HTML authorize → 302 `/login`, public health. |
| `ComptesIntegrationTest` (9) | **yes** | Account API over HTTP on the real schema: lifecycle with affectations and soft delete, receptionist single active affectation, declarant service rule, mandate dates (service + CHECK constraint), role injection ignored, scope / role required, super admin bootstrap and rules, one person with several roles (role added by CIN, conflicts, removing one role deletes only its data, unique CIN), seeded INPE identical in `medecin` and `pharmacien`, ADMIN_PHARMACIE / ANALYSTE_FRAUDE / AGENT_AMO accounts. |
| `LoginAndTokenIntegrationTest` (10) | **yes** | Other groups' machine clients get tokens with their own scope only; public frontend client (`pharmacy-sentinel`): PKCE login without secret, unknown return URL and missing PKCE refused; real browser flow: CIN + one-time password → code → token with `roles`, `uid`, `sub`, `email`, `inpe`, `etablissements`, `etablissement_actif`; several roles in one token and removal reflected; unauthorised établissement refused; wrong code, unknown CIN, password form for non-admins and deactivated accounts refused; super admin e-mail + password (no `inpe`); patient account created from an INS, patient login with the `ins` claim (merge followed), doctor who is also a patient (`inpe` + `ins`). |
| `Lot3EndpointsIntegrationTest` (7), `MatchApiIntegrationTest` (6), `PatientRepositoryMatchingTest` (5) | **yes** | LOT 3 patient/consent/lifecycle endpoints and LOT 2 identity matching on MySQL; a patient-only token reads only its own identity (no other INS, no CNIE lookup, no matching). |
| `OtpServiceTest` (8) | no | Code sent and stored hashed, single use, refused after max attempts, the resend cooldown still applying after that lockout, expiry, resend cooldown, nothing sent for unknown / inactive / admin accounts or bad CIN, delivery failure propagated. |
| `MultiRoleAccountTest` (10) | no | Role added to the account of an existing CIN, same e-mail required, role twice, deactivated account, admin accounts exclusive, e-mail conflicts, role removal vs last role, CIN change conflicts. |
| `AffectationAndSimpleAccountRulesTest` (24), `RoleServicesTest` (12), `PharmacienServiceTest` (3), `ComptePatientServiceTest` (6) | no | Per-role affectation rules and role services with mocked repositories; seeded INPE of pharmaciens; patient accounts (identity rules, merge chain, receptionist limits). |
| `ClientSeedingSwitchTest` (4) | no | OAuth2 clients seeded only with `identity.seed-clients=true`, startup refused without secrets, both clients created when configured, other groups' machine clients created only when their secret is set. |
| `IdentityStatsDatabaseTest` (1), `StatsControllerTest` (5) | DB: **yes** / no | `GET /api/v1/identite/stats` (statistics read by the warehouse). |
| `SuperAdminServiceTest` (4), `SuperAdminBootstrapTest` (7) | no | Last active super admin protected; startup bootstrap (create, skip, reactivate, never promote another role, configuration errors). |
| `AccessTokenCustomizerTest` (11), `AccountUserDetailsServiceTest` (6) | no | Token claims (audience, roles from the account, `inpe`, `ins`, établissements of all affectation roles, établissement selection); password login limited to `SUPER_ADMIN`. |
| `ComptesControllersWebTest` (11), `SuperAdminControllerWebTest` (5), `ErrorHandlingWebTest` (12) | no | Paths, authorization (scope / `SUPER_ADMIN` / receptionist for patient accounts), validation and the uniform error format. |
| `CompteMappersTest` (5), `SigningKeysTest` (6), match tests (28), `MatchControllerTest` (7), `PatientControllerLot2Test` (7) | no | Mappers (no password in responses), signing key loading, matching algorithm and LOT 2 controllers. |

The database tests use **Testcontainers MySQL** when Docker is available. Without Docker, set `IT_DB_URL`/`IT_DB_USERNAME`/`IT_DB_PASSWORD` to run them against an existing database, e.g.

```bash
IT_DB_URL='jdbc:mysql://localhost:3306/identity_it?preserveInstants=true&connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true' \
IT_DB_USERNAME=identity IT_DB_PASSWORD=identity ./mvnw clean verify
```

If neither is available, those 47 tests are reported as **skipped**, not passed. Eureka is disabled in tests.

## 8. Security notes

- **Signing:** RSA (RS256) with an explicit `kid`. Outside `dev`, the key must come from a keystore; startup fails otherwise. In `dev` without a keystore, an **ephemeral** key is generated: tokens become invalid on restart and don't work across replicas (WARN logged).
- **Client secrets** are stored with `DelegatingPasswordEncoder` (`{bcrypt}…`). Argon2id can be adopted later without migrating existing hashes. Secrets are never logged.
- **Persistence:** OAuth2 authorizations, consents and clients are stored in MySQL, not in memory. Sessions are stored in `SPRING_SESSION`, so login state survives restarts and is shared by replicas.
- **Endpoints:** `/api/**` is stateless with JWT only. SAS endpoints enforce client authentication where the spec requires it. Form login keeps Spring Security's CSRF protection.
- **Dev-only:** the `dev` profile (ephemeral key, seeded `platform-dev-client` / `dev-secret`), the DB defaults `identity`/`identity`, the compose credentials, the `http://` URLs, and the test keystore. Outside `dev`, clients are seeded **only** with `SEED_CLIENTS=true` and explicit secrets (no defaults, startup fails otherwise).
- **Login:** CIN + one-time password for every role except `SUPER_ADMIN` (e-mail + password, bcrypt). Only ACTIF accounts can log in; deactivated accounts' refresh tokens stop working (checked at every token issuance).
- **One-time passwords:** random 6-digit codes from `SecureRandom`, stored only as a bcrypt hash, one pending code per account, valid 5 min, single use, refused after 5 wrong attempts, at most one new code per minute per account (a lockout does not reset that delay, so at most 5 guesses per minute). The answer to "send a code" is identical whether or not the CIN exists, and the CIN is kept in the server session between the two steps (never taken from the code form). CSRF protection applies to both steps.
- **Account management** (`/api/v1/ins/comptes/**`) requires a `SUPER_ADMIN` user token or the scope `comptes.gestion` (method security). In dev only the seeded back-office client has the scope. `/comptes/super-admins` accepts `SUPER_ADMIN` users only, so a machine client can never create an administrator. `/comptes/patients` also accepts `RECEPTIONNISTE` users, who may change only accounts whose sole role is PATIENT.
- **Patient tokens:** a token whose only role is PATIENT may read `GET /api/v1/ins/{ins}` and the consent of its own `ins` only; `/by-cnie/**` and `POST /match` answer 403. Professionals keep their access, including a person who is both patient and professional.
- **Super admin bootstrap:** never promotes an existing account of another role (startup fails instead), never overwrites the password of an active super admin, and the last active super admin cannot be deactivated (`422 DERNIER_SUPER_ADMIN`). Recovery when no administrator is left: set `SUPER_ADMIN_*` and restart (an inactive super admin with that e-mail is reactivated with the new password).
- **Errors** never expose stack traces or internal messages; 5xx are logged with the `correlation_id` returned to the client. Every log line written during a request carries it (`[cid=…]`), including one access line per request (`com.g1.msidentiteins.access`: method, path without query string, status, duration; `/actuator/**` excluded; `LOG_LEVEL_ACCESS=OFF` disables it).

## 9. Production TODOs

- **Key management:** store the keystore in a secret manager or KMS/HSM, with no key files in images.
- **Key rotation:** publish the next key in the JWKS before signing with it, keep the old key until the longest token TTL has passed, then remove it. That needs a multi-key `JWKSource` instead of `ImmutableJWKSet` with one key. Resource servers re-fetch the JWKS when they see an unknown `kid`.
- **TLS** everywhere, with an `https://` issuer and `server.forward-headers-strategy` matched to the real proxy chain.
- **Client registration:** manage production clients through a controlled process (admin API or migration), with no dev seeding.
- **Super admin:** set `SUPER_ADMIN_PASSWORD` from a secret store, change it after the first login, and consider unsetting the variables once the account exists. Add MFA for `SUPER_ADMIN` logins.
- **Database:** a dedicated least-privilege user (DML only; a separate migration user for Flyway), backups and point-in-time recovery, TLS to MySQL, and periodic purging of expired `oauth2_authorization` rows.
- **Hardening:** rate limiting and lockout on `/oauth2/token` and `/login` (at the gateway), audit logging of token issuance, and an Argon2id upgrade path.
- **One-time passwords:** set `SMTP_*` (and keep `OTP_LOG_CODES` off), stricter per-IP limits on `/login/otp/**` at the gateway, temporary lockout of a CIN after repeated failures, audit logging of OTP requests and logins, and an SMS channel (`OtpSender` implementation using `users.telephone`).
- **Accounts without CIN:** accounts created before V6 cannot log in until a CIN is set (`PATCH ... {"compte": {"cin": ...}}`); there is no endpoint yet to reactivate a deactivated account.
- **Actuator:** keep `health`/`info` only, or use a separate private management port.
- **Observability:** tracing (Micrometer Tracing + OTLP), and metrics on token issuance and failures.
- **Eureka:** authenticated or TLS registry URLs and several registry peers. On multi-NIC hosts, set `EUREKA_INSTANCE_IP_ADDRESS` (in local tests the instance advertised a Hyper-V adapter IP).
- **Resilience:** connection-pool sizing and DB timeouts.

## 10. Extension points

**Extending the domain**
1. **Schema:** add Flyway migrations starting at **`V9__...`** in `src/main/resources/db/migration` (`V1` to `V8` are taken; never edit an applied migration). JPA entities must match because `ddl-auto` is `validate`.
2. **Errors:** throw the typed exceptions of `com.g1.msidentiteins.web` (`BadRequestException`, `ForbiddenException`, `NotFoundException`, `ConflictException`, `BusinessRuleException`) with a stable business code. The status follows from the type and the advice renders the uniform format.
3. **Login UI:** replace the default login page with a custom one via `.formLogin(form -> form.loginPage("/login"))`, and keep it reachable through the gateway's `/login` route.
4. **REST endpoints:** put account-domain APIs under **`/api/v1/ins/**`**, the gateway's prefix for this service (platform routing convention, forwarded without rewriting). The `/api/**` resource-server chain already protects them with JWT.

**How business services validate tokens.** Each service validates the forwarded JWT itself, with the same three values as the gateway:

| Setting | Value (local) |
|---|---|
| Issuer (`iss`) | `IDENTITY_ISSUER` = `http://localhost:8001` |
| JWKS URI | `http://localhost:8001/oauth2/jwks` (direct URL, not `lb://`) |
| Audience (`aud`) | `platform-api` |

For Spring Boot services:

```yaml
spring:
  security:
    oauth2:
      resourceserver:
        jwt:
          jwk-set-uri: ${IDENTITY_JWK_SET_URI:http://localhost:8001/oauth2/jwks}
          issuer-uri: ${IDENTITY_ISSUER:http://localhost:8001}
          audiences: ${JWT_AUDIENCE:platform-api}
```

Other stacks (FastAPI, NestJS, Go) should use a JOSE library that verifies RS256 with keys from the JWKS URI, selected by `kid` and cached with refresh on an unknown `kid`. They must check `iss`, `aud`, `exp` and `nbf`.

## 11. Accounts, login and token claims

**Accounts** (every role) are managed under `/api/v1/ins/comptes/**`, one resource per role (e.g. `/medecins`, `/receptionnistes`, `/chercheurs`, `/super-admins`). Who may call them:

| Caller | Ordinary accounts | `/comptes/patients` | `/comptes/super-admins` |
|---|---|---|---|
| `SUPER_ADMIN` user (logged in, `roles: ["SUPER_ADMIN"]`) | yes | yes | yes |
| Machine client with scope **`comptes.gestion`** (dev: `platform-backoffice`) | yes | yes | **no** (403) |
| `RECEPTIONNISTE` user | 403 | yes (changes only patient-only accounts) | 403 |
| Any other token | 403 | 403 | 403 |

**Roles** (token claim `roles`; the exact strings other services check):

| Role | Account endpoint (`/api/v1/ins/comptes/...`) | Data kept here |
|---|---|---|
| `MEDECIN` | `/medecins` | INPE, Ordre number, speciality, établissement affectations |
| `RECEPTIONNISTE` | `/receptionnistes` | at most one ACTIVE établissement affectation |
| `PHARMACIEN` | `/pharmaciens` | INPE (profile owned by G3) |
| `ADMIN_PHARMACIE` | `/admins-pharmacie` | none (pharmacy administrator; pharmacy data stays with the owning group) |
| `CHERCHEUR` | `/chercheurs` | none (profile in ms-recherche) |
| `COMITE_RECHERCHE` | `/membres-comite-recherche` | none (ethics committee, ms-recherche) |
| `MEMBRE_COMITE_CERT` | `/membres-comite-certification` | agency number, role on the committee, mandate |
| `AGENT_AGENCE` | `/agents-agence` | agency number, unit |
| `DECLARANT_HOPITAL` | `/declarants-hopital` | staff number, hospital affectations (DSI / RSSI / SOC_LOCAL) |
| `ANALYSTE_CERT` | `/analystes-cert` | CERT number, team |
| `ANALYSTE_FRAUDE` | `/analystes-fraude` | none (AMO fraud analyst; ms-ia-fraude decides what they see) |
| `AGENT_AMO` | `/agents-amo` | none (health-insurance agent, CNSS / CNOPS) |
| `SUPER_ADMIN` | `/super-admins` | password (administrator-only account) |
| `PATIENT` | `/patients` | link to the MPI identity (`compte_patient`); name and CIN copied from the identity |

**One person, one account, several roles.** An account is identified by its **CIN** (unique, stored upper case) and holds one or more roles (`user_roles`). Creating an account on a role endpoint with a CIN that already has an account **adds that role** to it (same `id`): its e-mail must match the existing one (`409 EMAIL_DIFFERENT_POUR_CE_CIN`), it must not already have the role (`409 ROLE_DEJA_ATTRIBUE`) and must be active (`422 COMPTE_INACTIF`); its other fields are kept. `DELETE /comptes/<role>/{id}` removes only that role and its data (role table row, that role's affectations); if it was the last role, the whole account is deactivated instead. Responses carry `cin` and `roles` (a list), and affectations belong to one role. No password: these accounts log in with CIN + one-time password.

**INPE (médecins and pharmaciens).** Every MEDECIN and PHARMACIEN account gets an INPE (identifiant national du professionnel de santé) **generated by the service** when the role is created: `INPE` + the account id on 9 digits (e.g. `INPE000000042`). School project: a seeded value, never sent in requests and never verified. It is stored in `medecin.inpe` and in the `pharmacien` table (V7; one person with both roles has the same INPE in both), returned in the responses (`"inpe"`, next to `"compte"`) and carried in the token claim `inpe`. `/comptes/pharmaciens` responses are therefore `{"compte": {...}, "inpe": "..."}` like the other role resources; its requests are unchanged.

**Patients (`PATIENT`).** The identity stays in the MPI (`patient` table, `/api/v1/ins/{ins}`); the login account is created from it with `POST /api/v1/ins/comptes/patients` `{"ins": "...", "email": "...", "telephone": "..."}` by a SUPER_ADMIN, the back-office client or a receptionist. Name and CIN are copied from the identity (its CNIE), so the account always matches it. Rules: the identity must exist (`404 IDENTITE_INTROUVABLE`), must not be merged (`422 IDENTITE_FUSIONNEE`, use the surviving INS), must have a CNIE (`422 IDENTITE_SANS_CNIE`, e.g. a provisional identity), and can have only one account (`409 IDENTITE_DEJA_LIEE`). If the person already has an account (a doctor, say), the PATIENT role is added to it. Updates change e-mail and phone only; a receptionist cannot change an account that has other roles (`403 COMPTE_RESERVE_ADMINISTRATEUR`). Responses are `{"compte": {...}, "ins": "..."}`; the patient then logs in with CIN + one-time password and gets the `ins` claim.

**Super admin (`SUPER_ADMIN`).** The platform administrator: an administrator-only account (no other role, no établissement, CIN optional) that logs in with **e-mail + password** and gets `roles: ["SUPER_ADMIN"]`. The first one is created at startup from `SUPER_ADMIN_EMAIL` / `SUPER_ADMIN_PASSWORD` when no active super admin exists (in dev: `superadmin@smart-health.local` / `superadmin-dev-secret`). It can then create more super admins (`POST /api/v1/ins/comptes/super-admins`); the last active one cannot be deactivated.

**Downstream services** protect their own management endpoints by checking the role in the token, e.g. Spring: `@PreAuthorize("hasRole('SUPER_ADMIN')")` after mapping the `roles` claim to `ROLE_*` authorities (FastAPI / NestJS: `"SUPER_ADMIN" in claims["roles"]`). ms-identite-ins does not decide what a super admin may do in other services; each service owns that rule.

**Other groups' machine clients.** Services that call the platform without a logged-in user get their own `client_credentials` client, created at startup from `identity.service-clients` (application.yml) when its secret is set in `.env`; the `client_id` and secret are given to the group privately. Their tokens carry `scope` and `aud: platform-api`, no `roles`:

| Client | Scope | Used by | Checked by |
|---|---|---|---|
| `entrepot-omop` | `stats.read` | G3 data warehouse, to read the groups' statistics | the gateway on `/api/v1/identite/stats`, `/api/v1/amo/stats`, `/api/v1/fraude/stats` |
| `dpi-ingest` | `entrepot.ingest` | G4 DPI, to push FHIR bundles to `POST /api/v1/entrepot/ingest/fhir` | ms-entrepot-omop |
| `ms-mdp-clinique` | *(none)* | ms-mdp-clinique, to send security alerts to `POST /api/v1/macert/evenements` | ms-macert-soc, on `sub = ms-mdp-clinique` (a client_credentials token's `sub` is its `client_id`) |

Token: `POST http://<gateway>/oauth2/token` with HTTP Basic `client_id:client_secret` and `grant_type=client_credentials&scope=<scope>`. A scope the client was not given is refused (`400 invalid_scope`). To add a client, add an entry under `identity.service-clients` and its secret variable. A secret is only read when the client is first created: to change it later, delete the client's row in `oauth2_registered_client` and restart.

**Groups' frontend login clients.** A group frontend where people log in gets its own login client from `identity.frontend-clients` (application.yml), created when it has at least one return URL:

| Client | Type | Return URL (dev) |
|---|---|---|
| `platform-dev-client` | confidential (secret, refresh tokens) | `DEV_CLIENT_REDIRECT_URI` |
| `pharmacy-sentinel` | **public**: the React app exchanges the code itself, PKCE S256, no secret, no refresh token | `http://localhost:5173/auth/callback` |

Flow for a public client: `GET <gateway>/oauth2/authorize?response_type=code&client_id=pharmacy-sentinel&scope=openid&redirect_uri=<return URL>&state=<random>&code_challenge=<S256 of the verifier>&code_challenge_method=S256`, user logs in (CIN + e-mail code), the browser comes back to `<return URL>?code=...&state=...`, then `POST <gateway>/oauth2/token` (form: `grant_type=authorization_code`, `client_id`, `code`, `redirect_uri`, `code_verifier`; no Authorization header). The frontend's origin must be in the gateway's `CORS_ALLOWED_ORIGINS` (default includes `http://localhost:5173`). The return URL must match exactly; to add a frontend, add an entry under `identity.frontend-clients`.

Machine-to-machine example with the dev back-office client:

```bash
TOKEN=$(curl -s -u platform-backoffice:backoffice-secret -d grant_type=client_credentials -d scope=comptes.gestion \
  http://localhost:8080/oauth2/token | python -c "import sys,json; print(json.load(sys.stdin)['access_token'])")
curl -s -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" http://localhost:8080/api/v1/ins/comptes/medecins \
  -d '{"compte": {"nom": "Benali", "prenom": "Karim", "cin": "AB123456", "email": "dr@example.ma", "telephone": "+212612345678"},
       "specialite": "Cardiologie", "affectations": [{"etablissement_id": "CHU_RABAT", "service_affectation": "Cardiologie"}]}'
```

**Login** (frontends): OAuth2 authorization code + PKCE with `platform-dev-client` (dev). The authorize request sends the browser to the login pages (through the gateway at `/login/**`):

1. `GET /login`: the user types their **CIN**; a one-time code is e-mailed to the account's address (`POST /login/otp/send`).
2. `GET /login/otp`: the user types the **code** (`POST /login/otp`), and the browser goes back to the authorize request.

Administrators open "Administrateur" on the same page and use **e-mail + password** (`POST /login`). In dev without `SMTP_HOST`, the code is in the service log: `WARN ... [DEV] One-time password for <email> (account <id>): 123456`. A médecin or déclarant selects the établissement of the session by adding **`etablissement_id`** to the authorize request:

```
GET /oauth2/authorize?response_type=code&client_id=platform-dev-client&scope=openid
    &redirect_uri=http://localhost:3000/callback&code_challenge=...&code_challenge_method=S256&state=...
    &etablissement_id=CHU_RABAT
```

**Access-token claims** for user logins (`client_credentials` tokens only carry `scope`):

| Claim | Content |
|---|---|
| `sub` | The account e-mail (unchanged by the CIN login) |
| `uid` | Account id (`users.id`, as a string): the unique identifier other services (e.g. ms-recherche) link to |
| `email` | Account e-mail |
| `inpe` | MEDECIN / PHARMACIEN accounts only: the seeded INPE (see the INPE paragraph above); absent for other roles |
| `ins` | PATIENT accounts only: the INS of the patient's MPI identity. If that identity was merged, the surviving INS (resolved at each issuance). The other groups use it to find the patient's data. |
| `roles` | **Every** role of the account, in a stable order, e.g. `["MEDECIN","PHARMACIEN"]`, `["PATIENT"]` or `["SUPER_ADMIN"]` (role enum order, so `["PATIENT","MEDECIN"]` for a doctor who is also a patient: check membership, never `roles[0]`); current at each issuance (a refresh reflects added or removed roles). Frontends personalise the interface from this list. |
| `etablissements` | Accounts with a MEDECIN / DECLARANT_HOPITAL / RECEPTIONNISTE role: authorised établissements (ACTIVE affectations of all those roles, no duplicates) |
| `etablissement_actif` | The requested `etablissement_id`, or the only authorised établissement; absent if there are several and none was chosen |
| `iss`, `aud` | Issuer and `platform-api` |

To switch établissement, log in again with another `etablissement_id`. Requesting an établissement the user is not authorised for, or refreshing a token of a deactivated account, fails with the standard OAuth2 errors `invalid_request` / `invalid_grant`.

## 12. Error format

Every error from `/api/**` (business rules, validation, missing or invalid token, missing permission, unknown path, unexpected failure) has the same JSON shape. Success responses are not wrapped. OAuth2 endpoints (`/oauth2/*`) keep the standard OAuth2 error format (`error`, `error_description`).

```json
{
  "status": 409,
  "error": "Conflict",
  "code": "EMAIL_DEJA_UTILISE",
  "message": "Cette adresse e-mail est déjà utilisée.",
  "path": "/api/v1/ins/comptes/medecins",
  "timestamp": "2026-11-29T21:40:00Z",
  "correlation_id": "6f1c2b6e-...",
  "details": []
}
```

- `code`: stable, for program logic (frontend `switch`). `message`: human-readable (French), may change.
- `details`: field errors for `VALIDATION_ERROR` / `MALFORMED_REQUEST`, with JSON field names (e.g. `{"field": "compte.email", "message": "..."}`); empty otherwise.
- `correlation_id`: also in the `X-Correlation-ID` response header. Send your own (letters, digits, `.`, `_`, `-`, max 64) to trace a request end to end, and quote it when reporting a 500.

| Status | Meaning | Codes |
|---|---|---|
| 400 | Invalid request | `VALIDATION_ERROR`, `MALFORMED_REQUEST`, `MISSING_PARAMETER`, `INVALID_PARAMETER`, `INVALID_SORT`; business: `DATES_MANDAT_INVALIDES`, `SERVICE_AFFECTATION_INVALIDE`, `INVALID_INS`, `INVALID_CNIE`, `SAME_INS` |
| 401 | Missing or invalid token | `UNAUTHENTICATED` |
| 403 | Authenticated but not allowed | `FORBIDDEN` |
| 404 | Not found | `RESOURCE_NOT_FOUND`; business: `COMPTE_INTROUVABLE`, `AFFECTATION_INTROUVABLE`, `INS_NOT_FOUND`, `SOURCE_INS_NOT_FOUND`, `TARGET_INS_NOT_FOUND` |
| 405 / 406 / 415 | Wrong method / response format / content type | `METHOD_NOT_ALLOWED`, `NOT_ACCEPTABLE`, `UNSUPPORTED_MEDIA_TYPE` |
| 409 | Conflict with existing data or state | `DATA_CONFLICT`; business: `EMAIL_DEJA_UTILISE`, `IDENTIFIANT_DEJA_UTILISE`, `AFFECTATION_EN_DOUBLE`, `AFFECTATION_ACTIVE_EXISTANTE`, `INS_MERGED`, `TARGET_IS_MERGED`, `MERGE_TARGET_MISMATCH`, `SOURCE_ALREADY_MERGED`, `SOURCE_NOT_MERGED` |
| 422 | Valid request, forbidden by a business rule | `AFFECTATION_NON_AUTORISEE`, `ROLE_NON_SUPPORTE` |
| 500 / 503 | Unexpected failure / unavailable | `INTERNAL_ERROR`, `SERVICE_UNAVAILABLE` (no internal details) |

Errors produced before the request reaches this service (gateway `429` rate limit, gateway `503` circuit-breaker fallback in `application/problem+json`) come from the api-gateway and do not use this format.
