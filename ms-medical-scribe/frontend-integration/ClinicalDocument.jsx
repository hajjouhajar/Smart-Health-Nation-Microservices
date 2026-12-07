import React,{useEffect,useRef} from 'react';
import BrandLogo from './BrandLogo';
export const reportFields={motif_consultation:'Motif de consultation',histoire_clinique:'Histoire de la maladie',antecedents_allergies:'Antécédents et allergies',examen_observations:'Examen clinique',examens_complementaires:'Examens complémentaires',evaluation_diagnostic:'Évaluation et diagnostic',traitement_conduite:'Prise en charge et conduite à tenir',recommandations_suivi:'Recommandations et suivi',conclusion_clinique:'Conclusion clinique'};
export const soapGroups=[{title:'S — Informations subjectives',fields:['motif_consultation','histoire_clinique','antecedents_allergies']},{title:'O — Observations objectives',fields:['examen_observations','examens_complementaires']},{title:'A — Évaluation clinique',fields:['evaluation_diagnostic','conclusion_clinique']},{title:'P — Plan et conduite à tenir',fields:['traitement_conduite','recommandations_suivi']}];
export const isSpecified=value=>!!value?.trim()&&!/^non (précisé|precise|renseigné|renseigne)$/i.test(value.trim());
export function clinicalSections(report={},template='CONSULTATION'){
 if(template==='SOAP')return soapGroups.map(group=>({title:group.title,content:group.fields.filter(k=>isSpecified(report[k])).map(k=>`${reportFields[k]} : ${report[k]}`).join('\n\n')||'Non précisé'}));
 return Object.entries(reportFields).filter(([k])=>['motif_consultation','evaluation_diagnostic'].includes(k)||isSpecified(report[k])).map(([k,title])=>({title,content:report[k]||'Non précisé'}));
}
const formatDate=value=>value?new Date(value).toLocaleString('fr-FR',{dateStyle:'short',timeStyle:'short'}):'Non renseignée';
export function ClinicalDocument({report,template='CONSULTATION',job,local=false}){
 const context=job?.consultation;return <article className="scribe-document" aria-label="Aperçu du compte rendu">
  <div className="scribe-document-institution"><BrandLogo className="scribe-report-logo"/><div className="scribe-institution-details"><strong>{context?.establishment||'Établissement non renseigné'}</strong><span>Service : {context?.medicalService||'Non renseigné'}</span></div></div>
  <header><p className="scribe-eyebrow">{template==='SOAP'?'Note clinique':'Consultation médicale'}</p><h2>{template==='SOAP'?'NOTE CLINIQUE SOAP':'COMPTE RENDU DE CONSULTATION'}</h2><span className={`scribe-document-state ${job?.validatedAt?'validated':''}`}>{job?.validatedAt?'COMPTE RENDU VALIDÉ':'BROUILLON — NON VALIDÉ'}</span></header>
  <dl className="scribe-document-patient"><div><dt>Patient</dt><dd>{context?.patientName||'Identité non renseignée'}</dd></div><div><dt>Date de consultation</dt><dd>{formatDate(context?.consultationDate)}</dd></div><div><dt>INS</dt><dd>{job?.patientIns||'Non renseigné'}</dd></div><div><dt>Médecin responsable</dt><dd>{job?.doctorInpe||'Non renseigné'}</dd></div><div><dt>Consultation</dt><dd>{job?.encounterId||'Non renseignée'}</dd></div><div><dt>Date du document</dt><dd>{formatDate(job?.validatedAt||job?.updatedAt)}</dd></div></dl>
  {local&&<p className="scribe-local-note">Aperçu de modifications non enregistrées.</p>}
  {clinicalSections(report,template).map(section=><section key={section.title} className="scribe-document-section"><h3>{section.title}</h3><p>{section.content}</p></section>)}
  {job?.validatedAt&&<section className="scribe-document-signoff"><strong>Validation médicale</strong><p>{job.validatedBy} · {formatDate(job.validatedAt)}</p></section>}
  <footer>Document de démonstration — données fictives</footer>
 </article>;
}
function EditableSection({field,value,disabled,onChange,onRewrite}){
 const input=useRef(null);useEffect(()=>{const el=input.current;if(el){el.style.height='auto';el.style.height=Math.max(76,el.scrollHeight+2)+'px';}},[value]);
 return <section className="scribe-editor-section"><div><label htmlFor={`report-${field}`}>{reportFields[field]}</label>{!disabled&&onRewrite&&<button type="button" className="scribe-text-button" aria-label={`Reformuler : ${reportFields[field]}`} onClick={()=>onRewrite(field)}>Reformuler</button>}</div><textarea id={`report-${field}`} ref={input} value={value||''} disabled={disabled} maxLength={['histoire_clinique','examen_observations'].includes(field)?50000:10000} onChange={e=>onChange(field,e.target.value)}/></section>;
}
export function ReportEditor({report,template,job,disabled,onChange,onRewrite}){
 const primary=['motif_consultation','histoire_clinique','examen_observations','evaluation_diagnostic','traitement_conduite','recommandations_suivi'];const optional=['antecedents_allergies','examens_complementaires','conclusion_clinique'];
 const section=field=><EditableSection key={field} field={field} value={report[field]} disabled={disabled} onChange={onChange} onRewrite={onRewrite}/>;
 return <article className="scribe-editor-paper" aria-label="Éditeur du compte rendu"><div className="scribe-editor-paper-heading"><p className="scribe-eyebrow">{job?.consultation?.establishment}</p><h2>{template==='SOAP'?'Note clinique SOAP':'Compte rendu de consultation'}</h2><p>{job?.consultation?.patientName} · {job?.encounterId}</p></div>
  {template==='SOAP'?soapGroups.map(group=><section className="scribe-soap-group" key={group.title}><h3>{group.title}</h3>{group.fields.map(section)}</section>):<>{primary.map(section)}<details className="scribe-editor-optional" open={optional.some(field=>isSpecified(report[field]))||undefined}><summary>Antécédents, examens complémentaires et conclusion</summary>{optional.map(section)}</details></>}
 </article>;
}
