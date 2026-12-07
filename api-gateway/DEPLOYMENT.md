# Deploying api-gateway (Proxmox, Docker)

The single public entry point of the platform. It validates the JWTs issued by ms-identite-ins, routes `/api/v1/<service>/**` to the services registered in Eureka, and applies CORS, rate limiting (Redis), circuit breakers and the uniform error format. Browsers and frontends only ever talk to this gateway.

| | |
|---|---|
| Proxmox host | `192.168.1.10` (shared with service-registry) |
| Containers | `api-gateway` (port **8080**, public on the LAN) and `api-gateway-redis` (internal, not exposed) |
| Depends on | service-registry (`192.168.1.10:8761`), ms-identite-ins (`192.168.1.11:8001`, its public keys) |
| Data | none (rate-limit counters in Redis are short-lived and not persisted) |

Platform start order: service-registry → ms-identite-ins → **api-gateway** → business services. Starting the gateway earlier is harmless: routes answer `503` until their service registers.

## 1. Prepare the Proxmox host

Same host as the registry (see [service-registry/DEPLOYMENT.md](../service-registry/DEPLOYMENT.md), section 1): Docker Engine with Compose 2.24 or newer, static IP `192.168.1.10`, and nesting enabled for an LXC container. Allow about **1 GB RAM** for the gateway and Redis.

**Firewall:**
- **8080:** open to the whole LAN (browsers, frontends).
- **8761:** internal hosts only (registry).
- **6379:** bound to `127.0.0.1` by the compose file, never exposed.

The gateway itself must reach:
- `192.168.1.11:8001`: identity keys and routes
- every business service's host and port

```bash
git clone https://github.com/alaaaa-ae/Smart-Health-Nation-Microservices.git
cd Smart-Health-Nation-Microservices/api-gateway
```

## 2. Configure

```bash
cp .env.example .env
nano .env          # replace the CHANGE ME values
```

| Variable | Deployment value | Why |
|---|---|---|
| `EUREKA_URL` | `http://192.168.1.10:8761/eureka/` | Where services are looked up. |
| `EUREKA_INSTANCE_IP_ADDRESS` | `192.168.1.10` | The gateway registers too; without it, Eureka would list the container's `172.x` address. |
| `IDENTITY_ISSUER` | `http://192.168.1.10:8080` | **Must be identical** to `IDENTITY_ISSUER` in ms-identite-ins: tokens whose `iss` differs are rejected (401). |
| `IDENTITY_JWK_SET_URI` | `http://192.168.1.11:8001/oauth2/jwks` | The identity service's public keys (a direct URL, `lb://` cannot be used here). |
| `JWT_AUDIENCE` | `platform-api` | Expected `aud` of every token. |
| `CORS_ALLOWED_ORIGINS` | the frontend URL(s), e.g. `http://192.168.1.10:5173` | Browsers may only call the API from these origins (exact values, comma-separated, no wildcard). |
| `GATEWAY_TRUSTED_PROXIES` | `'192\.168\.1\.\d{1,3}\|127\.0\.0\.1\|0:0:0:0:0:0:0:1'` | **Required for login.** The gateway forwards the browser's host (`X-Forwarded-Host`) only for these callers, and that is what lets ms-identite-ins send browsers back to `http://192.168.1.10:8080/login`. The default only trusts `localhost`. |
| `RATE_LIMIT_TRUSTED_PROXIES` | `0` | No proxy in front of the gateway: the rate limit is keyed on the real client IP. |
| `REDIS_PASSWORD` | a long random value | Redis password (the compose file passes it to both containers). |
| `FRAUDE_SERVICE_URI` | `http://192.168.1.11:8003` | **Required for the fraud routes** (`/api/v1/fraude/**`, `/api/v1/fraud/analyze`, `/api/v1/fraud/cases/**`). ms-ia-fraude does not register in Eureka, so this route uses a direct URL; the default `http://localhost:8003` points at the gateway container itself and fails in Docker. |
| `HEALTH_IDENTITY_URI`, `HEALTH_FACTURATION_URI`, `HEALTH_FRAUDE_URI`, `HEALTH_ENTREPOT_URI` | `http://192.168.1.11:8001`, `…:8002`, `…:8003`, `http://192.168.1.13:8006` | Targets of the public page `/actuator/health/services`. |
| `JAVA_OPTS`, `IMAGE_TAG` | see `.env.example` | JVM memory share; image tag for rollback. |

The compose file sets `REDIS_HOST=redis` (the Redis container) itself. Every other setting, such as rate limits, timeouts and circuit breakers, keeps its default from `application.yml`; see [README.md](README.md) section 4.

## 3. Build and start

Start the registry first, and ideally ms-identite-ins too, then:

```bash
docker compose up -d --build
docker compose logs -f api-gateway
```

