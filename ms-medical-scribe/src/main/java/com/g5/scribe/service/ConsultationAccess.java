package com.g5.scribe.service;
import com.g5.scribe.dto.ConsultationContext;
import com.g5.scribe.security.DoctorIdentity;
import com.g5.scribe.exception.ScribeException;
import org.springframework.stereotype.Component;
import org.springframework.core.env.*;
import org.springframework.http.HttpStatus;
import java.util.List;
@Component
public class ConsultationAccess {
 private final Environment env;private final DoctorIdentity identity;
 public ConsultationAccess(Environment env,DoctorIdentity identity){this.env=env;this.identity=identity;}
 public String scopedPatient(){return null;}
 public List<ConsultationContext> authorized(){
  String doctor=identity.requireDoctor();
  if(!env.acceptsProfiles(Profiles.of("local","test")))throw new ScribeException(HttpStatus.SERVICE_UNAVAILABLE,"Contrats G1/G4 requis pour verifier la consultation et l'etablissement");
  return List.of(new ConsultationContext("INS-FICTIF-001","CONSULT-FICTIVE-001","Amine El Mansouri (fictif)","2026-12-05T09:00:00+01:00",doctor,"CHU de demonstration G5 - Rabat (fictif)","Toux - scenario fictif","Non disponibles : connecteur G4 non configure",true,"Consultation externe (démonstration)"),
   new ConsultationContext("INS-FICTIF-002","CONSULT-FICTIVE-002","Salma Bennani (fictive)","2026-12-05T10:00:00+01:00",doctor,"CHU de demonstration G5 - Rabat (fictif)","Suivi - scenario fictif","Non disponibles : connecteur G4 non configure",true,"Consultation externe (démonstration)"));
 }
 public ConsultationContext require(String patient,String encounter){return authorized().stream().filter(c->c.patientIns().equals(patient)&&c.encounterId().equals(encounter)).findFirst().orElseThrow(()->new ScribeException(HttpStatus.FORBIDDEN,"Consultation ou etablissement non autorise"));}
 public ConsultationContext context(String patient,String encounter){return authorized().stream().filter(c->c.patientIns().equals(patient)&&c.encounterId().equals(encounter)).findFirst().orElse(null);}
}
