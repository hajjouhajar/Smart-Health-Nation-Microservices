package com.g5.scribe.integration.exchange;

import com.g5.scribe.dto.ConsultationContext;
import com.g5.scribe.security.DoctorIdentity;
import com.g5.scribe.service.ConsultationAccess;
import java.util.List;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Primary;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

@Component
@Primary
@ConditionalOnProperty(name = "scribe.exchange.enabled", havingValue = "true")
public class ExchangeConsultationAccess extends ConsultationAccess {
    private final HealthDataExchangeClient exchange;
    public ExchangeConsultationAccess(Environment env, DoctorIdentity identity, HealthDataExchangeClient exchange) {
        super(env, identity);
        this.exchange = exchange;
    }
    @Override public List<ConsultationContext> authorized() { return exchange.consultations(); }
    @Override public String scopedPatient() { return exchange.patient(); }
}
