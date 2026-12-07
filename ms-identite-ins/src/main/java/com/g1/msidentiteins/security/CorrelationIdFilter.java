package com.g1.msidentiteins.security;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * Gives every request a correlation id: the caller's {@code X-Correlation-ID} if it is a plain
 * token (letters, digits, {@code . _ -}, max 64 chars), otherwise a new UUID. Exposed in the
 * response header, the logging MDC and a request attribute (still readable during an error
 * dispatch); error responses repeat it as {@code correlation_id}. Every log line written while the
 * request runs shows it ({@code logging.pattern.correlation}), including one access line per request
 * (logger {@code com.g1.msidentiteins.access}, probes under {@code /actuator/} excluded).
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class CorrelationIdFilter extends OncePerRequestFilter {

    public static final String HEADER_NAME = "X-Correlation-ID";
    public static final String MDC_KEY = "correlationId";
    public static final String ATTRIBUTE_NAME = CorrelationIdFilter.class.getName() + ".correlationId";

    private static final Pattern ACCEPTED = Pattern.compile("[A-Za-z0-9._-]{1,64}");
    /** One line per request (probes excluded); the id comes from the MDC via logging.pattern.correlation. */
    private static final Logger ACCESS_LOG = LoggerFactory.getLogger("com.g1.msidentiteins.access");

    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain) throws ServletException, IOException {
        String correlationId = request.getHeader(HEADER_NAME);
        if (correlationId == null || !ACCEPTED.matcher(correlationId).matches()) {
            correlationId = UUID.randomUUID().toString();
        }
        MDC.put(MDC_KEY, correlationId);
        request.setAttribute(ATTRIBUTE_NAME, correlationId);
        response.setHeader(HEADER_NAME, correlationId);
        long start = System.nanoTime();
        try {
            filterChain.doFilter(request, response);
        } finally {
            if (ACCESS_LOG.isInfoEnabled() && !request.getRequestURI().startsWith("/actuator/")) {
                // Path only: the query string can carry authorization codes or state values.
                ACCESS_LOG.info("{} {} -> {} ({} ms)", request.getMethod(), request.getRequestURI(),
                        response.getStatus(), (System.nanoTime() - start) / 1_000_000);
            }
            MDC.remove(MDC_KEY);
        }
    }
}
