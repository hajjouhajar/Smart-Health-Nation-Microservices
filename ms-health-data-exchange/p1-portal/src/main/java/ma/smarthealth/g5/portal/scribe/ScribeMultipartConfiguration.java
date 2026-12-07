package ma.smarthealth.g5.portal.scribe;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.multipart.MultipartResolver;
import org.springframework.web.multipart.support.StandardServletMultipartResolver;

@Configuration
public class ScribeMultipartConfiguration {
    @Bean
    MultipartResolver multipartResolver() {
        return new StandardServletMultipartResolver() {
            @Override public boolean isMultipart(HttpServletRequest request) {
                // Relay the original multipart bytes/boundary; only Scribe parses clinical uploads.
                return !request.getRequestURI().startsWith("/api/v1/scribe/") && super.isMultipart(request);
            }
        };
    }
}
