package com.g1.apigateway.web;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.server.reactive.ServerHttpRequest;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ServerWebExchange;
import org.springframework.web.server.WebFilter;
import org.springframework.web.server.WebFilterChain;
import reactor.core.publisher.Mono;

import java.util.UUID;
import java.util.regex.Pattern;

/**
 * Gives every request a correlation id at the edge: the caller's {@code X-Correlation-ID} if it is
 * a plain token (letters, digits, {@code . _ -}, max 64 chars, same rule as ms-identite-ins),
 * otherwise a new UUID. The id is forwarded to the downstream service (so one id follows the
 * request end to end), returned in the response header, repeated as {@code correlation_id} in
 * error bodies, and written in the access log line of the request (logger
 * {@code com.g1.apigateway.access}, probes under {@code /actuator/} excluded).
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class CorrelationIdWebFilter implements WebFilter {

    public static final String HEADER_NAME = "X-Correlation-ID";
    public static final String ATTRIBUTE_NAME = CorrelationIdWebFilter.class.getName() + ".correlationId";

    private static final Pattern ACCEPTED = Pattern.compile("[A-Za-z0-9._-]{1,64}");
    /** Access log, separate logger so it can be silenced with logging.level.com.g1.apigateway.access. */
    private static final Logger ACCESS_LOG = LoggerFactory.getLogger("com.g1.apigateway.access");

    @Override
    public Mono<Void> filter(ServerWebExchange exchange, WebFilterChain chain) {
        String candidate = exchange.getRequest().getHeaders().getFirst(HEADER_NAME);
        String correlationId = candidate != null && ACCEPTED.matcher(candidate).matches()
                ? candidate
                : UUID.randomUUID().toString();
        exchange.getAttributes().put(ATTRIBUTE_NAME, correlationId);
        exchange.getResponse().beforeCommit(() -> {
            exchange.getResponse().getHeaders().set(HEADER_NAME, correlationId);
            return Mono.empty();
        });
        ServerHttpRequest request = exchange.getRequest().mutate()
                .headers(headers -> headers.set(HEADER_NAME, correlationId))
                .build();
        if (!ACCESS_LOG.isInfoEnabled() || isProbe(exchange)) {
            return chain.filter(exchange.mutate().request(request).build());
        }
        long start = System.nanoTime();
        return chain.filter(exchange.mutate().request(request).build())
                .doFinally(signal -> logAccess(exchange, correlationId, start));
    }

    /**
     * One line per request: method, path (never the query string, which can carry codes or state),
     * final status, duration and the correlation id, so a client-supplied id can be found in the log.
     */
    private static void logAccess(ServerWebExchange exchange, String correlationId, long start) {
        HttpStatusCode status = exchange.getResponse().getStatusCode();
        ACCESS_LOG.info("{} {} -> {} ({} ms) correlation_id={}",
                exchange.getRequest().getMethod(),
                exchange.getRequest().getPath().value(),
                status == null ? "-" : status.value(),
                (System.nanoTime() - start) / 1_000_000,
                correlationId);
    }

    /** Health probes (Docker / load balancer) would flood the access log. */
    private static boolean isProbe(ServerWebExchange exchange) {
        return exchange.getRequest().getPath().value().startsWith("/actuator/");
    }

    public static String correlationId(ServerWebExchange exchange) {
        return exchange.getAttribute(ATTRIBUTE_NAME);
    }
}
