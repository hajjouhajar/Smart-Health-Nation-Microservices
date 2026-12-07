package com.g5.scribe.service;
import com.g5.scribe.domain.*;
import com.g5.scribe.dto.*;
import com.g5.scribe.repository.*;
import com.g5.scribe.security.DoctorIdentity;
import com.g5.scribe.client.G4DpiFhirClient;
import com.g5.scribe.config.AiProperties;
import com.g5.scribe.exception.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.http.HttpStatus;
import org.springframework.data.domain.*;
import java.time.*;
import java.util.*;
import static com.g5.scribe.domain.ScribeJobStatus.*;
@Service @Transactional
public class MedicalScribeService {
 private final ScribeJobRepository jobs;private final ScribeDraftRepository drafts;private final DoctorIdentity identity;
 private final TranscriptionService transcription;private final ClinicalReportService reports;private final G4DpiFhirClient g4;
 @org.springframework.beans.factory.annotation.Value("${scribe.draft-ttl-hours:24}") private long ttl;
 private final ExternalAiDataPolicy dataPolicy;
 private final AiProperties ai;private final ConsultationAccess consultations;private final ObjectMapper mapper;
 public MedicalScribeService(ScribeJobRepository jobs,ScribeDraftRepository drafts,DoctorIdentity identity,TranscriptionService transcription,ClinicalReportService reports,G4DpiFhirClient g4,AiProperties ai,ConsultationAccess consultations,ObjectMapper mapper,ExternalAiDataPolicy dataPolicy){
  this.jobs=jobs;this.drafts=drafts;this.identity=identity;this.transcription=transcription;this.reports=reports;this.g4=g4;this.ai=ai;this.consultations=consultations;this.mapper=mapper;this.dataPolicy=dataPolicy;
 }
 public record PageResponse(List<JobResponse> content,int page,int size,long totalElements,int totalPages,Map<String,Long> counts){}
 public PageResponse list(int page,int size,ScribeJobStatus status,String q){
  String doctor=identity.requireDoctor();if(page<0||size<1||size>50||q.length()>100)throw new ScribeException(HttpStatus.BAD_REQUEST,"Pagination ou recherche invalide");
  String patient=consultations.scopedPatient();
  if(patient!=null){
   var encounters=consultations.authorized().stream().map(ConsultationContext::encounterId).toList();
   var counts=new LinkedHashMap<String,Long>();
   for(var s:ScribeJobStatus.values())counts.put(s.name(),0L);
   if(encounters.isEmpty())return new PageResponse(List.of(),page,size,0,0,counts);
   var scoped=jobs.searchScoped(doctor,patient,encounters,status,q.replace("%","").replace("_",""),PageRequest.of(page,size,Sort.by(Sort.Direction.DESC,"createdAt")));
   for(var s:ScribeJobStatus.values())counts.put(s.name(),jobs.countByDoctorInpeAndPatientInsAndEncounterIdInAndStatus(doctor,patient,encounters,s));
   return new PageResponse(scoped.stream().map(this::response).toList(),page,size,scoped.getTotalElements(),scoped.getTotalPages(),counts);
  }
  var result=jobs.search(doctor,status,q.replace("%","").replace("_",""),PageRequest.of(page,size,Sort.by(Sort.Direction.DESC,"createdAt")));
  var counts=new LinkedHashMap<String,Long>();for(var s:ScribeJobStatus.values())counts.put(s.name(),jobs.countByDoctorInpeAndStatus(doctor,s));
  return new PageResponse(result.stream().map(this::response).toList(),page,size,result.getTotalElements(),result.getTotalPages(),counts);
 }
 public JobResponse create(StartScribeJobRequest req){
  consultations.require(req.patientIns(),req.encounterId());var j=new ScribeJob();j.patientIns=req.patientIns();j.encounterId=req.encounterId();j.doctorInpe=identity.requireDoctor();j.aiMode=ai.getMode();j.sourceWorkflow=req.sourceWorkflow()==null?"SCRIBE":req.sourceWorkflow();
  j=jobs.save(j);event(j,"CREATED");return response(j);
 }
 public JobResponse get(String id){return response(owned(id));}
 public JobResponse confirmFictitiousData(String id,boolean confirmed,Long expectedVersion){
  var j=owned(id);expected(j,expectedVersion);ensureNotExpired(j);if(!confirmed||!consultations.require(j.patientIns,j.encounterId).fictitious())throw new ScribeException(HttpStatus.FORBIDDEN,"Seules les données entièrement fictives sont autorisées pour ce test.");
  if(j.fictitiousDataConfirmedAt==null){j.fictitiousDataConfirmedAt=Instant.now();event(j,"FICTITIOUS_DATA_CONFIRMED");}return response(j);
 }
 public JobResponse presentation(String id,ReportTemplate template,Long expectedVersion){
  var j=owned(id);expected(j,expectedVersion);allow(j,CREATED,TRANSCRIPTION_FAILED,TRANSCRIBED,GENERATION_FAILED,DRAFT_READY);ensureNotExpired(j);if(j.reportTemplate!=template){j.reportTemplate=template;event(j,"PRESENTATION_CHANGED");}return response(j);
 }
 public JobResponse authorizeRecording(String id,boolean confirmed){
  var j=owned(id);allow(j,CREATED,TRANSCRIPTION_FAILED,TRANSCRIBED,GENERATION_FAILED,DRAFT_READY);ensureNotExpired(j);if(!confirmed)throw new ScribeException(HttpStatus.BAD_REQUEST,"Autorisation d'enregistrement obligatoire");
  j.recordingAuthorizedAt=Instant.now();event(j,"RECORDING_AUTHORIZED");return response(j);
 }
 public JobResponse audio(String id,MultipartFile audio,Double duration,boolean replaceExisting){
  var j=owned(id);allow(j,CREATED,TRANSCRIPTION_FAILED,TRANSCRIBED,GENERATION_FAILED,DRAFT_READY);ensureNotExpired(j);
  if(j.recordingAuthorizedAt==null)throw new ScribeException(HttpStatus.CONFLICT,"Confirmez l'information du patient et les autorisations avant l'enregistrement");
  if(!j.aiMode.equals(ai.getMode()))throw new ScribeException(HttpStatus.CONFLICT,"Mode IA modifie : creez une nouvelle dictee");
    if((j.transcription!=null||drafts.findByJobId(id).isPresent())&&!replaceExisting)throw new ScribeException(HttpStatus.CONFLICT,"Confirmez explicitement le remplacement de la transcription et du brouillon");
  dataPolicy.requireAllowed(j);transcription.check(audio,duration);var previousStatus=j.status;j.status=TRANSCRIBING;clearError(j);
    try{String replacement=transcription.transcribe(audio);drafts.findByJobId(id).ifPresent(drafts::delete);drafts.flush();j.transcription=replacement;j.status=TRANSCRIBED;event(j,"TRANSCRIBED");}
  catch(AiException e){j.status=j.transcription==null?TRANSCRIPTION_FAILED:previousStatus;failure(j,e);event(j,"TRANSCRIPTION_FAILED");}
  return response(j);
 }
 public JobResponse correctTranscription(String id,String text){
  var j=owned(id);allow(j,TRANSCRIBED,GENERATION_FAILED,DRAFT_READY);ensureNotExpired(j);
  if(j.status==DRAFT_READY){activeDraft(j);drafts.findByJobId(id).ifPresent(drafts::delete);drafts.flush();}
  j.transcription=text;j.status=TRANSCRIBED;clearError(j);event(j,"TRANSCRIPTION_EDITED");return response(j);
 }
 public JobResponse structure(String id){
  var j=owned(id);allow(j,TRANSCRIBED,GENERATION_FAILED);ensureNotExpired(j);
  if(!j.aiMode.equals(ai.getMode()))throw new ScribeException(HttpStatus.CONFLICT,"Mode IA modifie : creez une nouvelle dictee");
  dataPolicy.requireAllowed(j);j.status=GENERATING;clearError(j);
  try{var savedDraft=reports.save(id,reports.generate(j.transcription));savedDraft.expiresAt=j.createdAt.plus(Duration.ofHours(ttl));j.status=DRAFT_READY;event(j,"DRAFT_GENERATED");}
  catch(AiException e){j.status=GENERATION_FAILED;failure(j,e);event(j,"GENERATION_FAILED");}
  return response(j);
 }
 public JobResponse draft(String id,ClinicalReport report,Long expectedVersion){return draft(id,report,expectedVersion,false);}
 public JobResponse draft(String id,ClinicalReport report,Long expectedVersion,boolean reformulated){var j=owned(id);allow(j,DRAFT_READY);activeDraft(j);if(expectedVersion!=null&&j.version!=expectedVersion)throw new ScribeException(HttpStatus.CONFLICT,"Le brouillon a changé. Rechargez avant de sauvegarder.");reports.save(id,report);clearError(j);event(j,reformulated?"REFORMULATION_ACCEPTED":"DRAFT_EDITED");return response(j);}
 public record ReformulationProposal(ClinicalReport current,ClinicalReport proposed,long baseVersion){}
 public ReformulationProposal reformulate(String id,ReformulationRequest req){var j=owned(id);allow(j,DRAFT_READY);activeDraft(j);dataPolicy.requireAllowed(j);if(!j.aiMode.equals(ai.getMode()))throw new ScribeException(HttpStatus.CONFLICT,"Le mode IA de cette session diffère du mode actif");return new ReformulationProposal(req.currentDraft(),reports.reformulate(j.transcription,req.currentDraft(),req.section(),req.options()),j.version);}
 public ClinicalReport getDraft(String id){return reports.decode(activeDraft(owned(id)));}
 public JobResponse validate(String id,boolean confirmed){
  var j=owned(id);allow(j,DRAFT_READY);activeDraft(j);if(!confirmed)throw new ScribeException(HttpStatus.BAD_REQUEST,"Confirmation medicale obligatoire");
  j.validatedBy=identity.requireDoctor();j.validatedAt=Instant.now();j.status=VALIDATED;event(j,"VALIDATED");return response(j);
 }
 public JobResponse publish(String id){
  var j=owned(id);allow(j,VALIDATED,PUBLICATION_FAILED);var d=activeDraft(j);
  if(j.sourceWorkflow.equals("HOSPITAL_DISCHARGE"))throw new ScribeException(HttpStatus.CONFLICT,"Publication reservee au workflow Hospital Discharge");
  if(j.validatedAt==null||j.validatedBy==null)throw new ScribeException(HttpStatus.CONFLICT,"Validation medicale requise");
  j.status=PUBLICATION_PENDING;clearError(j);
  // The job UUID is the stable idempotency key. Real G4 must acknowledge it durably before PUBLISHED exists.
  try{g4.simulatePublication(id,reports.decode(d));j.status=PUBLICATION_SIMULATED;event(j,"PUBLICATION_SIMULATED");}
  catch(RuntimeException e){j.status=PUBLICATION_FAILED;j.lastError="Synchronisation G4 simulee en echec. Le document valide est conserve.";j.errorCode="G4_SIMULATED_FAILURE";j.errorHttpStatus=503;event(j,"PUBLICATION_FAILED");}
  return response(j);
 }
 public JobResponse revision(String id){
  var original=owned(id);allow(original,VALIDATED,PUBLICATION_FAILED,PUBLICATION_SIMULATED);var d=activeDraft(original);
  var req=new StartScribeJobRequest(original.patientIns,original.encounterId,original.sourceWorkflow);var result=create(req);var j=owned(result.id());
  j.revisionOf=original.id;j.reportTemplate=original.reportTemplate;j.fictitiousDataConfirmedAt=original.fictitiousDataConfirmedAt;j.transcription=original.transcription;j.aiMode=original.aiMode;reports.save(j.id,reports.decode(d));j.status=DRAFT_READY;event(j,"REVISION_CREATED");return response(j);
 }
 public Map<String,Object> handoff(String id){
  var j=owned(id);allow(j,VALIDATED,PUBLICATION_FAILED);if(!j.sourceWorkflow.equals("HOSPITAL_DISCHARGE"))throw new ScribeException(HttpStatus.CONFLICT,"Cette session ne depend pas de Hospital Discharge");
  return Map.of("jobId",j.id,"idempotencyKey",j.id,"encounterId",j.encounterId,"validatedBy",j.validatedBy,"validatedAt",j.validatedAt,"draft",reports.decode(activeDraft(j)),"published",false);
 }
 private ScribeJob owned(String id){
  String doctor=identity.requireDoctor();var j=jobs.findLocked(id).orElseThrow(()->new ScribeException(HttpStatus.NOT_FOUND,"Session introuvable"));
  if(!doctor.equals(j.doctorInpe))throw new ScribeException(HttpStatus.FORBIDDEN,"Session attribuee a un autre medecin");
  consultations.require(j.patientIns,j.encounterId);return j;
 }
 private void allow(ScribeJob j,ScribeJobStatus... states){for(var s:states)if(j.status==s)return;throw new ScribeException(HttpStatus.CONFLICT,"Transition interdite depuis "+j.status);}
 private void ensureNotExpired(ScribeJob j){if(!j.createdAt.plus(Duration.ofHours(ttl)).isAfter(Instant.now()))throw new ScribeException(HttpStatus.GONE,"Session expiree. Creez une nouvelle dictee.");}
 private ScribeDraft activeDraft(ScribeJob j){
  ensureNotExpired(j);var d=drafts.findByJobId(j.id).orElseThrow(()->new ScribeException(HttpStatus.CONFLICT,"Brouillon absent"));
  if(!d.expiresAt.isAfter(Instant.now()))throw new ScribeException(HttpStatus.GONE,"Brouillon expire");return d;
 }
 private void expected(ScribeJob job,Long version){if(version!=null&&job.version!=version)throw new ScribeException(HttpStatus.CONFLICT,"Une autre version a été enregistrée. Rechargez le document avant de poursuivre.");}
 private void clearError(ScribeJob j){j.lastError=null;j.errorCode=null;j.errorHttpStatus=null;}
 private void failure(ScribeJob j,AiException e){j.lastError=e.getMessage();j.errorCode=e.code;j.errorHttpStatus=e.status.value();}
 private List<JobResponse.ChangeEvent> history(ScribeJob j){
  if(j.changeHistory==null)return new ArrayList<>();try{return new ArrayList<>(List.of(mapper.readValue(j.changeHistory,JobResponse.ChangeEvent[].class)));}catch(Exception e){throw new IllegalStateException("Historique illisible");}
 }
 private void event(ScribeJob j,String action){
  var h=history(j);h.add(new JobResponse.ChangeEvent(action,Instant.now(),identity.requireDoctor()));while(h.size()>100)h.remove(0);
  try{j.changeHistory=mapper.writeValueAsString(h);}catch(Exception e){throw new IllegalStateException("Historique indisponible");}j.updatedAt=Instant.now();
 }
 private JobResponse response(ScribeJob j){
  jobs.flush();
  var d=drafts.findByJobId(j.id).orElse(null);boolean expired=!j.createdAt.plus(Duration.ofHours(ttl)).isAfter(Instant.now())||d!=null&&!d.expiresAt.isAfter(Instant.now());
  return new JobResponse(j.id,j.patientIns,j.encounterId,j.doctorInpe,j.status,expired?null:j.transcription,d==null||expired?null:reports.decode(d),j.createdAt,j.validatedBy,j.validatedAt,d==null?j.createdAt.plus(Duration.ofHours(ttl)):d.expiresAt,expired,true,j.aiMode,j.lastError,j.errorCode,j.errorHttpStatus,j.updatedAt,j.recordingAuthorizedAt,j.sourceWorkflow,j.revisionOf,history(j),consultations.context(j.patientIns,j.encounterId),j.version,j.reportTemplate,j.fictitiousDataConfirmedAt);
 }
}
