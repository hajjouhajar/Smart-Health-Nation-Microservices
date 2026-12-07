# Deploying ms-identite-ins (Proxmox, Docker)

The identity service of the platform: the OAuth2 authorization server that issues every token, the user accounts and roles, the CIN + one-time-password login, and the INS identity services (matching, patient card, consent, merge / split). It runs with its own MySQL database.

| | |
|---|---|
| Proxmox host | `192.168.1.11` (the README also places G1's ms-facturation-amo and ms-ia-fraude on this host) |
| Containers | `ms-identite-ins` (port **8001**) and `ms-identite-ins-mysql` (internal, not exposed) |
| Depends on | MySQL (its own container), service-registry (`192.168.1.10:8761`) |
| Used by | api-gateway (routes and public keys), every service validating tokens (`/oauth2/jwks`) |
| Data | MySQL volume `identity-mysql-data` (accounts, OAuth2 clients and authorizations, sessions, MPI) and the **signing keystore** `secrets/identity-signing.p12`. **Back both up.** |

Platform start order: service-registry → **ms-identite-ins** → api-gateway → business services.

## 1. Prepare the Proxmox host

1. A VM or LXC container (Debian 12 / Ubuntu 22.04+) with at least **2 GB RAM** for this service and MySQL, plus whatever the other services on this host need. For **LXC**, run `pct set <vmid> -features nesting=1,keyctl=1` on the node first.
2. Docker Engine with Compose 2.24 or newer: `curl -fsSL https://get.docker.com | sh`.
3. Static IP `192.168.1.11`.
4. **Firewall:**
   - **8001:** reachable from the gateway (`192.168.1.10`) and from every service host, which download the public keys at `/oauth2/jwks`.
   - **3306:** bound to `127.0.0.1` by the compose file, never exposed.
5. Get the code:
   ```bash
   git clone https://github.com/alaaaa-ae/Smart-Health-Nation-Microservices.git
   cd Smart-Health-Nation-Microservices/ms-identite-ins
   ```

## 2. Create the token signing key

Outside the `dev` profile the service **refuses to start without a real RSA key**. Every token of the platform is signed with it.

Generate it once and keep it. If it changes, every issued token becomes invalid and everyone must log in again. `keytool` comes with Java; if the host has no Java, run it from the JRE image:

```bash
mkdir -p secrets
docker run --rm -it -v "$PWD/secrets:/out" eclipse-temurin:21-jre \
  keytool -genkeypair -alias identity-signing -keyalg RSA -keysize 3072 -storetype PKCS12 \
          -keystore /out/identity-signing.p12 -dname "CN=ms-identite-ins" -validity 825
# keytool asks for the keystore password: use the value you put in JWT_KEYSTORE_PASSWORD (section 3)
chmod 644 secrets/identity-signing.p12      # readable by the non-root user of the container
```

`secrets/` is ignored by Git and by the Docker build: the key is mounted read-only when the container runs and never baked into the image.

## 3. Configure

```bash
cp .env.example .env
nano .env          # replace every CHANGE ME; random values: openssl rand -base64 24
```

| Variable | Deployment value | Why |
|---|---|---|
| `SPRING_PROFILES_ACTIVE` | *(empty)* | Production settings: real keystore required, no demo data, OTP codes not logged. |
| `IDENTITY_ISSUER` | `http://192.168.1.10:8080` | The platform's public URL, which is the gateway. It becomes the `iss` claim and the base of `/.well-known/openid-configuration`. **The same value must be set in api-gateway** and in every service validating tokens. |
| `JWT_AUDIENCE` | `platform-api` | `aud` of the tokens (checked by the gateway and the services). |
| `JWT_KEYSTORE_PASSWORD`, `JWT_KEY_ALIAS`, `JWT_KEY_ID` | password from section 2, `identity-signing`, e.g. `identity-2026-12` | Opening the keystore; `JWT_KEY_ID` is the `kid` published in the JWKS. |
| `EUREKA_URL` | `http://192.168.1.10:8761/eureka/` | Registration in the registry. |
| `EUREKA_INSTANCE_IP_ADDRESS` | `192.168.1.11` | **Required in Docker:** the address the gateway uses to reach this service. Without it Eureka gets the container's `172.x` IP and the gateway answers 503. |
| `MYSQL_DATABASE`, `DB_USERNAME`, `DB_PASSWORD`, `MYSQL_ROOT_PASSWORD` | `identity_db`, `identity`, random, random | Used both to create the MySQL container and by the service. |
| `SEED_CLIENTS` | `true` | Creates the two OAuth2 clients at first start. With `true`, the four values below are **mandatory**: startup fails if one is missing. |
| `DEV_CLIENT_ID`, `DEV_CLIENT_SECRET` | `platform-dev-client`, random | The frontend's client (authorization code + PKCE). Give the secret to the frontend team. |
| `DEV_CLIENT_REDIRECT_URI` | the frontend's callback, e.g. `http://192.168.1.10:5173/callback` | Must exactly match the `redirect_uri` the frontend sends. |
| `DEV_BACKOFFICE_CLIENT_ID`, `DEV_BACKOFFICE_CLIENT_SECRET` | `platform-backoffice`, random | Machine client with the `comptes.gestion` scope (account management by scripts / services). |
| `ENTREPOT_CLIENT_SECRET` | random, or empty to skip | Creates client `entrepot-omop` (scope `stats.read`) for the G3 data warehouse. Send the id and secret to G3 privately. |
| `DPI_INGEST_CLIENT_SECRET` | random, or empty to skip | Creates client `dpi-ingest` (scope `entrepot.ingest`) for the G4 DPI, which pushes records to the warehouse. Send the id and secret to G4 privately. |
| `MDP_CLINIQUE_CLIENT_SECRET` | random, or empty to skip | Creates client `ms-mdp-clinique` (no scope) that ms-mdp-clinique uses to send security alerts to ms-macert-soc. Send the secret to its team privately. |
| `SENTINEL_REDIRECT_URIS` | Pharmacy Sentinel's callback on the server, or empty to skip | Creates the public login client `pharmacy-sentinel` (PKCE, no secret). Add Sentinel's origin to the gateway's `CORS_ALLOWED_ORIGINS` too. |
| `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_PASSWORD` | your admin e-mail, 12+ characters | The first administrator, created at first start only (e-mail + password login). |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_STARTTLS`, `OTP_MAIL_FROM` | your mail server, e.g. `smtp.gmail.com`, `587`, account, app password, `true` | Everyone except the admin logs in with a code **sent by e-mail**. Without SMTP nobody but the admin can log in. |
| `OTP_LOG_CODES` | `false` (`true` only for a classroom demo without SMTP) | `true` writes the codes to the container log instead (`docker logs ms-identite-ins`). |
| `FORWARD_HEADERS_STRATEGY` | `native` | Trusts the gateway's `X-Forwarded-*` headers (private-range addresses only), so login redirects point at the gateway. |
| `JAVA_OPTS`, `IMAGE_TAG` | see `.env.example` | JVM memory share; image tag for rollback. |

The compose file sets the database URL (`jdbc:mysql://mysql:3306/...`) and `JWT_KEYSTORE_PATH` itself. The other settings (OTP lifetime and attempts, matching thresholds) keep their defaults: see [README.md](README.md) section 4.

**Notes on the seeded clients and the admin:**
- They are created only if they don't exist yet. Changing a secret in `.env` later doesn't update an existing client: delete its row in `oauth2_registered_client` first, then restart.
- The administrator is created only when no active super admin exists. A new password in `.env` never overwrites an existing one.

## 4. Build and start

Start the registry on `192.168.1.10` first, then:

```bash
docker compose up -d --build
docker compose logs -f ms-identite-ins
```

The Maven build runs inside Docker and downloads every dependency (several hundred MB) on the first build, and again whenever `pom.xml` changes. Do it on a good connection: if the download breaks, the build step fails and restarts from zero on the next attempt. Keep the built image (`IMAGE_TAG`) so a later restart doesn't need the network.

On the first start, expect in the log:
1. Flyway migrating `identity_db` from version 1 to 8 (empty database: tables created).
2. `Seeded OAuth2 client 'platform-dev-client'` and `'platform-backoffice'`, plus one line for each of `entrepot-omop`, `dpi-ingest`, `ms-mdp-clinique` whose secret is set.
3. `Created SUPER_ADMIN account ...`.
4. `Started MsIdentiteInsApplication`, then the Eureka registration (`DiscoveryClient_MS-IDENTITE-INS ... registration status: 204`).

**Optional demo data** (DGSN register, patients, IPPs, consents for the INS screens):

```bash
docker compose exec -T mysql sh -c 'mysql -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"' \
  < ../seed/mysql/01-identite-ins-demo.sql
```

## 5. Check it works

```bash
docker compose ps                                                     # both containers healthy
curl -s http://192.168.1.11:8001/actuator/health                      # {"status":"UP"}
curl -s http://192.168.1.11:8001/oauth2/jwks                          # one RSA key, kid = JWT_KEY_ID
curl -s http://192.168.1.10:8080/.well-known/openid-configuration | grep -o '"issuer":"[^"]*"'
#   -> "issuer":"http://192.168.1.10:8080"  (through the gateway, once it runs)

# Back-office token through the gateway, then the account API
TOKEN=$(curl -s -u platform-backoffice:<DEV_BACKOFFICE_CLIENT_SECRET> -d grant_type=client_credentials \
  -d scope=comptes.gestion http://192.168.1.10:8080/oauth2/token | sed -E 's/.*"access_token":"([^"]+)".*/\1/')
curl -s -H "Authorization: Bearer $TOKEN" "http://192.168.1.10:8080/api/v1/ins/comptes/medecins?size=1"
```

Then log in through the browser:
1. Open `http://192.168.1.10:8080/login`.
2. **Administrateur** → the `SUPER_ADMIN_EMAIL` / password; or create a médecin with a CIN and log in with that CIN.
3. The code arrives by e-mail, or appears in `docker logs ms-identite-ins` with `OTP_LOG_CODES=true`.

## 6. Operate

| Task | Command |
|---|---|
| Logs | `docker compose logs -f --tail 200 ms-identite-ins` |
| Trace one request | `docker logs ms-identite-ins 2>&1 \| grep <X-Correlation-ID>` (every line written during a request shows `[cid=…]`, including one access line per request) |
| Restart the service only | `docker compose restart ms-identite-ins` |
| Update to the latest code | `git pull && docker compose up -d --build` (Flyway applies new migrations automatically) |
| Roll back the code | set `IMAGE_TAG` to the previous tag, `docker compose up -d`. **Not across a database migration:** restore the backup taken before the update. |
| Stop (keeps the data) | `docker compose down` |
| Delete everything, data included | `docker compose down -v` (irreversible) |

**Back up** before every update, and regularly:

```bash
docker compose exec -T mysql sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines "$MYSQL_DATABASE"' \
  > backup-identity-$(date +%F).sql
cp secrets/identity-signing.p12 /safe/place/          # the signing key, once
```

Restore: `docker compose exec -T mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"' < backup-identity-YYYY-MM-DD.sql`.

## 7. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Startup fails: no signing key / keystore cannot be opened | `secrets/identity-signing.p12` missing, wrong `JWT_KEYSTORE_PASSWORD`, or not readable (`chmod 644`). If the file was missing at the first `up`, Docker may have created a **directory** with that name: remove it and redo section 2. |
| Startup fails on `identity.dev-client...` / `must not be blank` | `SEED_CLIENTS=true` without one of `DEV_CLIENT_SECRET`, `DEV_CLIENT_REDIRECT_URI`, `DEV_BACKOFFICE_CLIENT_SECRET`. |
| `Communications link failure` at startup | MySQL not ready or wrong `DB_*` values; `docker compose ps mysql` must say healthy. |
| Gateway answers `503` for `/api/v1/ins/**` | Not registered, or registered with a `172.x` address: set `EUREKA_INSTANCE_IP_ADDRESS=192.168.1.11`. |
| Tokens rejected (`401`) by the gateway or services | `IDENTITY_ISSUER` differs between services, or the key changed. |
| `redirect_uri` error on login | `DEV_CLIENT_REDIRECT_URI` doesn't match exactly (scheme, host, port, path) what the frontend sends. |
| Users never receive the code | SMTP settings (the log shows `One-time password could not be sent`), or for a demo `OTP_LOG_CODES=true`. |
| Login page reached at `192.168.1.11:8001` instead of the gateway | `GATEWAY_TRUSTED_PROXIES` on the gateway (see api-gateway DEPLOYMENT.md, section 4). |

## 8. Security notes

- **Secrets live only in `.env` and `secrets/`** on the host (both git-ignored). Restrict them with `chmod 600 .env`.
- MySQL is not reachable from the network (bound to `127.0.0.1`). Port 8001 should only accept the gateway and the platform hosts.
- `OTP_LOG_CODES=true` makes the container log a login credential: classroom demo only.
- Plain HTTP on the classroom network. TLS, a secret manager for the keystore, key rotation and login lockout are listed in [README.md](README.md), section 9.