The Maven build runs inside Docker and downloads every dependency on the first build, and again whenever `pom.xml` changes. Do it on a good connection: if the download breaks, the build step fails and restarts from zero on the next attempt. Keep the built image (`IMAGE_TAG`) so a later restart doesn't need the network.

Startup is done when the log shows `Started ApiGatewayApplication`. It takes up to about **60 s** before the gateway knows a freshly started service: the registry refreshes its answers every 30 s, and the gateway re-reads them every 30 s. Until then that service's routes answer `503`, which is normal. Don't hammer them in that window: about ten failed calls open the circuit breaker, which then answers `503` for 10 s before trying again.

## 4. Check it works

From any machine on the LAN:

```bash
# Gateway alive (liveness stays UP even if a downstream service is down)
curl -s http://192.168.1.10:8080/actuator/health/liveness            # {"status":"UP"}

# Routed to ms-identite-ins: OIDC discovery, issuer = the gateway URL
curl -s http://192.168.1.10:8080/.well-known/openid-configuration | grep -o '"issuer":"[^"]*"'

# No token -> 401 with the uniform error body
curl -i http://192.168.1.10:8080/api/v1/ins/ping

# Login page served through the gateway
curl -s -o /dev/null -w "%{http_code}\n" http://192.168.1.10:8080/login             # 200

# State of every downstream service (public page)
curl -s http://192.168.1.10:8080/actuator/health/services
```

**Login redirect check (important):** open `http://192.168.1.10:8080/oauth2/authorize?response_type=code&client_id=platform-dev-client&scope=openid&redirect_uri=<DEV_CLIENT_REDIRECT_URI>&code_challenge=abc&code_challenge_method=S256` in a browser. The address bar must show **`http://192.168.1.10:8080/login`**. If it shows `192.168.1.11:8001`, `GATEWAY_TRUSTED_PROXIES` doesn't match your machine's IP. Always use the LAN address, also on the Proxmox host itself: a request to `http://localhost:8080` reaches the gateway container from the Docker bridge address (`172.x.0.1`), which the regex above does not trust, so its login redirects go to `192.168.1.11:8001`.

## 5. Operate

| Task | Command |
|---|---|
| Logs | `docker compose logs -f --tail 200 api-gateway` |
| Trace one request | `docker logs api-gateway 2>&1 \| grep <X-Correlation-ID>` (one access line per request; the same id appears in ms-identite-ins's log as `[cid=…]`) |
| Restart the gateway only | `docker compose restart api-gateway` |
| Update to the latest code | `git pull && docker compose up -d --build` |
| Roll back | set `IMAGE_TAG` to the previous tag in `.env`, then `docker compose up -d` |
| Stop (Redis included) | `docker compose down` |

If Redis stops, the gateway keeps working and **fails open**: requests pass without rate limiting, and the log shows a WARN `Rate limiter FAILING OPEN` every 30 s at most. Restarting Redis restores rate limiting without restarting the gateway.

## 6. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Every API call returns `401` with a valid-looking token | `IDENTITY_ISSUER` differs between the gateway and ms-identite-ins, or the token was issued by another instance. Compare the token's `iss` with `.env`. |
| `401` and a log about fetching keys | The gateway cannot reach `IDENTITY_JWK_SET_URI`: `curl http://192.168.1.11:8001/oauth2/jwks` from this host. |
| `503 SERVICE_UNAVAILABLE` for a route | The service isn't registered in Eureka (check the dashboard), is registered with a `172.x` IP, or is down. |
| Login sends the browser to `192.168.1.11:8001` | `GATEWAY_TRUSTED_PROXIES` doesn't match the client IP (see section 4). |
| Browser error "blocked by CORS policy" | Add the frontend's exact origin (scheme, host, port) to `CORS_ALLOWED_ORIGINS`, then `docker compose up -d`. |
| `429 TOO_MANY_REQUESTS` during tests | Normal limits: 10 token requests burst per IP, 40 API requests burst per user. Raise `RATE_LIMIT_*` in `.env` for load tests. |
| `/actuator/health` says DOWN but routing works | The overall health includes Redis and breakers; Docker uses `/actuator/health/liveness` on purpose. Check `docker compose ps redis`. |

## 7. Security notes

- **Only port 8080 should be reachable from outside the platform.** Services should accept traffic from the gateway and each other only.
- Traffic is plain HTTP inside the classroom network. For anything public, put TLS in front, either at the gateway or at a reverse proxy, and switch the issuer and URLs to `https://`. See [README.md](README.md), section 9.
- `GATEWAY_TRUSTED_PROXIES` trusts the LAN clients' `X-Forwarded-*` headers. That is acceptable on the classroom network; behind a real load balancer, trust only the balancer's address.
