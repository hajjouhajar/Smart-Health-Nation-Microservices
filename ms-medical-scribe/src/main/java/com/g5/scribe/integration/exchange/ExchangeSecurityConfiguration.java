package com.g5.scribe.integration.exchange;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.g5.scribe.exception.ScribeException;
import jakarta.servlet.*;
import jakarta.servlet.http.*;
import java.io.IOException;
import java.util.List;
import java.util.Map;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.*;
import org.springframework.core.annotation.Order;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.www.BasicAuthenticationFilter;
import org.springframework.web.filter.OncePerRequestFilter;

@Configuration
@ConditionalOnProperty(name = "scribe.exchange.enabled", havingValue = "true")
public class ExchangeSecurityConfiguration {
    @Bean @Order(0)
    SecurityFilterChain exchangeSecurity(HttpSecurity http, HealthDataExchangeClient exchange, ObjectMapper mapper) throws Exception {
        http.securityMatcher("/api/v1/scribe/**")
                .csrf(csrf -> csrf.disable())
                .sessionManagement(session -> session.sessionCreationPolicy(org.springframework.security.config.http.SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(auth -> auth.anyRequest().hasRole("DOCTOR"));
        http.addFilterBefore(new OncePerRequestFilter() {
            @Override protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
                    throws IOException, ServletException {
                String doctor;
                try { doctor = exchange.doctor(); }
                catch (ScribeException e) {
                    response.setStatus(e.status.value());
                    response.setContentType("application/problem+json");
                    mapper.writeValue(response.getOutputStream(), Map.of("status", e.status.value(), "detail", e.getMessage()));
                    return;
                }
                var context = SecurityContextHolder.createEmptyContext();
                context.setAuthentication(new UsernamePasswordAuthenticationToken(doctor, null,
                        List.of(new SimpleGrantedAuthority("ROLE_DOCTOR"))));
                SecurityContextHolder.setContext(context);
                try { chain.doFilter(request, response); }
                finally { SecurityContextHolder.clearContext(); }
            }
        }, BasicAuthenticationFilter.class);
        return http.build();
    }
}
