# api-gateway

Single entry point of the Smart Health Nation platform. It's a **reactive** Spring Cloud Gateway (WebFlux/Netty) that validates JWT access tokens issued by `ms-identite-ins` and routes requests to services discovered through Eureka. Circuit breakers, retries and Redis-backed rate limiting protect the identity routes (see [11. Resilience](#11-resilience)).

## 1. Purpose

**What it does**
- Routes requests to services through Eureka plus Spring Cloud LoadBalancer (`lb://<service>`) using **explicit routes only**. Discovery-locator auto-routing is off.
- Acts as an **OAuth2 resource server**. It validates the JWT signature (RS256, keys from the identity service's JWKS), `exp`/`nbf`, `iss` and `aud`.
- Returns `401` with `WWW-Authenticate: Bearer` for missing or invalid tokens, and never redirects.
- Forwards the client's `Authorization` header **unchanged** and leaves paths as they are.
- Answers CORS (including preflight) at the edge.
- Protects `ms-identite-ins` with a **rate limiter → circuit breaker → retry** chain on each identity route.

**What it deliberately does not do**
- It does **not issue tokens** and has no login of its own. `/oauth2/**`, `/login` and so on are just forwarded to `ms-identite-ins`.
- It does **not** add, rewrite or invent identity headers, and doesn't put tokens in bodies. Downstream services must validate the JWT themselves.
- It has no sessions and no CSRF protection, since it is a stateless bearer-token edge.
- Its fallbacks never return a fake success. An unavailable service gets an honest `503`.

## 2. Place in the architecture

```
 client / SPA ──HTTP──► api-gateway :8080 ──lb://ms-identite-ins──► ms-identite-ins :8001
                         │   │   ▲                                     │
      JWT check: JWKS ───┘   │   │ fetch registry                      │ register
      (direct URL :8001)     │   │                                     ▼
          rate-limit buckets ▼   service-registry :8761 ◄── register ── api-gateway
                         Redis :6379
```

**Identity routes.** All three go to `lb://ms-identite-ins`. A lower `order` is evaluated first, so the more specific token route wins.

| Route id | Order | Paths (forwarded unchanged) | Auth at gateway |
|---|---|---|---|
| `identity-token` | 1 | `/oauth2/token` | public |
| `identity-oauth2` | 2 | `/oauth2/**`, `/.well-known/**`, `/login`, `/login/**`, `/logout` | public |
| `identity-api` | 3 | `/api/v1/ins/**` | JWT required |

**Business API routes (JWT required).** These follow the platform routing convention: one prefix per service. All of them are configured in [`application.yml`](src/main/resources/application.yml). The route id is the service name. Resilience filters aren't applied to these yet; see [11.8](#118-production-todos).

| Route | Service (`lb://`) | Group | Proxmox IP | Port |
|---|---|---|---|---|
| `/api/v1/ins/**` | `ms-identite-ins` (route `identity-api`) | G1 | `192.168.1.11` | `8001` |
| `/api/v1/fse/**` | `ms-facturation-amo` | G1 | `192.168.1.11` | `8002` |
| `/api/v1/fraude/**` | `ms-ia-fraude` | G1 | `192.168.1.11` | `8003` |
| `/api/v1/sentinel/**` | `ms-pharmacy-sentinel` | G2 | `192.168.1.12` | `8004` |
| `/api/v1/citizen/**` | `ms-citizen-multilingual` | G2 | `192.168.1.12` | `8005` |
| `/api/v1/entrepot/**` | `ms-entrepot-omop` | G3 | `192.168.1.13` | `8006` |
| `/api/v1/recherche/**` | `ms-recherche` | G3 | `192.168.1.13` | `8007` |
| `/api/v1/complications/**` | `ms-ia-complications` | G3 | `192.168.1.13` | `8008` |
| `/api/v1/ai-grc/**` | `ms-ai-grc` | G4 | `192.168.1.14` | `8009` |
| `/api/v1/certification/**` | `ms-certification-dm-ia` | G4 | `192.168.1.14` | `8010` |
| `/api/v1/macert/**` | `ms-macert-soc` | G4 | `192.168.1.14` | `8011` |
| `/fhir/v1/mdp/**` | `ms-mdp-clinique` | G4 | `192.168.1.14` | `8012` |
| `/fhir/v1/exchange/**` | `ms-health-data-exchange` | G5 | `192.168.1.15` | `8013` |
| `/api/v1/discharge/**` | `ms-hospital-discharge` | G5 | `192.168.1.15` | `8014` |
| `/api/v1/scribe/**` | `ms-medical-scribe` | G5 | `192.168.1.15` | `8015` |

The gateway finds targets through Eureka, so the IPs and ports above are where each service runs, not gateway settings. To be reachable, a service must:
- register in Eureka under exactly the service name above (any framework; see the service-registry README)
- serve its endpoints **under its own prefix**, because paths are forwarded unchanged (`/api/v1/fse/invoices` reaches `ms-facturation-amo` as `/api/v1/fse/invoices`)

Until a service is registered, its route returns `503`.

Public without a token: the `identity-token` and `identity-oauth2` routes, plus `/actuator/health` (and its probes) and `/actuator/info`. **Everything else requires a valid JWT**, including direct calls to `/fallback/**`. An authenticated request to an unrouted path returns `404`.

The JWKS is fetched from a **direct URL** (`IDENTITY_JWK_SET_URI`), because the JWT decoder can't resolve `lb://`. Because both `jwk-set-uri` and `issuer-uri` are set, the gateway makes no call to the identity service at startup. Keys are fetched on the first request.

## 3. Tech stack and key dependencies

| | |
|---|---|
| Java / Boot / Cloud | 21 / Spring Boot 3.5.16 / Spring Cloud 2025.0.3 (Gateway 4.3.5, CircuitBreaker 3.3.3, Resilience4j 2.2.0) |
| Runtime | `spring-cloud-starter-gateway-server-webflux`, `spring-cloud-starter-netflix-eureka-client`, `spring-cloud-starter-loadbalancer`, `spring-boot-starter-security`, `spring-boot-starter-oauth2-resource-server`, `spring-boot-starter-actuator`, `spring-cloud-starter-circuitbreaker-reactor-resilience4j`, `spring-boot-starter-data-redis-reactive` (Lettuce) |
| Test | `spring-boot-starter-test`, `spring-security-test`, `spring-boot-testcontainers`, `org.testcontainers:junit-jupiter`, `org.wiremock:wiremock-standalone:3.13.2` (the only pinned version, since no BOM manages it; the standalone build shades Jetty) |

**Hard rule: never add `spring-boot-starter-web`** or anything that brings in Spring MVC or Tomcat. Check with `./mvnw dependency:tree`: there must be no `spring-webmvc`, `tomcat-embed-core` or servlet API. The only "tomcat" artifact is `tomcat-embed-el`, the Jakarta EL library that Hibernate Validator needs. The gateway starter brings it in through `spring-boot-starter-validation`; it is not a web server.

Routes use the Spring Cloud 2025.0 property namespace `spring.cloud.gateway.server.webflux.*`. The old `spring.cloud.gateway.*` prefix is deprecated since 4.3.0.

Code:

| Package | Class | What it does |
|---|---|---|
| `security` | `SecurityConfig` | filter chain and CORS |
| `config` | `CorsProperties`, `RateLimitProperties`, `FallbackProperties` | bound settings |
| `resilience` | `KeyResolverConfig` | rate-limit keys |
| `resilience` | `FailOpenAwareRedisRateLimiter` | rate limiter with fail-open warning |
| `resilience` | `ResilienceConfig` | limiter bean and breaker transition logging |
| `resilience` | `OriginalPathRecordingFilter` | keeps the original path for the fallback |
| `web` | `FallbackController`, `CorrelationIdWebFilter`, `UniformErrorBodyWebFilter`, `GatewayErrorAttributes`, `GatewayErrors`, `ErrorResponse` | uniform JSON error format (section 12), correlation id |

Routes and all tuning values are in [`application.yml`](src/main/resources/application.yml).

## 4. Configuration

| Environment variable | Default | Description |
|---|---|---|
| `SERVER_PORT` | `8080` | HTTP port. |
| `SPRING_PROFILES_ACTIVE` | *(none)* | `dev` logs which route matched each request. |
| `EUREKA_URL` | `http://localhost:8761/eureka/` | Eureka server(s), comma-separated. |
| `EUREKA_INSTANCE_IP_ADDRESS` | *(detected)* | IP the gateway advertises in Eureka. **Set it in Docker** to the host's IP (the container IP is not reachable from other hosts). |
| `IDENTITY_SERVICE_URI` | `lb://ms-identite-ins` | Route target for the identity service. Override with a direct URL only if Eureka isn't used. |
| `IDENTITY_JWK_SET_URI` | `http://localhost:8001/oauth2/jwks` | JWKS of the identity service (direct URL, not `lb://`). |
| `IDENTITY_ISSUER` | `http://localhost:8001` | Expected `iss`. Must equal the identity service's `IDENTITY_ISSUER`. |
| `JWT_AUDIENCE` | `platform-api` | Required value in `aud`. |
| `CORS_ALLOWED_ORIGINS` | `http://localhost:3000,http://localhost:5173` | Comma-separated exact origins. A frontend that exchanges its login code in the browser (public client, e.g. Pharmacy Sentinel) calls `/oauth2/token` from its origin, so that origin must be listed. |
| `CORS_ALLOW_CREDENTIALS` | `false` | Allow credentials. Startup fails if combined with a `*` origin. |
| `GATEWAY_CONNECT_TIMEOUT_MS` | `5000` | Global upstream connect timeout (ms). Applies to routes without their own. |
| `GATEWAY_RESPONSE_TIMEOUT` | `30s` | Global upstream response timeout. Applies to routes without their own. |
| `GATEWAY_TRUSTED_PROXIES` | `127\.0\.0\.1\|0:0:0:0:0:0:0:1` | Regex of direct callers trusted for `X-Forwarded-*`. Only for those callers does the gateway send `X-Forwarded-Host/Proto/Port/For` upstream, which lets the identity service redirect browsers to the gateway's `/login`. |
| **Identity route timeouts** | | |
| `IDENTITY_RESPONSE_TIMEOUT_MS` | `3000` | Response timeout per attempt on the 3 identity routes (route metadata). |
| `IDENTITY_CONNECT_TIMEOUT_MS` | `1000` | Connect timeout per attempt on the 3 identity routes. |
| **Circuit breaker** (Resilience4j `default` config, used by instance `ms-identite-ins`) | | |
| `CB_SLIDING_WINDOW_TYPE` | `COUNT_BASED` | Sliding window type. |
| `CB_SLIDING_WINDOW_SIZE` | `20` | Calls in the window. |
| `CB_MINIMUM_NUMBER_OF_CALLS` | `10` | Calls needed before a failure rate is computed. |
| `CB_FAILURE_RATE_THRESHOLD` | `50` | % of failed calls that opens the breaker. |
| `CB_SLOW_CALL_DURATION_THRESHOLD` | `2s` | A call slower than this is "slow". |
| `CB_SLOW_CALL_RATE_THRESHOLD` | `80` | % of slow calls that opens the breaker. |
| `CB_WAIT_DURATION_IN_OPEN_STATE` | `10s` | Time spent OPEN before trial calls. |
| `CB_PERMITTED_CALLS_IN_HALF_OPEN_STATE` | `3` | Trial calls in HALF_OPEN. |
| `CB_AUTO_TRANSITION_TO_HALF_OPEN` | `true` | Move to HALF_OPEN automatically after the wait. |
| `CB_TIMEOUT_DURATION` | `10s` | TimeLimiter: the upper bound for one client request including retries (see 11.3). |
| `FALLBACK_RETRY_AFTER` | = `CB_WAIT_DURATION_IN_OPEN_STATE` | `Retry-After` of the 503 fallback (sent in seconds). |
| **Retry** (`identity-oauth2`, `identity-api`) | | |
| `RETRY_RETRIES` | `2` | Retries after the first attempt (GET/HEAD only). |
| `RETRY_FIRST_BACKOFF` | `100ms` | First backoff. |
| `RETRY_MAX_BACKOFF` | `500ms` | Backoff cap. |
| `RETRY_BACKOFF_FACTOR` | `2` | Backoff multiplier. |
| **Rate limiting** | | |
| `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD` | `localhost` / `6379` / *(empty)* | Redis connection. |
| `REDIS_TIMEOUT` / `REDIS_CONNECT_TIMEOUT` | `500ms` / `500ms` | Command and connect timeouts. They bound the delay added per request while Redis is unreachable. |
| `RATE_LIMIT_TRUSTED_PROXIES` | `0` | Trusted proxies for client-IP keys. `0` means ignore `X-Forwarded-For` (see 11.5). |
| `RATE_LIMIT_FAIL_OPEN_WARN_INTERVAL` | `30s` | Minimum interval between "failing open" warnings. |
| `LOG_LEVEL_REDIS_RATE_LIMITER` | `OFF` | Level for the library's own per-request fail-open error log. Set `ERROR` when troubleshooting. |
| `RATE_LIMIT_TOKEN_REPLENISH_RATE` / `_BURST_CAPACITY` / `_REQUESTED_TOKENS` | `1` / `10` / `1` | `identity-token` limits. |
| `RATE_LIMIT_OAUTH2_REPLENISH_RATE` / `_BURST_CAPACITY` / `_REQUESTED_TOKENS` | `10` / `20` / `1` | `identity-oauth2` limits. |
| `RATE_LIMIT_API_REPLENISH_RATE` / `_BURST_CAPACITY` / `_REQUESTED_TOKENS` | `20` / `40` / `1` | `identity-api` limits. |

Allowed CORS headers are `Authorization` and `Content-Type`. Allowed methods are GET, POST, PUT, PATCH, DELETE and OPTIONS. Actuator exposes only `health` and `info`, with health details `when_authorized`.

## 5. Running locally

**Deploying on Proxmox (Docker):** see [DEPLOYMENT.md](DEPLOYMENT.md). The [Dockerfile](Dockerfile) builds the image, [docker-compose.yml](docker-compose.yml) runs the gateway with its Redis, and [.env.example](.env.example) lists the deployment settings.

Prerequisites: JDK 21 and Redis 7 (`docker compose up -d redis` in this folder, or any Redis on `REDIS_HOST:REDIS_PORT`). `service-registry` and `ms-identite-ins` (profile `dev`) should be running; see their READMEs. Start order: **Redis, service-registry → ms-identite-ins → api-gateway**.

```bash
cd api-gateway
docker compose up -d redis                                  # Redis 7 only, with healthcheck (REDIS_HOST_PORT if 6379 is taken)
./mvnw spring-boot:run                                      # Windows: mvnw.cmd spring-boot:run
# or
./mvnw clean package && java -jar target/api-gateway-0.0.1-SNAPSHOT.jar
```

Right after startup the gateway doesn't know any instance yet. For up to about 30 s, until it has fetched the registry, identity requests get the `503` fallback. If many requests arrive in that window the breaker opens, and it closes again through HALF_OPEN once the instance is known.

The gateway still works without Redis, but rate limiting is then **off** (fail-open, see 11.5).

## 6. Endpoints

| URL | Purpose |
|---|---|
| `POST http://localhost:8080/oauth2/token` | Token endpoint (forwarded to the identity service; strict rate limit, never retried) |
| `GET http://localhost:8080/.well-known/openid-configuration` | OIDC discovery (forwarded) |
| `GET http://localhost:8080/oauth2/authorize?...` | Authorization endpoint (forwarded; browsers are sent to `/login`) |
| `GET http://localhost:8080/login`, `/login/otp`, `/logout` | Login pages of the identity service: CIN, then one-time code (`/login/otp`); administrators e-mail + password (forwarded) |
| `GET http://localhost:8080/api/v1/ins/ping` | Smoke-test endpoint (JWT required) |
| `GET http://localhost:8080/actuator/health`, `/actuator/info` | Public probes (status only; details incl. breaker/Redis state for authenticated callers) |
| `/fallback/{service}` | Internal circuit-breaker fallback (a direct call needs a JWT and only gets the same 503) |

## 7. Verifying it works

```bash
# 1. Get a token through the gateway (dev client seeded by ms-identite-ins in the dev profile)
TOKEN=$(curl -s -u platform-dev-client:dev-secret -d grant_type=client_credentials \
  http://localhost:8080/oauth2/token | python -c "import sys,json; print(json.load(sys.stdin)['access_token'])")

# 2. No token -> 401 (no redirect)
curl -i http://localhost:8080/api/v1/ins/ping
# HTTP/1.1 401 Unauthorized
# WWW-Authenticate: Bearer

# 3. With token -> 200
curl -i -H "Authorization: Bearer $TOKEN" http://localhost:8080/api/v1/ins/ping
# HTTP/1.1 200 OK
# {"status":"ok","subject":"platform-dev-client","audience":["platform-api"]}

# 4. Tampered token -> 401
curl -s -o /dev/null -w "%{http_code}\n" -H "Authorization: Bearer ${TOKEN}x" http://localhost:8080/api/v1/ins/ping

# 5. CORS preflight
curl -s -o /dev/null -w "%{http_code}\n" -X OPTIONS -H "Origin: http://localhost:3000" \
  -H "Access-Control-Request-Method: GET" http://localhost:8080/api/v1/ins/ping      # 200
curl -s -o /dev/null -w "%{http_code}\n" -X OPTIONS -H "Origin: http://evil.example" \
  -H "Access-Control-Request-Method: GET" http://localhost:8080/api/v1/ins/ping      # 403
```

Resilience checks are in [11.7](#117-verifying-it-works).

**Automated tests.** `./mvnw clean verify` runs **69 tests**.

| Test class | Needs Redis | Covers |
|---|---|---|
| `ApiGatewayApplicationTests` | no | Context load; `401` without a token; public health; mocked JWT gets through security; actuator not public; every convention prefix gives `401` without a token, and a route exists (`503` rather than `404`). |
| `GatewayRoutingSecurityIntegrationTest` | no | Real Netty server against a stub identity service. Tokens forwarded with `Authorization` and path unchanged; wrong `aud`/`iss`, expired tokens and unknown keys rejected; public token endpoint with Basic credentials passed through; public login pages incl. the CIN + one-time-password steps (`/login/**`); `X-Forwarded-Host`; CORS. |
| `CircuitBreakerRetryIntegrationTest` | no | WireMock as ms-identite-ins. The breaker opens after 5xx and then skips the backend; uniform JSON fallback (`SERVICE_UNAVAILABLE`) with `Retry-After`; the forward works without a token; no internals leaked; `401`/`400` pass through and aren't failures; slow responses are cut by the response timeout, retried, and fall back inside the TimeLimiter; HALF_OPEN → CLOSED recovery; `503,503,200` gives `200` after 3 requests and counts as **one** breaker call; generic `500` not retried; `POST /oauth2/token` and POSTs not retried; direct `/fallback` calls. |
| `UniformErrorFormatIntegrationTest` | no | Real Netty server. Uniform JSON body for `401` (missing and invalid token, `WWW-Authenticate` kept), unrouted `404` and no-instance `503`; `correlation_id` matches the `X-Correlation-ID` header; caller id forwarded downstream and echoed once, forged id replaced; downstream error bodies pass through byte for byte. |
| `G1BusinessRoutesResilienceIntegrationTest` | no | Business routes (`ms-facturation-amo`, `ms-ia-fraude`): a slow GET times out, is retried and falls back (uniform 503) within the TimeLimiter; an open business breaker shows in health details without failing the gateway. |
| `DownstreamHealthIntegrationTest`, `DownstreamHealthCachingAndDiscoveryTest` | no | `/actuator/health/services`: public, `ok` normalised to `UP`, `DEGRADED` (gateway still `UP`) when one service is down, no URLs leaked, parallel probes cut at the timeout, Eureka (`lb://`) resolution with a 5 s cache. |
| `TimeLimiterIntegrationTest` | no | A slow call beyond the TimeLimiter falls back and counts as a failure. |
| `RetryLoadBalancerIntegrationTest` | no | Retries go back through the load balancer: dead, 503 and healthy instances, and every request ends on the healthy one. |
| `RateLimiterFailOpenIntegrationTest` | no (Redis pointed at a closed port) | Requests beyond the burst still pass; one WARN; redis health `DOWN`; probes stay `UP`. |
| `RateLimitingIntegrationTest` | **yes** | `429` after the token burst, with `X-RateLimit-*` headers and the uniform JSON body; limited requests reach neither WireMock nor the breaker; forged `X-Forwarded-For` ignored; independent buckets per JWT `sub`; a retried request uses one token; health details for authorized callers only. |

`RateLimitingIntegrationTest` uses a Testcontainers `redis:7-alpine` when Docker is available, or an existing Redis via `TEST_REDIS_HOST`/`TEST_REDIS_PORT`. With neither, its 6 tests are reported as **skipped**. It deletes only `request_rate_limiter.*` keys.

```bash
./mvnw clean verify                              # Docker available, or Redis tests skipped
TEST_REDIS_HOST=localhost ./mvnw clean verify    # against a local Redis
```

## 8. Security notes

- **Protected:** everything except the public paths listed in section 2. JWTs are validated locally with the identity service's public keys. Signature, `exp` and `nbf` (60 s clock skew), `iss` and `aud` are all checked.
- **Stateless:** no session, no saved request, no CSRF (bearer tokens aren't sent automatically by browsers), and form login, HTTP Basic and logout are disabled.
- **CORS:** exact origins only. A wildcard combined with credentials is rejected at startup.
- **Downstream trust:** services must not trust the gateway blindly. They validate the forwarded JWT themselves.
- **Fallback:** the breaker's internal `forward:` bypasses the security filter chain (it was already applied to the original request). Direct calls to `/fallback/**` need a JWT and get the same content-free 503.
- **Error bodies:** gateway-produced errors never contain exception messages, stack traces, hosts or instance details (section 12). A caller-supplied `X-Correlation-ID` is reused only if it matches `[A-Za-z0-9._-]{1,64}`; anything else is replaced.
- **Rate-limit keys:** `X-Forwarded-For` is ignored unless `RATE_LIMIT_TRUSTED_PROXIES` > 0, so clients can't escape their limit with a forged header.
- **Dev-only:** the default `GATEWAY_TRUSTED_PROXIES` trusts only loopback callers; the `http://localhost:*` URLs; Redis without a password.

## 9. Production TODOs

- **TLS:** HTTPS at the gateway, or at the load balancer in front of it, plus HSTS. Use HTTPS for `IDENTITY_JWK_SET_URI` and `IDENTITY_ISSUER`, and TLS to Redis.
- **Proxy settings:** set `GATEWAY_TRUSTED_PROXIES` to the load balancer or ingress address range only, and `RATE_LIMIT_TRUSTED_PROXIES` to the number of proxies in front of the gateway.
- **Observability:** distributed tracing (Micrometer Tracing + OTLP), and metrics on a private management port.
- **Actuator:** keep only `health`/`info` public, or move management to a separate internal port.
- **Eureka:** use authenticated or TLS registry URLs (see the service-registry README), and list several registry peers in `EUREKA_URL`.
- Use Caffeine for the LoadBalancer cache (startup currently warns about the default cache).
- Add security headers (CSP, `X-Content-Type-Options` and so on) if HTML is served through the gateway.
- Resilience-specific items are in [11.8](#118-production-todos).

## 10. Extension points

**Adding a route for a new service.** Follow the convention (`/api/v1/<short-name>/**`, or `/fhir/v1/<short-name>/**` for FHIR APIs) and add an entry under `spring.cloud.gateway.server.webflux.routes`, plus a row in the table in section 2. Routes are protected by default; add paths to `SecurityConfig.PUBLIC_PATHS` only if they really are public. To give it the same resilience as the identity routes, see [11.8](#118-production-todos).

```yaml
- id: ms-new-service
  uri: lb://ms-new-service
  predicates:
    - Path=/api/v1/new/**
```

Each group should publish its OpenAPI/Swagger documentation at `/docs` in its service.

**Business services behind the gateway** must validate the JWT themselves, with the same three values: issuer `IDENTITY_ISSUER`, JWKS `IDENTITY_JWK_SET_URI`, and audience `platform-api`. For Spring Boot services, see section 10 of the `ms-identite-ins` README.

## 11. Resilience

### 11.1 Overview and filter order

Every identity route runs its filters in this order (list order in `application.yml` = execution order):

```
request ─► RequestRateLimiter ─► CircuitBreaker ─► Retry ─► LoadBalancer ─► ms-identite-ins instance
             │ 429 if over limit     │ fallback 503      │ re-runs LB + call
             │ (never reaches        │ (uniform JSON)    │ for GET/HEAD on
             ▼  breaker/backend)     ▼                   ▼ 502/503/504 / I/O errors
```

- **The rate limiter runs first.** An over-limit request gets `429` immediately. It never reaches the backend and never counts against the breaker (tested).
- **The circuit breaker wraps the retries.** One client request is **one** breaker call, even if it was retried twice (tested: `503,503,200` → 1 buffered call). Retries also don't run the rate limiter again, so a retried request uses **one** token (tested).
- **Each retry goes back through the load balancer.** It can reach a different instance (see 11.4).

### 11.2 Per-route policy

| Route | Circuit breaker | Retry | Rate limit (replenish/s, burst, tokens per request) | Key |
|---|---|---|---|---|
| `identity-token` (`/oauth2/token`) | `ms-identite-ins` | **never** | 1, 10, 1 (strict) | client IP (`ipKeyResolver`) |
| `identity-oauth2` (`/oauth2/**`, `/.well-known/**`, `/login`, `/login/**`, `/logout`) | `ms-identite-ins` | GET/HEAD, 2 retries | 10, 20, 1 | client IP (`ipKeyResolver`) |
| `identity-api` (`/api/v1/ins/**`) | `ms-identite-ins` | GET/HEAD, 2 retries | 20, 40, 1 | JWT `sub` (`userKeyResolver`) |

There is one breaker instance per downstream service, shared by its routes, so all three identity routes feed `ms-identite-ins`. A future service gets its own instance; the `default` config applies to it automatically.

### 11.3 Circuit breaker

**Thresholds** (Resilience4j, all overridable; see section 4):

| Setting | Value |
|---|---|
| `slidingWindowType` | COUNT_BASED |
| `slidingWindowSize` | 20 |
| `minimumNumberOfCalls` | 10 |
| `failureRateThreshold` | 50 % |
| `slowCallDurationThreshold` | 2 s |
| `slowCallRateThreshold` | 80 % |
| `waitDurationInOpenState` | 10 s |
| `permittedNumberOfCallsInHalfOpenState` | 3 |
| `automaticTransitionFromOpenToHalfOpenEnabled` | true |

**What counts as a failure:**
- downstream `500`, `502`, `503` or `504` (filter `statusCodes`)
- connection errors and timeouts
- "no instance available"

Client errors (`4xx`, for example `401` or `400` from the identity service) are normal answers. They pass through unchanged and count as successes (tested).

**Timeout alignment.** The breaker wraps the retries, so its TimeLimiter must outlast all attempts. Otherwise it would cut retries short:

```
TimeLimiter  >  (retries + 1) × response-timeout  +  Σ backoffᵢ
backoffᵢ     =  min(firstBackoff × factor^(i-1), maxBackoff)        (basedOnPreviousValue = false)

defaults:  (2 + 1) × 3000 ms  +  (100 + 200) ms  =  9300 ms   →   CB_TIMEOUT_DURATION = 10s
```

Why these numbers:
- **Response timeout (3 s per attempt).** The global 30 s would have required a TimeLimiter of about 90 s, which is useless at the edge. The identity service's slowest regular operation is token issuance with a bcrypt check, which takes a few hundred milliseconds. So the three identity routes get their own 3 s response timeout and a 1 s connect timeout, through route metadata. The global 30 s still applies to the other routes.
- **TimeLimiter (10 s).** This is the 9.3 s worst case plus a small margin. It is the absolute upper bound on how long a client waits for one identity request.
- **Slow-call threshold (2 s).** This is below the 3 s timeout, so a degrading service is noticed before calls start timing out.

If you change `IDENTITY_RESPONSE_TIMEOUT_MS`, `RETRY_*` or `CB_TIMEOUT_DURATION`, recheck the inequality. The formula is also a comment in `application.yml`.

Observed in the manual run: with the identity service stopped, each request took **≈ 3.37 s**. Connecting to the stopped instance timed out after 1 s on each of the 3 attempts, plus 0.3 s backoff. After 10 such requests the breaker opened, and the next requests got the fallback in **≈ 12 ms**.

**Fallback response** (`forward:/fallback/ms-identite-ins`, any HTTP method):

```http
HTTP/1.1 503 Service Unavailable
Content-Type: application/json
Retry-After: 10
X-Correlation-ID: 3f6c1e0a-...

{"status":503,"error":"Service Unavailable","code":"SERVICE_UNAVAILABLE",
 "message":"Le service « ms-identite-ins » est temporairement indisponible. Réessayez plus tard.",
 "path":"/.well-known/openid-configuration","timestamp":"2026-11-29T10:15:30.123Z",
 "correlation_id":"3f6c1e0a-...","details":[]}
```

- Same uniform format as every other error (section 12); `path` is the path the client originally requested.
- `Retry-After` defaults to the open-state wait.
- The response never contains a fake success, and never includes exception messages, stack traces or instance hosts.

**Seeing breaker state:**
- **Health:** `GET /actuator/health` with a valid token shows `components.circuitBreakers.details.ms-identite-ins` (state, failure rate, buffered and failed calls). Unauthenticated callers only see the overall status. `allow-health-indicator-to-fail: false` means an open downstream breaker doesn't mark the gateway itself `DOWN`.
- **Logs:** state transitions are logged on `com.g1.apigateway.circuitbreaker`. For example:
  - `WARN … Circuit breaker 'ms-identite-ins' changed state: CLOSED -> OPEN`
  - `INFO … OPEN -> HALF_OPEN`
  - `INFO … HALF_OPEN -> CLOSED`
- **Actuator endpoints:** `circuitbreakers` and `circuitbreakerevents` are **not** exposed. If you add them, keep them behind authentication.

### 11.4 Retries

**Retried:**
- `GET` and `HEAD` only
- on `502`, `503` or `504`
- on I/O errors: `java.io.IOException`, which covers connection refused or reset and premature close (Netty's connect error is a `java.net.ConnectException`)
- on the gateway's own `org.springframework.cloud.gateway.support.TimeoutException`, which is the cause of the `504` raised when the response timeout fires

`java.util.concurrent.TimeoutException` was checked in the gateway source and is *not* what the reactive HTTP client throws, so it isn't listed. Up to 2 retries, with 100 ms and 200 ms backoff.

**Never retried:**
- **`POST`, `PUT`, `PATCH`, `DELETE`.** They aren't idempotent. A retried write could apply twice.
- **`/oauth2/token`.** The route has no Retry filter at all. Authorization codes are **single-use**: retrying a code exchange after the first attempt reached the server would fail, or worse, look like a replay. Token issuance creates state, so it isn't idempotent either.
- **A generic `500`** (`series` is empty). It usually means a bug, not a transient fault.

**Retries and Eureka's delay.** A crashed instance stays in the registry until its lease expires (up to 90 s) and in the gateway's cached list (about 30 s more). During that window the load balancer can still pick it. Each retry re-runs the load balancer, which round-robins to the **next** instance. So with two or more instances, a request that first hits a dead one is retried on a live one. `RetryLoadBalancerIntegrationTest` shows this with a dead, a 503 and a healthy instance: every request ends on the healthy one. With a **single** instance, retries just hit the same dead address; the breaker then opens and answers quickly.

### 11.5 Rate limiting

**Token bucket** (`RedisRateLimiter`, atomic Lua script in Redis):
- Each key has a bucket of up to `burstCapacity` tokens, refilled at `replenishRate` tokens per second.
- Each request takes `requestedTokens`. When the bucket is empty, the request gets **`429 Too Many Requests`**.
- Responses carry `X-RateLimit-Remaining`, `X-RateLimit-Burst-Capacity`, `X-RateLimit-Replenish-Rate` and `X-RateLimit-Requested-Tokens`.
- Bucket keys include the route id, so routes never share a bucket.

**Key resolvers** (`#{@beanName}` on each route; never empty, and `deny-empty-key` stays `true` as a safety net):
- **`ipKeyResolver`:** `ip:<client IP>`. By default this is the TCP peer's address. `X-Forwarded-For` is used **only** when `RATE_LIMIT_TRUSTED_PROXIES=n` (n > 0), with `XForwardedRemoteAddressResolver.maxTrustedIndex(n)`. That takes the address added by the outermost of your `n` proxies. With the default `0`, a forged header changes nothing (tested). Behind a load balancer that leaves the default, every client shares the load balancer's IP, so set `n` correctly in production.
- **`userKeyResolver`:** `user:<JWT sub>`. It falls back to the client IP if there's no authenticated principal. On `identity-api` there always is one, because security runs first.

**Redis.** Configure it with `REDIS_HOST`, `REDIS_PORT` and `REDIS_PASSWORD`. For local use, `docker compose up -d redis` starts Redis 7 with a healthcheck.

**Fail-open (important).** If Redis is unreachable, `RedisRateLimiter` **allows every request**, and rate limiting is effectively off. That library default was kept on purpose: availability over strictness. It is made visible:
- **WARN log:** `com.g1.apigateway.ratelimit … Rate limiter FAILING OPEN (route '…'): Redis is unreachable …`, at most every 30 s. The library's own per-request ERROR with stack trace is turned off; re-enable it with `LOG_LEVEL_REDIS_RATE_LIMITER=ERROR`.
- **Response header:** `X-RateLimit-Remaining: -1` on every response.
- **Health:** `components.redis` is `DOWN`, so `/actuator/health` overall is `DOWN` (HTTP 503). The Kubernetes probes `/actuator/health/liveness` and `/readiness` stay `UP`, so the gateway isn't restarted or removed from rotation because of Redis. Don't point load-balancer health checks at plain `/actuator/health` unless you want that coupling.
- **Latency:** each request waits at most `REDIS_TIMEOUT` (500 ms) for Redis, and usually much less, since a refused connection fails immediately.

### 11.6 Configuration

All new variables are in section 4. The groups are:
- `IDENTITY_*_TIMEOUT_MS`
- `CB_*` and `FALLBACK_RETRY_AFTER`
- `RETRY_*`
- `REDIS_*`
- `RATE_LIMIT_*` and `LOG_LEVEL_REDIS_RATE_LIMITER`

### 11.7 Verifying it works

You need Redis (`docker compose up -d redis`), MySQL, service-registry, ms-identite-ins (`dev`) and the gateway running.

```bash
# Rate limit: fire 20 token requests in parallel -> ~10-12 x 200, the rest 429
for i in $(seq 1 20); do
  curl -s -o /dev/null -w "%{http_code}\n" -u platform-dev-client:dev-secret \
    -d grant_type=client_credentials http://localhost:8080/oauth2/token &
done; wait
curl -s -D - -o /dev/null -u platform-dev-client:dev-secret -d grant_type=client_credentials \
  http://localhost:8080/oauth2/token | grep -i x-ratelimit
# (A sequential loop may not reach 429: each real token request takes a few hundred ms,
#  long enough for the 1/s refill to keep up.)

# Circuit breaker: stop ms-identite-ins, then
for i in $(seq 1 14); do
  curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" http://localhost:8080/.well-known/openid-configuration
done
# -> 10 x "503 ~3.4s" (attempts + retries), then "503 ~0.01s" (OPEN, fast fallback)
curl -s -i http://localhost:8080/.well-known/openid-configuration      # uniform JSON 503, Retry-After: 10
# Restart ms-identite-ins; after >= 10 s the breaker goes HALF_OPEN, trial calls succeed -> CLOSED:
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:8080/.well-known/openid-configuration   # 200
# Gateway log: "changed state: CLOSED -> OPEN", "OPEN -> HALF_OPEN", "HALF_OPEN -> CLOSED"

# Breaker state in health (needs a token)
TOKEN=$(curl -s -u platform-dev-client:dev-secret -d grant_type=client_credentials \
  http://localhost:8080/oauth2/token | python -c "import sys,json; print(json.load(sys.stdin)['access_token'])")
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:8080/actuator/health

# Fail-open: stop Redis (docker compose stop redis), then
for i in $(seq 1 14); do
  curl -s -o /dev/null -D - -u platform-dev-client:dev-secret -d grant_type=client_credentials \
    http://localhost:8080/oauth2/token | grep -iE "^HTTP|x-ratelimit-remaining"
done
# -> all 200 with X-RateLimit-Remaining: -1; one WARN "Rate limiter FAILING OPEN" in the log;
#    authorized /actuator/health shows redis DOWN; /actuator/health/liveness and /readiness stay 200
```

### 11.8 Production TODOs

- **Redis high availability:** Sentinel or Cluster (`spring.data.redis.sentinel.*` / `cluster.*`), TLS and a password. Decide explicitly whether fail-open is acceptable for `/oauth2/token`, the most abuse-prone endpoint.
- **Tune from real traffic:** set breaker thresholds, timeouts and limits from observed latency and error percentiles. The current values are reasoned defaults, not measurements.
- **Per-client limits on the token endpoint:** key by OAuth2 `client_id` (from Basic auth or the form) as well as IP, so one client behind a shared NAT can't starve others, and a distributed attacker can't spread one client's attempts across IPs.
- **Metrics and alerting:** export Resilience4j and gateway metrics (`resilience4j_circuitbreaker_state`, failure and slow-call rates, `429` counts, rate-limiter fail-open), for example with `micrometer-registry-prometheus` on a private port. Alert on OPEN breakers and on Redis down.
- **Bulkheads:** limit concurrent calls per downstream (Resilience4j bulkhead) so one slow service can't use up the gateway's connections.
- **Future business services:** give each route its own `CircuitBreaker` (instance named after the service, with `fallbackUri: forward:/fallback/<service>`). Add `Retry` only for idempotent methods, a per-route response timeout that satisfies the alignment formula, and a `RequestRateLimiter` with `userKeyResolver`.
- **Error documentation:** publish the gateway error codes (section 12) in the platform API documentation.

## 12. Error format

Errors **produced by the gateway itself** use the same JSON body as ms-identite-ins (its README, section 12), so a client parses one format whatever answered:

```json
{
  "status": 401,
  "error": "Unauthorized",
  "code": "UNAUTHENTICATED",
  "message": "Authentification requise (jeton Bearer valide).",
  "path": "/api/v1/ins/ping",
  "timestamp": "2026-11-29T10:15:30.123Z",
  "correlation_id": "3f6c1e0a-9b1d-4c55-8a51-2f0d8c7e4b21",
  "details": []
}
```

`Content-Type: application/json`. `details` is always an array (empty at the gateway, which never validates bodies). Messages are in French, like the services'.

| Situation | Status | `code` |
|---|---|---|
| No token, malformed/expired/forged token, wrong `iss`/`aud` | 401 (+ `WWW-Authenticate: Bearer …`) | `UNAUTHENTICATED` |
| Authenticated but not allowed | 403 | `FORBIDDEN` |
| Authenticated request to an unrouted path | 404 | `RESOURCE_NOT_FOUND` |
| Method not allowed / unsupported media type / payload too large | 405 / 415 / 413 | `METHOD_NOT_ALLOWED` / `UNSUPPORTED_MEDIA_TYPE` / `PAYLOAD_TOO_LARGE` |
| Rate limit exceeded (+ `X-RateLimit-*` headers) | 429 | `TOO_MANY_REQUESTS` |
| Circuit-breaker fallback (+ `Retry-After`), or no instance registered for the route | 503 | `SERVICE_UNAVAILABLE` |
| Bad gateway / gateway timeout | 502 / 504 | `BAD_GATEWAY` / `GATEWAY_TIMEOUT` |
| Anything unexpected | 500 | `INTERNAL_ERROR` |

**Responses from downstream services are never touched.** A `409` from ms-identite-ins reaches the client byte for byte, already in this format.

**Correlation id.** Every response carries `X-Correlation-ID`, and the body's `correlation_id` is the same value. A caller-supplied id is kept if it matches `[A-Za-z0-9._-]{1,64}` (otherwise a UUID is generated) and is forwarded downstream, so one id follows a request through the gateway and the service logs.

**How it works** (package `web`):
- `CorrelationIdWebFilter` (first filter): resolves the id, stores it on the exchange, adds it to the response and to the forwarded request, and writes one access line when the request completes: `GET /api/v1/ins/ping -> 200 (12 ms) correlation_id=…` (logger `com.g1.apigateway.access`, path without query string, `/actuator/**` excluded, `LOG_LEVEL_ACCESS=OFF` disables it). ms-identite-ins logs the same id on its lines (`[cid=…]`), so `docker logs … | grep <id>` finds the request on both sides.
- `UniformErrorBodyWebFilter` (second filter): Spring Security's 401/403 handlers and the `RequestRateLimiter` complete with an empty body. This filter writes the JSON body in that case only (error status, nothing written, not committed, not `HEAD`), keeping the headers already set.
- `GatewayErrorAttributes`: replaces Boot's default attributes, so exceptions handled by the WebFlux error handler (unrouted `404`, no-instance `503`, `500`) render the same keys.
- `FallbackController`: builds the 503 directly.
- `GatewayErrors`: status → `code` and message mapping; add new gateway codes there.
