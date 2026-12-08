(function () {
  "use strict";
  const root = document.getElementById("discharge-root");
  const sharedHeader = document.querySelector(".topbar");
  const sharedShell = document.querySelector(".app-shell");
  const labels = { PREPARING: "En cours", WAITING_MEDICAL_VALIDATION: "En attente de validation", WAITING_DEPARTURE: "Prête pour départ", WAITING_G4_SYNC: "Synchronisation en attente", COMPLETED: "Sortie effectuée", CANCELLED: "Annulée" };
  const stepLabels = { REPORT: "Compte rendu de sortie", PRESCRIPTION: "Ordonnance de sortie", INSTRUCTIONS: "Consignes de sortie", MEDICAL_DECISION: "Décision médicale" };
  const descriptions = { REPORT: "Préparer le compte rendu médical du séjour.", PRESCRIPTION: "Préparer l’ordonnance si elle est nécessaire.", INSTRUCTIONS: "Préciser les consignes et le suivi médical.", MEDICAL_DECISION: "Confirmer la décision médicale de sortie." };
  const icons = {
    logo: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/><path d="M4 12h4l1.5-3 3 6 1.5-3H20"/>',
    home: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    people: '<path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="10" cy="7" r="4"/><path d="M20 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
    mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8"/>',
    link: '<path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    clipboard: '<rect x="5" y="4" width="14" height="18" rx="2"/><rect x="9" y="2" width="6" height="4" rx="1"/><path d="m9 13 2 2 4-5"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 17h.01"/>',
    check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16 9"/>'
  };
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[c]);
  const icon = (name, extra = "") => `<span class="d-icon ${extra}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[name] || ""}</svg></span>`;
  const date = value => value && !Number.isNaN(Date.parse(value)) ? new Intl.DateTimeFormat("fr-MA", { dateStyle: "medium" }).format(new Date(value)) : "Non renseignée";
  let bridge, api, rows = [], filter = "all", busy = false, selected = null, reportDirty = false;
  let tracking = null, filters = {query:'', searchBy:'all', department:'', from:'', to:'', direction:'desc', page:0, size:20};
  window.addEventListener("beforeunload", e => { if (reportDirty) { e.preventDefault(); e.returnValue = ""; } });
  const demo = () => api && api.mode === "mock";
  function badge(status, blocked = false) {
    const cls = blocked ? "red" : status === "WAITING_DEPARTURE" || status === "COMPLETED" ? "green" : status === "PREPARING" || status === "WAITING_MEDICAL_VALIDATION" || status === "WAITING_G4_SYNC" ? "amber" : "grey";
    return `<span class="d-badge ${cls}">● &nbsp;${esc(blocked ? "Bloquée" : labels[status] || status)}</span>`;
  }
  function shell(content) {
    const name = bridge.user.displayName || "Médecin";
    const initials = name.replace(/^Dr\.?\s*/i, "").split(/\s+/).filter(Boolean).slice(0, 2).map(x => x[0]).join("").toUpperCase() || "M";
    if (root.contains(sharedHeader)) sharedHeader.remove();
    sharedHeader.querySelector(".d-top")?.remove();
    root.innerHTML = `<div class="d-shell"><aside class="d-sidebar"><div class="d-brand"><span class="d-brand-mark">${icon("logo")}</span><span><b>Maroc Smart Health</b><small>NATION · GROUPE G5</small></span></div><div class="d-nav-label">ESPACE MÉDECIN</div>
      <nav class="d-nav" aria-label="Navigation médecin"><button data-action="patients" ${bridge.demoOnly ? 'disabled title="Connexion au portail nécessaire"' : ""}>${icon("people")}Patients</button><button data-action="exchange" ${bridge.demoOnly ? 'disabled title="Connexion au portail nécessaire"' : ""}>${icon("link")}Partage interhospitalier</button><button class="active" data-action="list" aria-current="page">${icon("clipboard")}Sorties hospitalières</button></nav>
      <div class="d-sidebar-bottom">${demo() || api.mode === "local" ? `<div class="d-demo"><b>♧ &nbsp; Environnement de démonstration</b><small>${demo() ? "Données fictives · APIs simulées" : "Données fictives · Backend local H2"}</small></div>` : ""}<div class="d-profile"><span class="d-avatar">${esc(initials)}</span><span><b>${esc(name)}</b><small>Médecin</small></span></div></div></aside>
      <div class="d-main"><div class="d-header-slot"></div><main class="d-content">${content}</main></div></div>`;
    sharedHeader.insertAdjacentHTML("beforeend", `<div class="d-top"><div class="d-hospital">${icon("home")}<span><small>ÉTABLISSEMENT ACTIF</small><b>${esc(bridge.hospitalName || "Non renseigné")}</b></span></div><div class="d-top-right"><span class="d-avatar">${esc(initials)}</span><span class="d-user"><b>${esc(name)}</b><small>Médecin</small></span>${bridge.demoOnly ? '' : '<button class="d-logout" data-action="logout">⇥ &nbsp; Déconnexion</button>'}</div></div>`);
    root.querySelector(".d-header-slot").append(sharedHeader);
  }
  function stat(title, count, subtitle, which, tone) { return `<div class="d-stat"><span class="d-stat-icon ${tone}">${icon(which)}</span><span><small>${title}</small><b>${count}</b><em>${subtitle}</em></span></div>`; }
  function tableRow(row) {
    const w = row.workflow, n = row.name || w.patientIns || "Patient non renseigné", initials = n.split(/\s+/).slice(0,2).map(x => x[0]).join("").toUpperCase();
    const p = row.summary?.progressPercentage ?? null;
    return `<tr${row.blocked ? ' class="blocked"' : ""}><td><button class="d-patient" data-action="detail" data-id="${esc(w.id)}"><span class="d-round">${esc(initials)}</span><strong>${esc(n)}</strong></button><small>${esc(w.patientIns)}</small></td><td>${esc(w.encounterId)}</td><td>${esc(row.department || "Indisponible")}</td><td>${esc(date(w.createdAt))}</td><td>${p === null ? "Non disponible" : `<div class="d-progress"><span><i style="width:${p}%"></i></span><b>${p}%</b></div>`}</td><td>${esc(row.summary ? row.summary.missingSteps.join(", ") || "Aucun" : "Non disponible")}</td><td>${badge(w.status)} ${row.blocked ? badge(w.status, true) : ''}</td><td><button class="d-row-action" data-action="detail" data-id="${esc(w.id)}" aria-label="Consulter ${esc(w.encounterId)}">›</button></td></tr>`;
  }
  function renderList() {
    const categories = [["all","Toutes"],["PREPARING","En cours"],["WAITING_MEDICAL_VALIDATION","En attente de validation"],["blocked","Bloquée"],["WAITING_DEPARTURE","Prête pour départ"],["WAITING_G4_SYNC","Synchronisation DPI en attente"],["COMPLETED","Clôturée"]];
    const visible = rows, stats = tracking.statistics;
    shell(`<div class="d-heading"><div><div class="d-eyebrow">SMART HOSPITAL DISCHARGE</div><h1>Sorties hospitalières</h1><p>Coordonnez les prérequis de sortie sans dupliquer le dossier clinique officiel.</p></div>${demo() || api.mode === 'local' || bridge?.allowCreate ? '<button class="d-primary" data-action="create">＋ &nbsp; Préparer une sortie</button>' : ''}</div>
      <section class="d-stats" aria-label="Activité des sorties">${stat("À préparer", stats.preparing, "Sorties en préparation", "clipboard", "teal")}${stat("En attente", stats.waitingValidation, "Validation requise", "clock", "blue")}${stat("Bloquées", stats.blocked, "Checklist approfondie", "alert", "red")}${stat("Prêtes", stats.ready, "Départ à confirmer", "check", "green")}${stat("Clôturées", stats.completed, "Départ confirmé", "check", "green")}</section>
      <form id="d-tracking-filters" class="d-tracking-filters"><label>Rechercher par<select name="searchBy">${[['all','Tous les champs'],['name','Nom du patient'],['ins','INS'],['encounter','Identifiant du séjour']].map(([value,label])=>`<option value="${value}" ${filters.searchBy===value?'selected':''}>${label}</option>`).join('')}</select></label><label>Recherche<input name="query" value="${esc(filters.query)}" placeholder="Patient, INS ou séjour"></label><label>Service hospitalier<input name="department" value="${esc(filters.department)}" placeholder="Tous les services"></label><label>Créées depuis<input type="date" name="from" value="${esc(filters.from)}"></label><label>Créées jusqu’au<input type="date" name="to" value="${esc(filters.to)}"></label><label>Tri par création<select name="direction"><option value="desc" ${filters.direction==='desc'?'selected':''}>Plus récentes</option><option value="asc" ${filters.direction==='asc'?'selected':''}>Plus anciennes</option></select></label><button class="d-primary" type="submit">Appliquer</button></form>
      <div class="d-filterbar"><div class="d-tabs" role="group" aria-label="Filtrer les sorties">${categories.map(([id,label]) => `<button data-action="filter" data-filter="${id}" class="${filter === id ? "selected" : ""}" aria-pressed="${filter === id}">${label}</button>`).join("")}</div></div>
      <div class="d-table-wrap"><table class="d-table"><thead><tr><th>PATIENT / INS</th><th>HOSPITALISATION</th><th>SERVICE</th><th>CRÉATION</th><th>PROGRESSION</th><th>PRÉREQUIS MANQUANTS</th><th>STATUT</th><th><span class="d-sr">Action</span></th></tr></thead><tbody>${visible.map(tableRow).join("")}</tbody></table>${visible.length ? "" : `<div class="d-empty">Aucune sortie hospitalière disponible pour ce filtre.</div>`}</div><div class="d-pagination"><button class="d-outline" data-action="previous" ${filters.page===0?'disabled':''}>Précédent</button><span>${tracking.totalElements} dossier(s) · Page ${tracking.totalPages ? filters.page+1 : 0} sur ${tracking.totalPages}</span><button class="d-outline" data-action="next" ${filters.page+1>=tracking.totalPages?'disabled':''}>Suivant</button></div>${tracking.dpiUnavailable ? '<p class="d-demo-note">DPI indisponible : identité ou service non affichés. La checklist signale les vérifications impossibles comme blocages.</p>' : ''}${demo() ? '<p class="d-demo-note">Démonstration · modifications conservées uniquement pendant cette session.</p>' : ''}`);
  }
  async function loadList() { selected = null; history.replaceState(null, "", "#/doctor/discharges"); shell('<div class="d-loading" role="status">Chargement des sorties…</div>'); try { tracking = await api.getTracking({...filters,status:filter}); rows = tracking.content; renderList(); } catch (error) { shell(`<div class="d-alert" role="alert">${esc(error.status === 503 ? 'Recherche indisponible : le DPI ne permet pas de vérifier les noms ou les services.' : 'Impossible de charger les sorties. Vérifiez les filtres, votre accès puis réessayez.')} <button data-action="reset-filters">Effacer les filtres</button> <button data-action="list">Réessayer</button></div>`); } }
  async function detail(id) {
    selected = id; history.replaceState(null, "", `#/doctor/discharges/${encodeURIComponent(id)}`); shell('<div class="d-loading" role="status">Chargement de la sortie…</div>');
    try {
      const data = await api.getDischargeById(id); let context = null, contextError = "Les informations du DPI sont temporairement indisponibles.";
      let administrative = data.administrative || null; if (!administrative) try { administrative = await api.getTrackingDetail(id); } catch {}
      try { context = await api.getDischargeContext(id); } catch (error) { if (error.status === 403) contextError = "Accès au contexte patient refusé."; }
      let checklist = null; try { checklist = await api.getChecklist(id); } catch {}
      const lookup = type => checklist?.prerequisites.find(x=>x.stepType===type);
      const reportInfo = lookup("REPORT"), prescriptionInfo = lookup("PRESCRIPTION"), instructionsInfo = lookup("INSTRUCTIONS");
      const w = data.workflow, p = checklist?.progressPercentage ?? null, patient = context && context.patient, stay = context && context.encounter;
      const name = patient ? `${patient.firstName || ""} ${patient.lastName || ""}`.trim() : "Patient indisponible";
      shell(`<button class="d-link" data-action="list">← &nbsp; Retour aux sorties hospitalières</button><div class="d-heading"><div><div class="d-eyebrow">SMART HOSPITAL DISCHARGE</div><h1>${w.medicalValidatedAt ? 'Suivi de sortie · lecture seule' : 'Préparation de sortie'}</h1><p>Séjour ${esc(w.encounterId)}</p></div>${badge(w.status)}</div>
        <section class="d-card"><div class="d-card-title"><h2>Suivi administratif</h2></div><div class="d-facts"><div><small>Création</small><b>${esc(date(w.createdAt))}</b></div><div><small>Validation médicale</small><b>${esc(date(w.medicalValidatedAt))}</b></div><div><small>Départ effectif</small><b>${esc(administrative ? date(administrative.departureConfirmedAt) : 'Indisponible')}</b></div><div><small>Facture</small><b>${esc(administrative ? ({NOT_CREATED:'Non créée',CREATED:'Créée',FAILED:'Échec de création'}[administrative.invoiceStatus] || 'Non renseignée') : 'Indisponible')}${administrative?.invoiceId ? ` · ${esc(administrative.invoiceId)}` : ''}</b></div><div><small>Synchronisation DPI</small><b>${w.status === 'WAITING_G4_SYNC' ? 'Clôture en attente de confirmation' : w.status === 'COMPLETED' ? 'Clôture confirmée' : 'Non confirmée'}</b></div></div></section>
        <section class="d-card d-summary"><div class="d-card-title"><div><h2>Patient et séjour</h2><p>Informations disponibles depuis le DPI.</p></div></div>${context ? `<div class="d-facts"><div><small>Patient</small><b>${esc(name)}</b></div><div><small>INS</small><b>${esc(patient.patientIns)}</b></div><div><small>Service</small><b>${esc(stay.department || "Non renseigné")}</b></div><div><small>Admission</small><b>${esc(date(stay.admissionDate))}</b></div><div><small>Séjour</small><b>${esc(stay.encounterId)}</b></div><div><small>Établissement</small><b>${esc(stay.hospitalId)}</b></div><div><small>Médecin</small><b>${esc(stay.doctorInpe)}</b></div><div><small>Statut du séjour</small><b>${esc(stay.status)}</b></div></div>` : `<div class="d-empty" role="status">${esc(contextError)}</div>`}</section>
        <section class="d-card"><div class="d-card-title"><div><h2>Progression de la sortie</h2><p>Préparez les éléments médicaux nécessaires à la sortie.</p></div><strong>${p === null ? "Non disponible" : `${p}% complété`}</strong></div><div class="d-steps">${["REPORT","PRESCRIPTION","INSTRUCTIONS","MEDICAL_DECISION"].map((type, i) => { const step = (data.steps || []).find(s => s.stepType === type); const status = step ? step.status : null; const check = lookup(type); return `<article class="d-step"><span class="d-stat-icon ${status === "COMPLETED" ? "green" : "teal"}">${icon(["clipboard","check","clipboard","check"][i])}</span><div><h3>${stepLabels[type]}</h3><p>${descriptions[type]}</p>${check && ["INCONSISTENT","UNAVAILABLE","MISSING"].includes(check.result) ? `<p class="d-check-error">${esc(check.reason || "Vérification impossible")}</p>` : ""}<span class="d-badge ${(status === "COMPLETED" || status === "NOT_APPLICABLE") ? "green" : "grey"}">${status === "COMPLETED" ? "Terminé" : status === "NOT_APPLICABLE" ? "Non applicable" : status === "PENDING" ? ((type === "PRESCRIPTION" && prescriptionInfo?.draftExists) || (type === "INSTRUCTIONS" && instructionsInfo?.draftExists) ? "Brouillon" : "À compléter") : "Non disponible"}</span></div>${type === "REPORT" ? `<button class="d-outline" data-action="report" data-id="${esc(id)}">${status === "COMPLETED" ? "Consulter" : reportInfo?.draftExists ? "Continuer" : "Préparer"}</button>` : type === "PRESCRIPTION" ? `<button class="d-outline" data-action="prescription" data-id="${esc(id)}">${status === "COMPLETED" || status === "NOT_APPLICABLE" ? "Consulter" : prescriptionInfo?.draftExists ? "Continuer" : "Préparer"}</button>` : type === "INSTRUCTIONS" ? `<button class="d-outline" data-action="instructions" data-id="${esc(id)}">${status === "COMPLETED" ? "Consulter" : instructionsInfo?.draftExists ? "Continuer" : "Préparer"}</button>` : `<button class="d-outline" data-action="decision" data-id="${esc(id)}" ${checklist?.readyForMedicalDecision || status === "COMPLETED" ? "" : "disabled"}>${status === "COMPLETED" ? "Consulter" : "Décision médicale"}</button>`}</article>`; }).join("")}</div></section>${checklist ? `<section class="d-card d-readiness"><div class="d-card-title"><h2>Préparation à la décision médicale</h2></div><div class="d-readiness-body">${w.medicalValidatedAt ? `Sortie médicalement validée le ${esc(date(w.medicalValidatedAt))}. ${w.status === "WAITING_DEPARTURE" ? "Dossier disponible pour la finalisation administrative." : w.status === "COMPLETED" ? "Départ confirmé administrativement." : "Suivi administratif en cours."}` : checklist.readyForMedicalDecision ? "Tous les prérequis médicaux sont satisfaits. Le dossier est prêt pour la décision médicale." : `<p>${checklist.blocked ? "Des blocages nécessitent votre attention." : "Éléments restant à préparer :"}</p><ul>${checklist.blockingReasons.map(r => `<li>${esc(r.message)} ${["REPORT","PRESCRIPTION","INSTRUCTIONS"].includes(r.stepType) ? `<button class="d-link" data-action="${r.stepType.toLowerCase()}" data-id="${esc(id)}">Ouvrir</button>` : ""}</li>`).join("")}</ul>`}</div></section>` : `<section class="d-alert" role="alert">Checklist indisponible : la préparation à la décision ne peut pas être vérifiée. <button data-action="detail" data-id="${esc(id)}">Réessayer</button></section>`}<div class="d-actions"><button class="d-outline" data-action="list">Retour à la liste</button><button class="d-primary" data-action="decision" data-id="${esc(id)}" ${checklist?.readyForMedicalDecision ? "" : "disabled"}>Valider la sortie médicale</button></div>`);
    } catch { shell('<div class="d-alert" role="alert">Sortie introuvable ou accès refusé. <button data-action="list">Retour aux sorties</button></div>'); }
  }
  const reportFields = [
    ["admissionReason", "Motif d’hospitalisation", true], ["mainDiagnosis", "Diagnostic principal", true],
    ["associatedDiagnoses", "Diagnostics associés", false], ["examinations", "Examens et résultats significatifs", false],
    ["treatments", "Traitements et actes réalisés", false], ["clinicalEvolution", "Évolution clinique", true],
    ["dischargeCondition", "État clinique à la sortie", true], ["conclusion", "Conclusion médicale", true]
  ];
  async function reportView(id) {
    shell('<div class="d-loading" role="status">Chargement du compte rendu…</div>');
    try {
      const report = await api.getReport(id), patient = report.context.patient, stay = report.context.encounter;
      const content = report.content || {};
      shell(`<button class="d-link" data-action="report-back">← Retour à la préparation</button><div class="d-heading"><div><div class="d-eyebrow">SMART HOSPITAL DISCHARGE</div><h1>Compte rendu de sortie</h1><p>Séjour ${esc(stay.encounterId)}</p></div><span class="d-badge ${report.completed ? 'green' : 'grey'}">${report.completed ? 'Terminé' : report.draftExists ? 'Brouillon enregistré' : 'Nouveau'}</span></div>
        <section class="d-card d-summary"><div class="d-card-title"><h2>Patient et hospitalisation</h2></div><div class="d-facts"><div><small>Patient</small><b>${esc(patient.firstName)} ${esc(patient.lastName)}</b></div><div><small>INS</small><b>${esc(patient.patientIns)}</b></div><div><small>Séjour</small><b>${esc(stay.encounterId)}</b></div><div><small>Établissement</small><b>${esc(stay.hospitalId)}</b></div><div><small>Service</small><b>${esc(stay.department || 'Non renseigné')}</b></div><div><small>Admission</small><b>${esc(date(stay.admissionDate))}</b></div><div><small>Médecin</small><b>${esc(stay.doctorInpe)}</b></div><div><small>Statut du séjour</small><b>${esc(stay.status)}</b></div></div></section>
        <section class="d-card d-report"><div class="d-card-title"><div><h2>Synthèse médicale</h2><p>Les champs marqués * sont obligatoires pour terminer.</p></div></div><form id="d-report-form">${reportFields.map(([key,label,required]) => `<label for="d-report-${key}">${esc(label)}${required ? ' *' : ''}</label><textarea id="d-report-${key}" name="${key}" maxlength="10000" rows="3" ${required ? 'aria-required="true"' : ''} ${report.editable ? '' : 'disabled'}>${esc(content[key] || '')}</textarea>`).join('')}<p class="d-report-message" role="status" aria-live="polite"></p><div class="d-actions"><button type="button" class="d-outline" data-action="report-back">Retour</button>${report.editable ? '<button type="button" class="d-outline" data-action="report-save">Enregistrer le brouillon</button><button type="button" class="d-primary" data-action="report-complete">Terminer le compte rendu</button>' : ''}</div></form></section>`);
      reportDirty = false;
      root.querySelector('#d-report-form').addEventListener('input', () => { reportDirty = true; });
    } catch (error) { shell(`<div class="d-alert" role="alert">${esc(error.message || 'Compte rendu indisponible.')} <button data-action="report-back">Retour</button></div>`); }
  }
  async function saveReport(complete) {
    if (busy) return;
    const form = root.querySelector('#d-report-form'), message = root.querySelector('.d-report-message');
    const content = Object.fromEntries(reportFields.map(([key]) => [key, form.elements[key].value]));
    if (complete && reportFields.some(([key,,required]) => required && !content[key].trim())) { message.textContent = 'Renseignez tous les champs obligatoires avant de terminer.'; return; }
    busy = true; form.querySelectorAll('button').forEach(x => x.disabled = true); message.textContent = 'Enregistrement…';
    try { await api.saveReport(selected, content); reportDirty = false; if (complete) { await api.completeReport(selected); await detail(selected); } else { message.textContent = 'Brouillon enregistré.'; } }
    catch (error) { message.textContent = error.message || 'Enregistrement impossible.'; }
    finally { busy = false; if (form.isConnected) form.querySelectorAll('button').forEach(x => x.disabled = false); }
  }
  const medicationFields = [["medicationName","Médicament",true],["medicationCode","Code fourni par G4",false],["dosage","Dosage",true],["pharmaceuticalForm","Forme pharmaceutique",false],["dose","Quantité par prise",true],["frequency","Fréquence",true],["route","Voie",true],["duration","Durée ou poursuite",true],["quantity","Quantité à délivrer",false],["instructions","Instructions complémentaires",false]];
  function medicationHtml(m = {}, editable = true) { return `<div class="d-medication" data-medication data-id="${esc(m.id || crypto.randomUUID())}"><div class="d-medication-grid">${medicationFields.map(([key,label,required]) => `<label>${esc(label)}${required ? ' *' : ''}<input name="${key}" maxlength="${key === 'instructions' ? 2000 : 255}" value="${esc(m[key] || '')}" ${required ? 'aria-required="true"' : ''} ${editable ? '' : 'disabled'}></label>`).join('')}</div>${editable ? '<button type="button" class="d-outline" data-action="medication-remove">Supprimer le médicament</button>' : ''}</div>`; }
  let prescriptionHasSavedMedications = false;
  async function prescriptionView(id) {
    shell('<div class="d-loading" role="status">Chargement de l’ordonnance…</div>');
    try {
      const data = await api.getPrescription(id), patient = data.context.patient, stay = data.context.encounter, c=data.content || {}, meds=c.medications || [];
      prescriptionHasSavedMedications=meds.length>0;
      shell(`<button class="d-link" data-action="prescription-back">← Retour à la préparation</button><div class="d-heading"><div><div class="d-eyebrow">SMART HOSPITAL DISCHARGE</div><h1>Ordonnance de sortie</h1><p>Séjour ${esc(stay.encounterId)}</p></div><span class="d-badge ${data.status === 'PENDING' ? 'grey' : 'green'}">${data.status === 'COMPLETED' ? 'Terminée' : data.status === 'NOT_APPLICABLE' ? 'Non applicable' : data.draftExists ? 'Brouillon' : 'Nouveau'}</span></div>
        <section class="d-card d-summary"><div class="d-card-title"><h2>Patient et hospitalisation</h2></div><div class="d-facts"><div><small>Patient</small><b>${esc(patient.firstName)} ${esc(patient.lastName)}</b></div><div><small>INS</small><b>${esc(patient.patientIns)}</b></div><div><small>Séjour</small><b>${esc(stay.encounterId)}</b></div><div><small>Établissement</small><b>${esc(stay.hospitalId)}</b></div><div><small>Service</small><b>${esc(stay.department || 'Non renseigné')}</b></div><div><small>Admission</small><b>${esc(date(stay.admissionDate))}</b></div><div><small>Médecin</small><b>${esc(stay.doctorInpe)}</b></div></div></section>
        <section class="d-card d-report"><div class="d-card-title"><div><h2>Prescription de sortie</h2><p>Les traitements ci-dessous sont fournis à titre de référence et ne sont pas repris automatiquement.</p></div></div><form id="d-prescription-form"><div>Traitements de référence : ${data.referenceTreatments?.length ? data.referenceTreatments.map(esc).join(', ') : 'Aucun disponible'}</div><label><input type="radio" name="required" value="yes" ${c.prescriptionRequired !== false ? 'checked' : ''} ${data.editable ? '' : 'disabled'}> Une ordonnance est nécessaire</label><label><input type="radio" name="required" value="no" ${c.prescriptionRequired === false ? 'checked' : ''} ${data.editable ? '' : 'disabled'}> Aucune ordonnance nécessaire</label><div id="d-prescription-meds" ${c.prescriptionRequired === false ? 'hidden' : ''}><div id="d-medications">${meds.map(m=>medicationHtml(m,data.editable)).join('')}</div>${data.editable ? '<button type="button" class="d-outline" data-action="medication-add">Ajouter un médicament</button>' : ''}<label for="d-general">Instructions générales</label><textarea id="d-general" maxlength="4000" ${data.editable ? '' : 'disabled'}>${esc(c.generalInstructions || '')}</textarea></div><div id="d-prescription-none" ${c.prescriptionRequired === false ? '' : 'hidden'}><label for="d-justification">Justification médicale *</label><textarea id="d-justification" maxlength="4000" ${data.editable ? '' : 'disabled'}>${esc(c.justification || '')}</textarea></div><p class="d-report-message" role="status" aria-live="polite"></p><div class="d-actions"><button type="button" class="d-outline" data-action="prescription-back">Retour</button>${data.editable ? '<button type="button" class="d-outline" data-action="prescription-save">Enregistrer le brouillon</button><button type="button" class="d-primary" data-action="prescription-complete">Terminer l’ordonnance</button><button type="button" class="d-primary" data-action="prescription-none">Confirmer l’absence d’ordonnance</button>' : ''}</div></form></section>`);
      reportDirty=false; const form=root.querySelector('#d-prescription-form');
      function toggle(){const none=form.elements.required.value==='no'; form.querySelector('#d-prescription-meds').hidden=none; form.querySelector('#d-prescription-none').hidden=!none; form.querySelector('[data-action=prescription-save]')?.toggleAttribute('hidden',none); form.querySelector('[data-action=prescription-complete]')?.toggleAttribute('hidden',none); form.querySelector('[data-action=prescription-none]')?.toggleAttribute('hidden',!none);}
      form.addEventListener('change',()=>{reportDirty=true;toggle()}); form.addEventListener('input',()=>{reportDirty=true}); toggle();
    } catch(error) { shell(`<div class="d-alert" role="alert">${esc(error.message || 'Ordonnance indisponible.')} <button data-action="prescription-back">Retour</button></div>`); }
  }
  async function savePrescription(action) {
    if (busy) return; const form=root.querySelector('#d-prescription-form'), msg=form.querySelector('.d-report-message');
    const medications=[...form.querySelectorAll('[data-medication]')].map(el=>Object.fromEntries([['id',el.dataset.id],...medicationFields.map(([key])=>[key,el.querySelector('[name='+key+']').value])]));
    const content={prescriptionRequired:true, medications, generalInstructions:form.querySelector('#d-general').value, justification:null};
    if(action==='complete' && (!medications.length || medications.some(m=>medicationFields.some(([key,,required])=>required && !m[key].trim())))) {msg.textContent='Ajoutez au moins un médicament et remplissez ses champs obligatoires.';return;}
    const justification=form.querySelector('#d-justification').value;
    if(action==='none' && !justification.trim()) {msg.textContent='Une justification médicale est obligatoire.';return;}
    let confirmReplacement=false;
    if(action==='none' && (medications.length || prescriptionHasSavedMedications)) {if(!window.confirm('Remplacer l’ordonnance et ses médicaments par cette décision ?')) return;confirmReplacement=true;}
    busy=true; form.querySelectorAll('button').forEach(x=>x.disabled=true);msg.textContent='Enregistrement…';
    try { if(action==='none') {await api.prescriptionNotApplicable(selected,justification,confirmReplacement);reportDirty=false;await detail(selected);} else {await api.savePrescription(selected,content);reportDirty=false;if(action==='complete'){await api.completePrescription(selected);await detail(selected);}else {prescriptionHasSavedMedications=medications.length>0;msg.textContent='Brouillon enregistré.';}} }
    catch(error){msg.textContent=error.message || 'Enregistrement impossible.';} finally {busy=false;if(form.isConnected)form.querySelectorAll('button').forEach(x=>x.disabled=false);}
  }
  const instructionsFields = [
    ["generalRecommendations","Consignes générales après hospitalisation",true],
    ["activityRecommendations","Activité physique et repos",false],
    ["dietaryRecommendations","Alimentation et hygiène de vie",false],
    ["homeCare","Soins à domicile",false],["precautions","Précautions particulières",false],
    ["warningSigns","Signes nécessitant une attention médicale",true],
    ["complicationAction","Conduite à tenir en cas de complication",true],
    ["followUpDepartment","Spécialité ou service concerné",true],
    ["followUpProvider","Professionnel ou structure de suivi",false],
    ["followUpInstructions","Délai ou modalités de suivi",false],
    ["followUpExaminations","Examens de contrôle éventuels",false],
    ["additionalInstructions","Instructions complémentaires",false],
    ["noFollowUpJustification","Justification médicale",true]
  ];
  function instructionField(c,key,editable) { const [,label,required]=instructionsFields.find(x=>x[0]===key); return `<label for="d-instr-${key}">${esc(label)}${required ? ' *' : ''}</label><textarea id="d-instr-${key}" name="${key}" maxlength="${key==='followUpDepartment'||key==='followUpProvider'?1000:10000}" rows="3" ${required ? 'aria-required="true"' : ''} ${editable?'':'disabled'}>${esc(c[key] || '')}</textarea>`; }
  async function instructionsView(id) {
    shell('<div class="d-loading" role="status">Chargement des consignes…</div>');
    try {
      const data=await api.getInstructions(id), patient=data.context.patient, stay=data.context.encounter, c=data.content || {}, e=data.editable;
      shell(`<button class="d-link" data-action="instructions-back">← Retour à la préparation</button><div class="d-heading"><div><div class="d-eyebrow">SMART HOSPITAL DISCHARGE</div><h1>Consignes de sortie</h1><p>Séjour ${esc(stay.encounterId)}</p></div><span class="d-badge ${data.completed?'green':'grey'}">${data.completed?'Terminé':data.draftExists?'Brouillon enregistré':'Nouveau'}</span></div>
      <section class="d-card d-summary"><div class="d-card-title"><h2>Patient et hospitalisation</h2></div><div class="d-facts"><div><small>Patient</small><b>${esc(patient.firstName)} ${esc(patient.lastName)}</b></div><div><small>INS</small><b>${esc(patient.patientIns)}</b></div><div><small>Séjour</small><b>${esc(stay.encounterId)}</b></div><div><small>Établissement</small><b>${esc(stay.hospitalId)}</b></div><div><small>Service</small><b>${esc(stay.department || 'Non renseigné')}</b></div><div><small>Admission</small><b>${esc(date(stay.admissionDate))}</b></div><div><small>Médecin</small><b>${esc(stay.doctorInpe)}</b></div></div></section>
      <section class="d-card d-report"><div class="d-card-title"><div><h2>Recommandations après la sortie</h2><p>Les champs marqués * sont obligatoires pour terminer.</p></div></div><form id="d-instructions-form">${instructionsFields.slice(0,5).map(([key])=>instructionField(c,key,e)).join('')}<h2>Signes d’alerte</h2>${instructionsFields.slice(5,7).map(([key])=>instructionField(c,key,e)).join('')}<h2>Suivi médical</h2><p>La date indicative ne constitue pas une réservation de rendez-vous.</p><label><input type="radio" name="followUpRequired" value="yes" ${c.followUpRequired===true?'checked':''} ${e?'':'disabled'}> Un suivi médical spécifique est nécessaire</label><label><input type="radio" name="followUpRequired" value="no" ${c.followUpRequired===false?'checked':''} ${e?'':'disabled'}> Aucun suivi spécifique n’est nécessaire</label><div id="d-followup-yes" ${c.followUpRequired===true?'':'hidden'}>${instructionField(c,'followUpDepartment',e)}${instructionField(c,'followUpProvider',e)}<label for="d-followup-date">Date indicative du contrôle</label><input type="date" id="d-followup-date" name="followUpDate" value="${esc(c.followUpDate || '')}" ${e?'':'disabled'}>${['followUpInstructions','followUpExaminations','additionalInstructions'].map(key=>instructionField(c,key,e)).join('')}<p>Renseignez une date indicative ou des modalités de suivi.</p></div><div id="d-followup-no" ${c.followUpRequired===false?'':'hidden'}>${instructionField(c,'noFollowUpJustification',e)}</div><p class="d-report-message" role="status" aria-live="polite"></p><div class="d-actions"><button type="button" class="d-outline" data-action="instructions-back">Retour</button>${e?'<button type="button" class="d-outline" data-action="instructions-save">Enregistrer le brouillon</button><button type="button" class="d-primary" data-action="instructions-complete">Terminer les consignes</button>':''}</div></form></section>`);
      reportDirty=false; const form=root.querySelector('#d-instructions-form');
      const toggle=()=>{const value=form.elements.followUpRequired.value;form.querySelector('#d-followup-yes').hidden=value!=='yes';form.querySelector('#d-followup-no').hidden=value!=='no';};
      form.addEventListener('change',()=>{reportDirty=true;toggle()});form.addEventListener('input',()=>{reportDirty=true});toggle();
    } catch(error) { shell(`<div class="d-alert" role="alert">${esc(error.message || 'Consignes indisponibles.')} <button data-action="instructions-back">Retour</button></div>`); }
  }
  async function saveInstructions(complete) {
    if(busy)return;const form=root.querySelector('#d-instructions-form'), message=form.querySelector('.d-report-message');
    const content=Object.fromEntries(instructionsFields.map(([key])=>[key,form.elements[key].value]));
    const choice=form.elements.followUpRequired.value;content.followUpRequired=choice==='yes'?true:choice==='no'?false:null;
    content.followUpDate=form.elements.followUpDate.value || null;
    if(content.followUpRequired===false) { for(const key of ['followUpDepartment','followUpProvider','followUpInstructions','followUpExaminations','additionalInstructions']) content[key]=''; content.followUpDate=null; }
    if(content.followUpRequired===true) content.noFollowUpJustification='';
    if(complete && (!content.generalRecommendations.trim() || !content.warningSigns.trim() || !content.complicationAction.trim() || content.followUpRequired===null || (content.followUpRequired && (!content.followUpDepartment.trim() || (!content.followUpDate && !content.followUpInstructions.trim()))) || (!content.followUpRequired && !content.noFollowUpJustification.trim()))) {message.textContent='Renseignez les champs obligatoires et les modalités de suivi.';return;}
    busy=true;form.querySelectorAll('button').forEach(x=>x.disabled=true);message.textContent='Enregistrement…';
    try {await api.saveInstructions(selected,content);reportDirty=false;if(complete){await api.completeInstructions(selected);await detail(selected);}else message.textContent='Brouillon enregistré.';}
    catch(error){message.textContent=error.message || 'Enregistrement impossible.';}finally{busy=false;if(form.isConnected)form.querySelectorAll('button').forEach(x=>x.disabled=false);}
  }
  async function decisionView(id) {
    shell('<div class="d-loading" role="status">Chargement de la décision médicale…</div>');
    try {
      const data=await api.getDischargeById(id), context=await api.getDischargeContext(id), check=await api.getChecklist(id), w=data.workflow;
      const validated=Boolean(w.medicalValidatedAt), decision=validated?await api.getDecision(id):null;
      const patient=context.patient, stay=context.encounter;
      shell(`<button class="d-link" data-action="decision-back">← Retour à la préparation</button><div class="d-heading"><div><div class="d-eyebrow">SMART HOSPITAL DISCHARGE</div><h1>Décision médicale</h1><p>Séjour ${esc(stay.encounterId)}</p></div><span class="d-badge ${validated?'green':'grey'}">${validated?'Terminée':'À confirmer'}</span></div>
        <section class="d-card d-summary"><div class="d-card-title"><h2>Patient et hospitalisation</h2></div><div class="d-facts"><div><small>Patient</small><b>${esc(patient.firstName)} ${esc(patient.lastName)}</b></div><div><small>INS</small><b>${esc(patient.patientIns)}</b></div><div><small>Établissement</small><b>${esc(stay.hospitalId)}</b></div><div><small>Séjour</small><b>${esc(stay.encounterId)}</b></div><div><small>Médecin</small><b>${esc(stay.doctorInpe)}</b></div></div></section>
        <section class="d-card d-report"><div class="d-card-title"><div><h2>Synthèse et confirmation</h2><p>La checklist ne remplace pas votre jugement clinique.</p></div></div><form id="d-decision-form"><ul>${check.prerequisites.filter(p=>p.stepType!=='MEDICAL_DECISION').map(p=>`<li>${esc(p.label)} : ${p.satisfied?'vérifié':esc(p.reason || 'non vérifié')} <button type="button" class="d-link" data-action="${p.stepType.toLowerCase()}" data-id="${esc(id)}">Consulter</button></li>`).join('')}</ul>${(api.mode==='local'||api.mode==='mock')?'<p>Validation locale simulée : aucune publication officielle dans le DPI G4.</p>':''}<p>La validation verrouille les documents médicaux et transmet le dossier à la réception pour la facturation et la confirmation du départ.</p><label for="d-decision-observations">Observations complémentaires facultatives</label><textarea id="d-decision-observations" maxlength="10000" ${validated?'disabled':''}>${esc(decision?.observations || '')}</textarea>${validated?`<p>Validée le ${esc(date(w.medicalValidatedAt))} par ${esc(decision.completedBy)}. Le départ physique reste une opération administrative.</p>`:`<label><input type="checkbox" id="d-decision-confirm"> Je confirme avoir vérifié les documents médicaux et autorise médicalement la sortie du patient.</label>`}<p class="d-report-message" role="status" aria-live="polite"></p><div class="d-actions"><button type="button" class="d-outline" data-action="decision-back">${validated?'Retour':'Annuler'}</button>${validated?'':`<button type="button" class="d-primary" data-action="decision-submit" ${check.readyForMedicalDecision?'':'disabled'}>Valider la sortie médicale</button>`}</div></form></section>`);
      if(!validated && !check.readyForMedicalDecision) root.querySelector('.d-report-message').textContent='Les prérequis ne sont plus satisfaits. Revenez à la checklist.';
    } catch(error) { shell(`<div class="d-alert" role="alert">${esc(error.message || 'Décision médicale indisponible.')} <button data-action="decision-back">Retour à la checklist</button></div>`); }
  }
  async function submitDecision() {
    if(busy)return;const form=root.querySelector('#d-decision-form'),message=form.querySelector('.d-report-message');
    if(!form.querySelector('#d-decision-confirm').checked){message.textContent='La confirmation médicale est obligatoire.';return;}
    busy=true;form.querySelectorAll('button').forEach(x=>x.disabled=true);message.textContent='Validation en cours…';
    try {await api.validateDischarge(selected,true,form.querySelector('#d-decision-observations').value);await detail(selected);}
    catch(error){message.textContent=error.message || 'Validation impossible ; revenez à la checklist.';}
    finally{busy=false;if(form.isConnected)form.querySelectorAll('button').forEach(x=>x.disabled=false);}
  }
  let modalTrigger = null;
  function closeModal() { root.querySelector('.d-overlay')?.remove(); if (modalTrigger?.isConnected) modalTrigger.focus(); modalTrigger = null; }
  function modal() {
    modalTrigger = document.activeElement;
    root.insertAdjacentHTML("beforeend", `<div class="d-overlay"><div class="d-modal" role="dialog" aria-modal="true" aria-labelledby="d-modal-title"><div class="d-modal-head"><h2 id="d-modal-title">Préparer une sortie</h2><button data-action="close-modal" aria-label="Fermer">×</button></div><p>Sélectionnez un séjour hospitalier actif.</p><p class="d-demo-note">Séjours fictifs · aucune donnée clinique réelle</p><label for="d-encounter">Séjour</label><select id="d-encounter" aria-describedby="d-encounter-error"><option value="">Sélectionner un séjour</option><option value="ENC-001">ENC-001 · Hospitalisation active</option>${demo() ? '<option value="ENC-TNG-2025-0842">Sara El Idrissi · sortie déjà créée</option>' : ""}</select><p id="d-encounter-error" class="d-error" role="alert"></p><div class="d-actions"><button class="d-outline" data-action="close-modal">Annuler</button><button class="d-primary" data-action="submit-create">Préparer la sortie</button></div></div></div>`);
    root.querySelector("#d-encounter").focus();
  }
  async function create() {
    const value = root.querySelector("#d-encounter").value, error = root.querySelector(".d-error"), button = root.querySelector('[data-action="submit-create"]');
    if (!value) { error.textContent = "Sélectionnez un séjour."; return; }
    if (busy) return; busy = true; button.disabled = true; button.textContent = "Création…";
    try { const result = await api.createDischarge(value); await detail(result.workflow.id); }
    catch (e) { error.textContent = e.message === "ALREADY_EXISTS" || e.status === 409 ? "Une sortie existe déjà pour ce séjour." : e.status === 403 ? "Vous n’êtes pas autorisé à préparer cette sortie." : "Création impossible. Vérifiez vos droits ou la disponibilité du service."; button.disabled = false; button.textContent = "Préparer la sortie"; }
    finally { busy = false; }
  }
  root.addEventListener("click", event => {
    const button = event.target.closest("[data-action]"); if (!button || button.disabled) return;
    const action = button.dataset.action;
    if (reportDirty && ["list", "report-back", "prescription-back", "instructions-back", "logout", "patients", "exchange"].includes(action) && !window.confirm("Des modifications ne sont pas enregistrées. Quitter cette page ?")) return;
    if (reportDirty && ["list", "report-back", "prescription-back", "instructions-back", "logout", "patients", "exchange"].includes(action)) reportDirty = false;
    if (action === "decision") decisionView(button.dataset.id); else if (action === "decision-back") detail(selected); else if (action === "decision-submit") submitDecision(); else if (action === "instructions") instructionsView(button.dataset.id); else if (action === "instructions-back") detail(selected); else if (action === "instructions-save") saveInstructions(false); else if (action === "instructions-complete") saveInstructions(true); else if (action === "prescription") prescriptionView(button.dataset.id); else if (action === "prescription-back") detail(selected); else if (action === "medication-add") { root.querySelector("#d-medications").insertAdjacentHTML("beforeend",medicationHtml()); reportDirty=true; } else if (action === "medication-remove") { button.closest("[data-medication]").remove(); reportDirty=true; } else if (action === "prescription-save") savePrescription("save"); else if (action === "prescription-complete") savePrescription("complete"); else if (action === "prescription-none") savePrescription("none"); else if (action === "report") reportView(button.dataset.id); else if (action === "report-back") detail(selected); else if (action === "report-save") saveReport(false); else if (action === "report-complete") saveReport(true);
    else if (action === "list") loadList(); else if (action === "filter") { filter = button.dataset.filter; filters.page=0; loadList(); }
    else if (action === "previous" || action === "next") { filters.page += action === "next" ? 1 : -1; loadList(); }
    else if (action === "reset-filters") { filters={query:'',searchBy:'all',department:'',from:'',to:'',direction:'desc',page:0,size:20}; filter='all'; loadList(); }
    else if (action === "detail") detail(button.dataset.id); else if (action === "create") modal();
    else if (action === "close-modal") closeModal(); else if (action === "submit-create") create();
    else if (action === "logout") bridge.logout(); else if (action === "patients") { close(); bridge.openPatients(); document.querySelector('#search-form input')?.focus(); }
    else if (action === "exchange") { close(); bridge.openExchange(); }
  });
  root.addEventListener('submit', event => {
    if (event.target.id !== 'd-tracking-filters') return;
    event.preventDefault(); const form=new FormData(event.target);
    for (const key of ['query','searchBy','department','from','to','direction']) filters[key]=String(form.get(key) || '').trim();
    const end=event.target.elements.to;
    end.setCustomValidity(filters.from && filters.to && filters.from>filters.to ? 'La fin de période doit suivre le début.' : '');
    if (!event.target.reportValidity()) return;
    filters.page=0; loadList();
  });
  root.addEventListener('input', event => { if (event.target.form?.id === 'd-tracking-filters' && ['from','to'].includes(event.target.name)) event.target.form.elements.to.setCustomValidity(''); });
  root.addEventListener('keydown', event => {
    const dialog = root.querySelector('.d-modal'); if (!dialog) return;
    if (event.key === 'Escape') { event.preventDefault(); closeModal(); return; }
    if (event.key !== 'Tab') return;
    const focusable = [...dialog.querySelectorAll('button:not(:disabled), select:not(:disabled), input:not(:disabled), textarea:not(:disabled), a[href]')].filter(element => !element.hidden);
    if (!focusable.length) return;
    if (event.shiftKey && document.activeElement === focusable[0]) { event.preventDefault(); focusable[focusable.length - 1].focus(); }
    else if (!event.shiftKey && document.activeElement === focusable[focusable.length - 1]) { event.preventDefault(); focusable[0].focus(); }
  });
  function close() { sharedHeader.querySelector(".d-top")?.remove(); sharedShell.prepend(sharedHeader); root.hidden = true; root.innerHTML = ""; document.body.classList.remove("d-active"); if (location.hash.startsWith("#/doctor/discharges")) history.replaceState(null, "", location.pathname + location.search); }
  window.G5Discharge = {
    open(context) { bridge = context; const requested = new URLSearchParams(location.search).get("dischargeMode"); const localDemo = context.demoOnly === true && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname); const mode = localDemo && requested === "mock" ? "mock" : localDemo && requested === "local" ? "local" : "api"; if (!api || api.mode !== mode) api = window.G5DischargeApi.createApi(mode, bridge.request); root.hidden = false; document.body.classList.add("d-active"); filter = "all"; const match = location.hash.match(/^#\/doctor\/discharges\/(\d+)$/); if (match) detail(match[1]); else loadList(); },
    createPrepareButton(encounterId, context) {
      const wrapper = document.createElement("span"), button = document.createElement("button"), message = document.createElement("span");
      button.type = "button"; button.textContent = "Préparer la sortie"; message.setAttribute("role", "status");
      button.addEventListener("click", async () => {
        if (button.disabled) return; button.disabled = true; message.textContent = "Création…";
        try {
          bridge = context; const mode = context.demoOnly === true && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname) && new URLSearchParams(location.search).get("dischargeMode") === "mock" ? "mock" : "api";
          if (!api || api.mode !== mode) api = window.G5DischargeApi.createApi(mode, context.request);
          const result = await api.createDischarge(encounterId); root.hidden = false; document.body.classList.add("d-active"); message.textContent = ""; await detail(result.workflow.id);
        } catch (error) { message.textContent = error.message === "ALREADY_EXISTS" || error.status === 409 ? "Une sortie existe déjà pour ce séjour." : "Création impossible. Vérifiez vos droits ou la disponibilité du service."; }
        finally { button.disabled = false; }
      });
      wrapper.append(button, message); return wrapper;
    },
    closeAndReset() { close(); api = null; rows = []; bridge = null; selected = null; }
  };
})();
