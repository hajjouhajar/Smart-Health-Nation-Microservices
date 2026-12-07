package com.g5.scribe.integration.exchange;

import com.g5.scribe.dto.ConsultationContext;
import com.g5.scribe.service.ConsultationAccess;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.web.bind.annotation.*;

@RestController
@ConditionalOnProperty(name = "scribe.exchange.enabled", havingValue = "true")
public class ExchangeContextController {
    private final ConsultationAccess access;
    public ExchangeContextController(ConsultationAccess access) { this.access = access; }
    @GetMapping("/api/v1/scribe/exchange/context")
    public ConsultationContext context(@RequestParam String patientIns, @RequestParam String encounterId) {
        return access.require(patientIns, encounterId);
    }
}
