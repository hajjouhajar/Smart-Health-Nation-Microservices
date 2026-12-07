import React,{useEffect,useRef,useState} from 'react';
import {useMedicalRecorder} from './useMedicalRecorder';
import './medical-scribe.css';
import {reportFields,ClinicalDocument,ReportEditor} from './ClinicalDocument';
import RecorderPanel from './RecorderPanel';
import ReformulationPanel from './ReformulationPanel';
import Modal from './Modal';
import BrandLogo from './BrandLogo';
const fields=reportFields;
const labels={CREATED:'Brouillon',TRANSCRIBING:'Transcription en cours',TRANSCRIPTION_FAILED:'Erreur de transcription',TRANSCRIBED:'Transcription terminée',GENERATING:'En cours de génération',GENERATION_FAILED:'Erreur de génération',DRAFT_READY:'À valider',VALIDATED:'Validé',PUBLICATION_PENDING:'Synchronisation en cours',PUBLICATION_FAILED:'Erreur de synchronisation',PUBLICATION_SIMULATED:'Synchronisation simulée'};
const actions={REFORMULATION_ACCEPTED:'Reformulation acceptée',CREATED:'Session créée',RECORDING_AUTHORIZED:'Autorisation de dictée confirmée',TRANSCRIBED:'Transcription terminée',TRANSCRIPTION_EDITED:'Transcription corrigée',DRAFT_GENERATED:'Brouillon généré',DRAFT_EDITED:'Brouillon corrigé',VALIDATED:'Compte rendu validé',PUBLICATION_SIMULATED:'Synchronisation simulée',PUBLICATION_FAILED:'Échec de synchronisation',REVISION_CREATED:'Nouvelle révision',GENERATION_FAILED:'Échec de génération',TRANSCRIPTION_FAILED:'Échec de transcription'};
const date=v=>v?new Date(v).toLocaleString('fr-FR'):'—';
const blank=()=>Object.fromEntries(Object.keys(fields).map(k=>[k,'Non précisé']));
/** Embed in the common G5 doctor route. All clinical state is saved through Spring Boot, never localStorage. */
export default function MedicalScribe({consultation,sourceWorkflow='SCRIBE',onReturnToDischarge,apiBase='/api/v1/scribe',request=fetch,embedded=false}) {
 const [config,setConfig]=useState(null),[contexts,setContexts]=useState([]),[selected,setSelected]=useState(''),[list,setList]=useState({content:[],counts:{},totalPages:0}),[page,setPage]=useState(0),[filter,setFilter]=useState(''),[search,setSearch]=useState(''),[query,setQuery]=useState('');
 const [job,setJob]=useState(null),[view,setView]=useState('dashboard'),[step,setStep]=useState(0),[text,setText]=useState(''),[draft,setDraft]=useState(blank),[error,setError]=useState(''),[success,setSuccess]=useState(''),[busy,setBusy]=useState('');
 const [rewriteApplied,setRewriteApplied]=useState(false);
 const [proposal,setProposal]=useState(null),[pdfUrl,setPdfUrl]=useState('');
 const [rewriteOpen,setRewriteOpen]=useState(false),[rewriteSection,setRewriteSection]=useState(''),[rewriteBusy,setRewriteBusy]=useState(false),[rewriteError,setRewriteError]=useState(''),[transcriptOpen,setTranscriptOpen]=useState(false);const pdfRef=useRef('');
 const aborters=useRef(new Set()),initial=useRef(true);
 const recorder=useMedicalRecorder({maxSeconds:config?.maxAudioSeconds,maxBytes:config?.maxAudioBytes,onError:setError});
 useEffect(()=>()=>{aborters.current.forEach(c=>c.abort());},[]);
 async function api(path,{method='GET',body,signal,headers={},preserveEdits=false}={}) {
  const controller=new AbortController();aborters.current.add(controller);const timer=setTimeout(()=>controller.abort(),config?.requestTimeoutMs||145000);const cancel=()=>controller.abort();signal?.addEventListener('abort',cancel);
  try{
   const multipart=body instanceof FormData;const res=await request(`${apiBase}${path}`,{method,signal:controller.signal,headers:{...(body&&!multipart?{'Content-Type':'application/json'}:{}),...headers},body:body?(multipart?body:JSON.stringify(body)):undefined});
   const data=await res.json().catch(()=>({}));if(data.id&&data.status){if(res.ok&&!preserveEdits)adopt(data);else setJob(data);}
   if(!res.ok)throw new Error(data.detail||data.lastError||`Requête refusée (${res.status}). Rechargez la session avant de réessayer.`);return data;
  }catch(e){if(e.name==='AbortError')throw new Error('Délai dépassé ou requête interrompue. Rechargez la session pour vérifier son état avant de réessayer.');throw e;}
  finally{clearTimeout(timer);aborters.current.delete(controller);signal?.removeEventListener('abort',cancel);}
 }
 function adopt(data){setRewriteApplied(false);setJob(data);setText(data.transcription||'');setDraft(data.draft?{...blank(),...data.draft}:blank());setProposal(null);}
 async function run(message,fn){if(busy)return;setBusy(message);setError('');setSuccess('');try{await fn();}catch(e){setError(e.message);}finally{setBusy('');}}
 async function reloadContext(){const [cfg,ctx]=await Promise.all([api('/configuration'),api('/consultations')]);setConfig(cfg);setContexts(ctx);await refresh();}
 async function refresh(){const data=await api(`/jobs?page=${page}&size=8&status=${encodeURIComponent(filter)}&q=${encodeURIComponent(query)}`.replace('&status=&','&'));setList(data);}
 useEffect(()=>{const c=new AbortController();Promise.all([api('/configuration',{signal:c.signal}),api('/consultations',{signal:c.signal})]).then(([cfg,ctx])=>{setConfig(cfg);setContexts(ctx);if(consultation)setSelected(consultation.encounterId);}).catch(e=>{if(!c.signal.aborted)setError(e.message);});return()=>c.abort();},[apiBase]);
 useEffect(()=>{if(!config)return;const c=new AbortController();api(`/jobs?page=${page}&size=8${filter?`&status=${filter}`:''}&q=${encodeURIComponent(query)}`,{signal:c.signal}).then(setList).catch(e=>{if(!c.signal.aborted)setError(e.message);});return()=>c.abort();},[config,page,filter,query]);
 useEffect(()=>{const t=setTimeout(()=>{setQuery(search);setPage(0);},300);return()=>clearTimeout(t);},[search]);
 useEffect(()=>{if(!config||!initial.current)return;initial.current=false;const id=new URL(window.location.href).searchParams.get('scribeJob');if(id)run('Chargement de la session…',async()=>{const j=await api(`/jobs/${encodeURIComponent(id)}`);openView(j);});},[config]);
 function openView(j){adopt(j);setView('session');setStep(j.validatedAt?2:j.draft?1:0);const url=new URL(window.location.href);url.searchParams.set('scribeJob',j.id);window.history.replaceState(null,'',url);}
 async function open(id){if((dirtyText||dirtyDraft)&&!window.confirm('Des modifications ne sont pas enregistrées. Les abandonner et recharger le document ?'))return;await run('Chargement de la session…',async()=>{recorder.reset();openView(await api(`/jobs/${id}`));});}
 const dirtyText=text!==(job?.transcription||''),dirtyDraft=Object.keys(fields).some(k=>(draft[k]??'Non précisé')!==(job?.draft?.[k]??'Non précisé'));
 const workflowReady=(config?.workflowVersion||0)>=3,template=job?.reportTemplate||'CONSULTATION',modeMismatch=!!job&&!!config&&job.aiMode!==config.aiMode;
 const locked=!!job?.validatedAt||!!job?.expired,canRecord=job&&['CREATED','TRANSCRIPTION_FAILED','TRANSCRIBED','GENERATION_FAILED','DRAFT_READY'].includes(job.status)&&!locked&&workflowReady&&!modeMismatch;
 function dashboard(){if(recorder.active||busy)return;if((dirtyText||dirtyDraft)&&!window.confirm('Des modifications ne sont pas sauvegardées. Quitter la session ?'))return;recorder.reset();setJob(null);setView('dashboard');setError('');setSuccess('');const u=new URL(window.location.href);u.searchParams.delete('scribeJob');window.history.replaceState(null,'',u);run('Chargement des sessions…',refresh);}
 async function continueWithCurrentMode(){await run('Ouverture d’une nouvelle dictée…',async()=>{
 if(dirtyText||dirtyDraft)throw new Error('Enregistrez vos corrections avant de commencer une nouvelle dictée.');

 const created=await api('/jobs',{method:'POST',body:{patientIns:job.patientIns,encounterId:job.encounterId,sourceWorkflow:job.sourceWorkflow}});
 openView(created);setStep(0);
 setSuccess(recorder.blob?'Nouvelle session ouverte. Votre audio local est conservé : confirmez les autorisations puis transcrivez la dictée.':'Nouvelle session ouverte. Vous pouvez démarrer votre dictée.');
 });}
 function startNew(){setSelected(consultation?.encounterId||contexts[0]?.encounterId||'');setView('new');setError('');setSuccess('');}
 async function create(){const ctx=contexts.find(c=>c.encounterId===selected);if(!ctx)return;await run('Création de la session…',async()=>{const j=await api('/jobs',{method:'POST',body:{patientIns:ctx.patientIns,encounterId:ctx.encounterId,sourceWorkflow}});openView(j);});}
 async function start(){if((recorder.blob||job?.transcription||job?.draft||dirtyDraft||dirtyText)&&!window.confirm('Réenregistrer efface l’audio local. Le texte et le brouillon sauvegardés seront remplacés uniquement si la nouvelle transcription réussit. Continuer ?'))return;await run('Préparation du microphone…',async()=>{if(!await ensureRecordingUse())return;await recorder.start();});}

 async function upload(){
  if((job.transcription||job.draft)&&!window.confirm('Une transcription réussie remplacera le texte actuel et invalidera son brouillon. Continuer ?'))return;
  await run('Transcription de la dictée…',async()=>{
   if(!recorder.blob?.size||recorder.validating)throw new Error('Le fichier audio doit être lisible, non vide et finalisé.');
   if(!await ensureRecordingUse())return;recorder.beginUpload?.();
   try{const form=new FormData();const ext=recorder.blob.type.includes('mp4')?'mp4':recorder.blob.type.includes('ogg')?'ogg':'webm';form.append('audio',recorder.blob,`dictee.${ext}`);form.append('durationSeconds',String(recorder.seconds));form.append('replaceExisting',String(!!(job.transcription||job.draft)));recorder.beginTranscription?.();await api(`/jobs/${job.id}/audio`,{method:'POST',body:form});recorder.completeTranscription?.();setStep(0);setSuccess('Transcription terminée. Relisez et corrigez le texte.');}
   catch(e){recorder.failTranscription?.();throw e;}
  });
 }
 async function saveText(){await api(`/jobs/${job.id}/transcription`,{method:'PUT',body:{text}});setSuccess('Transcription sauvegardée.');}
 async function generate(){await run('Rédaction du compte rendu…',async()=>{if(!await ensureDataUse())return;if(dirtyText)await saveText();await api(`/jobs/${job.id}/structure`,{method:'POST'});setStep(1);setSuccess('Brouillon généré. Vérification médicale obligatoire.');});}
 async function saveDraft(){await api(`/jobs/${job.id}/draft`,{method:'PUT',body:draft,headers:{...(job.version===undefined?{}:{'If-Match':String(job.version)}),...(rewriteApplied?{'X-Scribe-Reformulation-Accepted':'true'}:{})}});setSuccess(`Votre brouillon a été enregistré à ${new Date().toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'})}.`);}


 useEffect(()=>{const warn=e=>{if(dirtyText||dirtyDraft||recorder.active){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[dirtyText,dirtyDraft,recorder.active]);
 async function ensureDataUse(accepted=false){
  if(config?.aiMode!=='real'||job.fictitiousDataConfirmedAt)return true;
  if(!accepted&&!window.confirm('Ce traitement transmet le texte au service IA. Confirmez-vous utiliser uniquement des données de test ?'))return false;
  await api(`/jobs/${job.id}/data-use`,{method:'POST',body:{confirmed:true},headers:job.version===undefined?{}:{'If-Match':String(job.version)},preserveEdits:true});return true;
 }
 async function ensureRecordingUse(){
  const needsConfirmation=!job.recordingAuthorizedAt||(config?.aiMode==='real'&&!job.fictitiousDataConfirmedAt);
  if(needsConfirmation&&!window.confirm('Confirmez-vous disposer des autorisations nécessaires à cet enregistrement et utiliser uniquement des données de test ?'))return false;
  if(!await ensureDataUse(needsConfirmation))return false;
  if(!job.recordingAuthorizedAt)await api(`/jobs/${job.id}/recording-authorization`,{method:'POST',body:{confirmed:true},preserveEdits:true});return true;
 }
 function openReformulation(section=''){if(!config?.features?.rewriteMultipleOptions){setError('Redémarrez le service pour activer les reformulations à choix multiples. Votre document est conservé.');return;}setProposal(null);setRewriteError('');setRewriteSection(section);setRewriteOpen(true);}
 async function reformulate(options=['IMPROVE_WRITING'],section=null){
  if(rewriteBusy)return;setRewriteBusy(true);setRewriteError('');setProposal(null);
  try{if(!await ensureDataUse())return;const snapshot={...draft};const data=await api(`/jobs/${job.id}/reformulate`,{method:'POST',body:{currentDraft:snapshot,section,scope:section?'SECTION':'FULL_REPORT',options}});setProposal({...data,sourceSnapshot:snapshot,section,options});}
  catch(e){setRewriteError(e.message||'La reformulation n’a pas pu être effectuée. Réessayez.');}
  finally{setRewriteBusy(false);}
 }
 function acceptProposal(){if(!Object.keys(fields).every(k=>draft[k]===proposal.sourceSnapshot[k])){setRewriteError('Votre texte a changé depuis la proposition. Relancez la reformulation pour conserver vos corrections.');return;}setDraft({...proposal.proposed});setRewriteApplied(true);setProposal(null);setRewriteOpen(false);setSuccess('Reformulation appliquée. Enregistrez le document pour conserver cette version.');}
 async function presentation(value){await run('Mise à jour de la présentation…',()=>api(`/jobs/${job.id}/presentation`,{method:'PUT',body:{template:value},headers:job.version===undefined?{}:{'If-Match':String(job.version)},preserveEdits:true}));}
 function changeField(field,value){setDraft(d=>({...d,[field]:value}));}
 function closePdf(){if(pdfRef.current)URL.revokeObjectURL(pdfRef.current);pdfRef.current='';setPdfUrl('');}
 useEffect(()=>()=>{if(pdfRef.current)URL.revokeObjectURL(pdfRef.current);},[]);
 async function exportPdf(download=false){await run('Préparation du PDF…',async()=>{
  if(dirtyDraft||dirtyText)throw new Error('Enregistrez vos modifications avant d’exporter le PDF.');
  const controller=new AbortController();aborters.current.add(controller);const timer=setTimeout(()=>controller.abort(),60000);
  try{const res=await request(`${apiBase}/jobs/${job.id}/pdf?download=${download}`,{signal:controller.signal});if(!res.ok){const e=await res.json().catch(()=>({}));throw new Error(e.detail||'Export PDF impossible. Le brouillon est conservé.');}const blob=await res.blob();if(blob.type!=='application/pdf'||blob.size<5)throw new Error('Le serveur n’a pas fourni un PDF valide.');const url=URL.createObjectURL(blob);
   if(download){const a=document.createElement('a');a.href=url;a.download='compte-rendu-consultation.pdf';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);setSuccess('PDF téléchargé depuis la version sauvegardée.');}
   else{closePdf();pdfRef.current=url;setPdfUrl(url);}
  }finally{clearTimeout(timer);aborters.current.delete(controller);}
 });}
 const counts=list.counts||{},sum=(...keys)=>keys.reduce((n,k)=>n+(counts[k]||0),0);
 const currentContext=job?.consultation;

 const savingBlocked=!!busy||locked||!workflowReady||!dirtyDraft||Object.values(draft).some(v=>!v.trim());
 return <main className={`scribe scribe-professional${embedded?' scribe-embedded':''}`} aria-label="AI Medical Scribe">
  {!embedded&&<header className="scribe-heading"><div className="scribe-service-brand"><BrandLogo/><div><span className="scribe-brand">G5 · Espace Médecin</span><h1>AI Medical Scribe</h1><p>Documentation clinique et comptes rendus</p></div></div></header>}
  {config&&!workflowReady&&<aside className="scribe-notice">La mise à jour du service doit être activée pour utiliser ce nouveau parcours. Vos documents enregistrés restent conservés.</aside>}
  {error&&<div role="alert" className="scribe-error">{error}<button type="button" className="scribe-text-button" onClick={()=>job?open(job.id):run('Actualisation…',reloadContext)} disabled={!!busy||recorder.active}>Actualiser</button></div>}
  {success&&<p role="status" className="scribe-success">{success}</p>}{busy&&<p role="status" className="scribe-loading"><span/> {busy}</p>}
  {view==='dashboard'&&<>
   <div className="scribe-work-summary">{[['À reprendre',sum('CREATED','TRANSCRIPTION_FAILED','TRANSCRIBED','GENERATION_FAILED')],['À vérifier',sum('DRAFT_READY')],['Validés',sum('VALIDATED','PUBLICATION_FAILED','PUBLICATION_SIMULATED')]].map(([name,value])=><div key={name}><strong>{config?value:'—'}</strong><span>{name}</span></div>)}</div>
   <section className="scribe-card"><div className="scribe-section-heading"><div><h2>Vos comptes rendus</h2><p>Retrouvez les documents associés à vos consultations.</p></div><button disabled={!!busy||!config||!contexts.length} onClick={startNew}>Nouvelle dictée</button></div>
    <form className="scribe-filters" onSubmit={e=>e.preventDefault()}><label>Rechercher une consultation<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="INS ou référence de consultation" maxLength={100}/></label><label>Statut<select value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}><option value="">Tous les documents</option>{Object.entries(labels).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select></label></form>
    <div className="scribe-table-wrap"><table><thead><tr><th>Patient et consultation</th><th>Document</th><th>Dernière modification</th><th>Action</th></tr></thead><tbody>{list.content.map(item=><tr key={item.id}><td><strong>{item.consultation?.patientName||'Identité non disponible'}</strong><small>{item.encounterId} · {date(item.consultation?.consultationDate||item.createdAt)}</small></td><td><span className="scribe-status">{item.expired?'Brouillon expiré':labels[item.status]||'En cours'}</span><small>{item.reportTemplate==='SOAP'?'Note clinique SOAP':'Compte rendu de consultation'}</small></td><td>{date(item.updatedAt||item.createdAt)}</td><td><button className="scribe-secondary" disabled={!!busy} onClick={()=>open(item.id)}>{item.validatedAt||item.expired?'Ouvrir':'Reprendre'}</button></td></tr>)}</tbody></table></div>
    {!list.content.length&&<p className="scribe-empty">Aucun document pour ces critères.</p>}<div className="scribe-pagination"><button className="scribe-secondary" disabled={!page||!!busy} onClick={()=>setPage(p=>p-1)}>Précédent</button><span>{page+1} / {Math.max(1,list.totalPages)}</span><button className="scribe-secondary" disabled={page+1>=list.totalPages||!!busy} onClick={()=>setPage(p=>p+1)}>Suivant</button></div>
   </section>
  </>}
  {view==='new'&&<section className="scribe-card scribe-new-session"><h2>Nouvelle dictée</h2><p>Choisissez la consultation à documenter.</p><label>Consultation<select value={selected} onChange={e=>setSelected(e.target.value)}>{contexts.map(c=><option key={c.encounterId} value={c.encounterId}>{c.patientName} — {c.encounterId}</option>)}</select></label><Context context={contexts.find(c=>c.encounterId===selected)}/><div className="scribe-actions"><button disabled={!!busy||!selected} onClick={create}>Commencer</button><button className="scribe-text-button" onClick={dashboard}>Annuler</button></div></section>}
  {view==='session'&&job&&<>
   <div className="scribe-session-navigation"><button className="scribe-text-button" disabled={!!busy||recorder.active} onClick={dashboard}>← Mes comptes rendus</button><span className="scribe-status">{job.expired?'Brouillon expiré':job.validatedAt?'Validé par le médecin':labels[job.status]}</span></div>
   <Context context={currentContext}/>
   {job.expired&&<p role="alert" className="scribe-error">Ce brouillon temporaire n’est plus disponible. Commencez une nouvelle dictée.</p>}
   {modeMismatch&&<aside className="scribe-notice scribe-mode-mismatch" role="status"><strong>{job.aiMode==='mock'?'Ce document provient d’une simulation.':'Ce document a été créé avec l’IA réelle.'}</strong><p>{config.aiMode==='real'?'Le service utilise maintenant l’IA réelle. Pour transcrire ou reformuler avec ce mode, ouvrez une nouvelle dictée pour la même consultation.':'Le service utilise maintenant le mode simulé. Une nouvelle dictée permet de conserver la provenance de chaque document.'} Le document existant reste conservé.</p>{!locked&&<button disabled={!!busy||recorder.active||dirtyText||dirtyDraft} onClick={continueWithCurrentMode}>{config.aiMode==='real'?'Nouvelle dictée avec l’IA réelle':'Nouvelle dictée en mode simulé'}</button>}{(dirtyText||dirtyDraft)&&<p>Enregistrez les modifications avant de poursuivre.</p>}</aside>}
   {job.lastError&&!error&&<aside role="status" className="scribe-notice"><strong>Dernier essai enregistré en échec</strong><p>{job.lastError}</p><p>Ce message décrit le dernier essai de cette session ; il ne vérifie pas la connexion actuelle. Pour réessayer, enregistrez une dictée puis cliquez sur « Transcrire la dictée ».</p></aside>}
   <nav className="scribe-progress" aria-label="Parcours de documentation">{['Dictée et transcription','Rédaction et correction','Vérification et finalisation'].map((name,index)=><button type="button" key={name} aria-current={step===index?'step':undefined} disabled={recorder.active||!!busy||(index>0&&!job.draft)} title={index>0&&!job.draft?'Disponible après la rédaction du compte rendu':undefined} onClick={()=>setStep(index)}><span>{index+1}</span>{name}</button>)}</nav>
   {step===0&&<section className="scribe-card" aria-busy={!!busy}>
    <RecorderPanel recorder={recorder} canRecord={canRecord} onStart={start} onUpload={upload} busy={busy} locked={locked} expired={!!job.expired}/>
    {job.transcription&&<section className="scribe-transcription-editor"><div className="scribe-section-heading"><div><h2>Transcription médicale</h2><p>Vérifiez les termes, valeurs et négations avant la rédaction.</p></div><span className="scribe-status">{job.aiMode==='real'?'Transcription IA':'Transcription simulée'}</span></div><label>Transcription<textarea value={text} disabled={!!busy||locked} onChange={e=>setText(e.target.value)} maxLength={50000}/></label>{dirtyText&&job.draft&&<p className="scribe-muted">Enregistrer une nouvelle transcription invalidera le brouillon actuel.</p>}<div className="scribe-actions"><button className="scribe-secondary" disabled={!!busy||locked||!workflowReady||!dirtyText||!text.trim()} onClick={()=>run('Enregistrement…',saveText)}>Enregistrer la transcription</button>{job.draft&&!dirtyText?<button onClick={()=>setStep(1)}>Ouvrir le compte rendu</button>:<button disabled={!!busy||locked||!workflowReady||!text.trim()} onClick={generate}>{job.status==='GENERATION_FAILED'?'Réessayer la rédaction':'Rédiger le compte rendu'}</button>}</div></section>}
   </section>}
   {step===1&&job.draft&&<>
    <div className="scribe-editor-toolbar"><div><strong>{job.validatedAt?'Version validée':job.revisionOf?'Révision en cours':'Brouillon en cours'}</strong><span className="scribe-save-state">{dirtyDraft||dirtyText?'Modifications non enregistrées':job.updatedAt?`Enregistré à ${new Date(job.updatedAt).toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'})}`:'Enregistré'}</span></div><label className="scribe-template-select">Modèle<select value={template} disabled={!!busy||locked||!workflowReady} onChange={e=>presentation(e.target.value)}><option value="CONSULTATION">Consultation</option><option value="SOAP">Note clinique SOAP</option></select></label><div className="scribe-actions">{!locked&&<><button className="scribe-secondary" disabled={savingBlocked} onClick={()=>run('Enregistrement du brouillon…',saveDraft)}>Enregistrer</button><button className="scribe-secondary" disabled={!!busy||!workflowReady||dirtyText||modeMismatch} onClick={()=>openReformulation()}>Reformuler tout le compte rendu</button></>}<button onClick={()=>setStep(2)}>Aperçu et vérification</button></div></div>
    <div className="scribe-editor-tools"><p>Texte proposé par l’IA : vérifiez les faits avant validation.</p><button className="scribe-text-button" onClick={()=>setTranscriptOpen(value=>!value)}>{transcriptOpen?'Masquer la transcription':'Afficher la transcription'}</button></div>
    <div className={`scribe-editor-layout ${transcriptOpen?'with-source':''}`}><ReportEditor report={draft} template={template} job={job} disabled={!!busy||locked||!workflowReady||rewriteBusy} onChange={changeField} onRewrite={modeMismatch?undefined:field=>openReformulation(field)}/>{transcriptOpen&&<aside className="scribe-transcript-panel"><h3>Transcription d’origine corrigée</h3><p>{job.transcription}</p><button className="scribe-text-button" onClick={()=>setStep(0)}>Corriger la transcription</button></aside>}</div>
   </>}
   {step===2&&job.draft&&<div className="scribe-final-layout"><ClinicalDocument report={dirtyDraft?draft:job.draft} template={template} job={job} local={dirtyDraft||dirtyText}/><aside className="scribe-final-actions"><h2>{job.validatedAt?'Compte rendu finalisé':'Vérification médicale'}</h2>
    {job.validatedAt?<div className="scribe-validation-confirmed"><strong>Validé par le médecin</strong><p>{job.validatedBy}<br/>{date(job.validatedAt)}</p></div>:<><p>Relisez le document complet et vérifiez sa fidélité à la consultation.</p>{(dirtyDraft||dirtyText)&&<p role="alert" className="scribe-local-note">Enregistrez les modifications avant de valider ou d’exporter.</p>}<button disabled={!!busy||dirtyDraft||dirtyText||locked||!workflowReady} onClick={()=>run('Validation médicale…',async()=>{await api(`/jobs/${job.id}/validate`,{method:'POST',body:{confirmed:true}});setSuccess('Le compte rendu a été validé par le médecin.');})}>Valider le compte rendu</button><button className="scribe-secondary" onClick={()=>setStep(1)}>Modifier le document</button>{dirtyDraft&&<button className="scribe-secondary" disabled={savingBlocked} onClick={()=>run('Enregistrement…',saveDraft)}>Enregistrer les modifications</button>}</>}
    <section className="scribe-export-actions"><h3>Document PDF</h3><button className="scribe-secondary" disabled={!!busy||dirtyDraft||dirtyText||job.expired||!workflowReady} onClick={()=>exportPdf(false)}>Prévisualiser le PDF</button><button disabled={!!busy||dirtyDraft||dirtyText||job.expired||!workflowReady} onClick={()=>exportPdf(true)}>Télécharger le PDF</button></section>
    {job.validatedAt&&<section className="scribe-dpi-actions"><h3>Dossier médical</h3><p>Le connecteur G4 n’est pas disponible. Aucun document n’est enregistré dans le DPI réel.</p>{job.sourceWorkflow==='HOSPITAL_DISCHARGE'?<button className="scribe-secondary" disabled={!!busy||job.expired} onClick={()=>run('Préparation du retour…',async()=>{const payload=await api(`/jobs/${job.id}/handoff`);if(onReturnToDischarge)onReturnToDischarge(payload);else{const link=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=link;a.download='retour-parcours-sortie.json';a.click();setTimeout(()=>URL.revokeObjectURL(link),1000);setSuccess('Document de retour exporté. Le transfert automatique reste à configurer.');}})}>Retourner au parcours de sortie</button>:<details><summary>Tester la synchronisation de démonstration</summary><p>Cette action reste une simulation.</p>{job.status==='PUBLICATION_SIMULATED'?<p>Simulation terminée. Aucun enregistrement dans le DPI.</p>:<button className="scribe-secondary" disabled={!!busy||job.expired} onClick={()=>run('Simulation de synchronisation…',async()=>{await api(`/jobs/${job.id}/publish`,{method:'POST'});setSuccess('Synchronisation simulée. Aucun document enregistré dans le DPI réel.');})}>{job.status==='PUBLICATION_FAILED'?'Réessayer la simulation':'Simuler la synchronisation'}</button>}</details>}</section>}
    {job.validatedAt&&<button className="scribe-text-button" disabled={!!busy||job.expired} onClick={()=>run('Création d’une révision…',async()=>openView(await api(`/jobs/${job.id}/revisions`,{method:'POST'})))}>Créer une nouvelle révision</button>}
   </aside></div>}
   <details className="scribe-history"><summary>Historique du document</summary><ol>{(job.history||[]).slice().reverse().map((event,index)=><li key={index}><strong>{({...actions,PRESENTATION_CHANGED:'Présentation modifiée',FICTITIOUS_DATA_CONFIRMED:'Utilisation de données fictives confirmée'})[event.action]||'Document mis à jour'}</strong><span>{date(event.at)}</span></li>)}</ol><button className="scribe-text-button" disabled={!!busy||recorder.active} onClick={()=>open(job.id)}>Recharger le document enregistré</button></details>
  </>}
  {rewriteOpen&&<ReformulationPanel initialSection={rewriteSection} currentDraft={draft} onClose={()=>{setRewriteOpen(false);setProposal(null);setRewriteError('');}} onGenerate={reformulate} onApply={acceptProposal} proposal={proposal} busy={rewriteBusy} error={rewriteError}/>}
  {pdfUrl&&<Modal title="Aperçu du document PDF" id="pdf-title" onClose={closePdf} wide><div className="scribe-modal-content"><iframe src={pdfUrl} title="Compte rendu médical PDF" className="scribe-pdf-frame"/></div><footer className="scribe-modal-actions"><button className="scribe-secondary" onClick={closePdf}>Fermer l’aperçu</button><button onClick={()=>exportPdf(true)}>Télécharger le PDF</button></footer></Modal>}
 </main>;
}
function Context({context}){if(!context)return null;return <section className="scribe-context scribe-context-compact" aria-label="Consultation sélectionnée"><div><strong>{context.patientName}</strong><small>INS : {context.patientIns}</small></div><div><strong>{context.encounterId}</strong><small>{date(context.consultationDate)}</small></div><div><strong>{context.establishment}</strong><small>Médecin : {context.doctorInpe}</small></div></section>;}
