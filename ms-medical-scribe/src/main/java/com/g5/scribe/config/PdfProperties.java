package com.g5.scribe.config;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;
import java.util.*;
/** Institutional data configured by the backend administrator, never supplied by the export request. */
@Component @ConfigurationProperties("scribe.pdf")
public class PdfProperties {
 public static final String DEFAULT_LOGO="classpath:/branding/smart-health-nation-logo.png";
 private String logoPath=DEFAULT_LOGO,establishment="",medicalService="";
 private Map<String,String> professionalNames=new HashMap<>();
 public String getLogoPath(){return logoPath;} public void setLogoPath(String value){logoPath=value;}
 public String getEstablishment(){return establishment;} public void setEstablishment(String value){establishment=value;}
 public String getMedicalService(){return medicalService;} public void setMedicalService(String value){medicalService=value;}
 public Map<String,String> getProfessionalNames(){return professionalNames;} public void setProfessionalNames(Map<String,String> value){professionalNames=value==null?new HashMap<>():new HashMap<>(value);}
 public String professionalName(String identity){return identity==null?null:professionalNames.get(identity);}
}
