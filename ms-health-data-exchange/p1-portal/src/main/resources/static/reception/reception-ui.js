(function () {
  "use strict";

  const API_BASE = "/api/reception";
  let bridge = null;
  let currentSection = "dashboard";

  const LABELS = {
    PREPARING: "En préparation médicale",
    WAITING_MEDICAL_VALIDATION: "Attente validation médecin",
    WAITING_DEPARTURE: "Prêt pour départ",
    WAITING_G4_SYNC: "Attente synchro DPI",
    COMPLETED: "Sortie finalisée",
    CANCELLED: "Annulé",
    NOT_CREATED: "Non générée",
    GENERATED: "Facture générée",
    FAILED: "Erreur",
    PENDING: "En attente",
    NOT_APPLICABLE: "Non applicable",
    REPORT: "Compte rendu médical",
    PRESCRIPTION: "Ordonnance de sortie",
    MEDICAL_DECISION: "Décision médicale",
    INSTRUCTIONS: "Consignes au patient",
    AMB: "Consultation",
    IMP: "Hospitalisation",
    EMER: "Urgence",
    "in-progress": "En cours",
    finished: "Terminée",
    planned: "Planifiée",
    arrived: "Arrivée",
    cancelled: "Annulée",
    LOCAL_ADAPTER: "Données locales",
    G4_FHIR_API: "DPI connecté"
  };

  const SECTION_META = {
    dashboard: {
      eyebrow: "ESPACE RÉCEPTIONNISTE · TABLEAU DE BORD",
      title: "Tableau de bord accueil",
      subtitle: "Vue d’ensemble des sorties hospitalières et de la facturation"
    },
    patients: {
      eyebrow: "ESPACE RÉCEPTIONNISTE · IDENTITÉ",
      title: "Recherche patient",
      subtitle: "Vérification administrative par INS et historique des séjours"
    },
    "new-encounter": {
      eyebrow: "ESPACE RÉCEPTIONNISTE · ADMISSION",
      title: "Nouvelle prise en charge",
      subtitle: "Enregistrer une consultation ou une hospitalisation pour un patient"
    },
    discharges: {
      eyebrow: "ESPACE RÉCEPTIONNISTE · SORTIES",
      title: "Sorties à finaliser",
      subtitle: "Dossiers validés médicalement, facturation et confirmation du départ"
    },
    invoices: {
      eyebrow: "ESPACE RÉCEPTIONNISTE · FACTURATION",
      title: "Facturation & PDF",
      subtitle: "Génération des factures de sortie et téléchargement PDF"
    }
  };

  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[c]);

  const labelOf = key => LABELS[key] || key || "-";

  function badge(status, isStep = false) {
    let text = labelOf(status);
    if (isStep) {
      if (status === "COMPLETED") text = "Validé";
      else if (status === "NOT_APPLICABLE") text = "Non applicable";
      else text = "En attente";
    }
    if (status === "COMPLETED" || status === "GENERATED" || status === "NOT_APPLICABLE" || status === "finished") {
      return `<span class="rec-badge rec-badge-mint">${esc(text)}</span>`;
    }
    if (status === "WAITING_DEPARTURE" || status === "WAITING_G4_SYNC" || status === "in-progress") {
      return `<span class="rec-badge rec-badge-warn">${esc(text)}</span>`;
    }
    return `<span class="rec-badge rec-badge-slate">${esc(text)}</span>`;
  }

  function root() {
    return document.querySelector("#reception-view");
  }

  function showToast(message, isError = false) {
    const el = root()?.querySelector("#rec-toast");
    if (!el) return;
    el.textContent = message;
    el.className = `notice ${isError ? "error" : ""}`;
    el.classList.remove("hidden");
    window.setTimeout(() => el.classList.add("hidden"), 5000);
  }

  async function api(path, options = {}) {
    if (!bridge) throw new Error("Session non initialisée.");
    const headers = new Headers(options.headers || {});
    if (bridge.getToken()) headers.set("Authorization", `Bearer ${bridge.getToken()}`);
    if (bridge.getHospitalId()) headers.set("X-Active-Hospital-Id", bridge.getHospitalId());
    if (options.body) headers.set("Content-Type", "application/json");
    const response = await fetch(`${API_BASE}${path}`, { ...options, headers });
    if (response.status === 401) {
      bridge.logout("Votre session a expiré. Veuillez vous reconnecter.");
      throw new Error("Session expirée.");
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 502) {
        throw new Error(data.message || data.detail || "Le service des sorties hospitalières (port 8014) est indisponible. Vérifiez qu’il est démarré.");
      }
      throw new Error(data.message || data.detail || data.error || `Erreur HTTP ${response.status}`);
    }
    return data;
  }

  async function openPdf(path) {
    try {
      const headers = new Headers();
      if (bridge.getToken()) headers.set("Authorization", `Bearer ${bridge.getToken()}`);
      if (bridge.getHospitalId()) headers.set("X-Active-Hospital-Id", bridge.getHospitalId());
      const res = await fetch(`${API_BASE}${path}`, { headers });
      if (!res.ok) throw new Error(`Impossible de télécharger le PDF (${res.status}).`);
      const disposition = res.headers?.get("Content-Disposition") || "";
      const fileMatch = disposition.match(/filename="?([^";]+)"?/i);
      const fileName = fileMatch ? fileMatch[1] : "facture-sortie.pdf";
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const opened = window.open(url, "_blank", "noopener");
      if (!opened) {
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        link.click();
      }
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      showToast(err.message, true);
    }
  }

  function renderShell() {
    const meta = SECTION_META[currentSection] || SECTION_META.dashboard;
    root().innerHTML = `
      <div class="rec-header">
        <div>
          <div class="eyebrow"><span class="eyebrow-line"></span> ${esc(meta.eyebrow)}</div>
          <h1>${esc(meta.title)}</h1>
          <p class="muted">${esc(meta.subtitle)}</p>
        </div>
        <button type="button" class="button button-primary" id="rec-quick-new">+ Nouvelle prise en charge</button>
      </div>
      <div id="rec-toast" class="notice hidden" role="status"></div>
      <div id="rec-body"></div>
    `;
    root().querySelector("#rec-quick-new").addEventListener("click", () => openSection("new-encounter"));
  }

  function renderDischargesTable(items) {
    if (!items.length) return `<div class="empty-state">Aucun dossier trouvé.</div>`;
    return `
      <div class="rec-table-wrap">
        <table class="rec-table">
          <thead>
            <tr>
              <th>Dossier</th>
              <th>Patient (INS)</th>
              <th>Séjour</th>
              <th>Statut</th>
              <th>Facture</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            ${items.map(d => `
              <tr>
                <td><strong>#${esc(d.id)}</strong></td>
                <td><code>${esc(d.patientIns)}</code></td>
                <td><code>${esc(d.encounterId)}</code></td>
                <td>${badge(d.status)}</td>
                <td>${badge(d.invoiceStatus)} ${d.invoiceId ? `· <strong>${esc(d.invoiceId)}</strong>` : ""}</td>
                <td><button type="button" class="button button-quiet" data-rec-open="${esc(d.id)}">Ouvrir</button></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  function bindOpenButtons(container) {
    container.querySelectorAll("[data-rec-open]").forEach(btn => {
      btn.addEventListener("click", () => {
        currentSection = "discharges";
        window.dispatchEvent(new CustomEvent("g5:section", { detail: "rec-discharges" }));
        renderShell();
        loadDischargeDetail(btn.dataset.recOpen);
      });
    });
  }

  async function loadDashboard() {
    const body = root().querySelector("#rec-body");
    body.innerHTML = `<div class="empty-state">Chargement du tableau de bord…</div>`;
    try {
      const all = await api("/discharges");
      const waiting = all.filter(d => d.status === "WAITING_DEPARTURE").length;
      const invoiced = all.filter(d => d.invoiceStatus === "GENERATED").length;
      const completed = all.filter(d => d.status === "COMPLETED").length;
      const preparing = all.filter(d => d.status === "PREPARING").length;

      const countBadge = document.querySelector("#rec-pending-count");
      if (countBadge) countBadge.textContent = String(waiting);

      body.innerHTML = `
        <div class="rec-kpi-grid">
          <div class="rec-kpi-card"><span>Sorties à finaliser</span><strong>${waiting}</strong><small>Validées par le médecin</small></div>
          <div class="rec-kpi-card"><span>Factures générées</span><strong>${invoiced}</strong><small>Factures de sortie émises</small></div>
          <div class="rec-kpi-card"><span>Départs confirmés</span><strong>${completed}</strong><small>Sorties clôturées</small></div>
          <div class="rec-kpi-card"><span>En préparation médicale</span><strong>${preparing}</strong><small>En attente de validation médecin</small></div>
        </div>
        <div class="rec-callout">
          <div>
            <strong>Dossiers prêts pour traitement administratif</strong>
            <p class="muted">Les dossiers validés par le médecin apparaissent ici pour générer la facture et confirmer le départ.</p>
          </div>
          <button type="button" class="button button-primary" id="rec-go-discharges">Voir les sorties →</button>
        </div>
        <div class="rec-panel">
          <div class="rec-panel-head">
            <h2>Derniers dossiers de sortie</h2>
            <button type="button" class="button button-quiet" id="rec-refresh-dash">Actualiser</button>
          </div>
          ${renderDischargesTable(all)}
        </div>
      `;
      body.querySelector("#rec-go-discharges").addEventListener("click", () => openSection("discharges"));
      body.querySelector("#rec-refresh-dash").addEventListener("click", loadDashboard);
      bindOpenButtons(body);
    } catch (err) {
      body.innerHTML = `<div class="notice error">${esc(err.message)}</div>`;
    }
  }

  function loadPatientsSearch() {
    const body = root().querySelector("#rec-body");
    body.innerHTML = `
      <div class="rec-panel">
        <h2>Recherche patient par identifiant INS</h2>
        <p class="muted">Vérification administrative et historique des prises en charge.</p>
        <form id="rec-patient-form" class="search-panel" style="margin-top:14px;">
          <input id="rec-ins-input" class="field search-input" value="TEST-INS-001" placeholder="Saisir l’INS (ex : TEST-INS-001)" required>
          <button class="button button-primary" type="submit">Rechercher →</button>
        </form>
        <div class="rec-chips">
          <span>Tests rapides :</span>
          <button type="button" class="rec-chip" data-ins="TEST-INS-001">TEST-INS-001</button>
          <button type="button" class="rec-chip" data-ins="TEST-INS-002">TEST-INS-002</button>
          <button type="button" class="rec-chip" data-ins="TEST-INS-003">TEST-INS-003</button>
        </div>
      </div>
      <div id="rec-patient-result" style="margin-top:18px;"></div>
    `;

    const runSearch = async ins => {
      const target = body.querySelector("#rec-patient-result");
      target.innerHTML = `<div class="empty-state">Recherche en cours…</div>`;
      try {
        const [patient, encounters] = await Promise.all([
          api(`/patients/${encodeURIComponent(ins)}`),
          api(`/patients/${encodeURIComponent(ins)}/encounters`)
        ]);
        target.innerHTML = `
          <div class="rec-panel">
            <div class="rec-panel-head">
              <div>
                <h2>${esc(patient.prenom)} ${esc(patient.nom)}</h2>
                <p class="muted">INS : <code>${esc(patient.ins)}</code> · Né(e) le ${esc(patient.birthDate)} · Sexe : ${esc(patient.gender)}</p>
              </div>
              <div class="rec-toolbar">
                <span class="rec-badge rec-badge-slate">${esc(labelOf(patient.dataSource))}</span>
                <button type="button" class="button button-primary" id="rec-patient-new-enc">+ Prise en charge</button>
              </div>
            </div>
            <div class="rec-table-wrap">
              <table class="rec-table">
                <thead><tr><th>Référence séjour</th><th>Type</th><th>Statut</th><th>Motif</th><th>Médecin</th></tr></thead>
                <tbody>
                  ${encounters.length === 0 ? `<tr><td colspan="5">Aucune prise en charge trouvée.</td></tr>` : encounters.map(enc => `
                    <tr>
                      <td><code>${esc(enc.encounterId)}</code></td>
                      <td>${esc(labelOf(enc.encounterClass))}</td>
                      <td>${badge(enc.status)}</td>
                      <td>${esc(enc.motif || "-")}</td>
                      <td>${esc(enc.doctorName || enc.doctorInpe || "-")}</td>
                    </tr>
                  `).join("")}
                </tbody>
              </table>
            </div>
          </div>
        `;
        target.querySelector("#rec-patient-new-enc")?.addEventListener("click", () => openSection("new-encounter", { ins: patient.ins }));
      } catch (err) {
        target.innerHTML = `<div class="notice error">${esc(err.message)}</div>`;
      }
    };

    body.querySelector("#rec-patient-form").addEventListener("submit", e => {
      e.preventDefault();
      runSearch(body.querySelector("#rec-ins-input").value.trim());
    });
    body.querySelectorAll("[data-ins]").forEach(chip => {
      chip.addEventListener("click", () => {
        body.querySelector("#rec-ins-input").value = chip.dataset.ins;
        runSearch(chip.dataset.ins);
      });
    });
  }

  function loadNewEncounter(prefillIns = "TEST-INS-001") {
    const body = root().querySelector("#rec-body");
    body.innerHTML = `
      <div class="rec-panel">
        <form id="rec-new-enc-form" class="exchange-form" style="background:transparent;border:0;padding:0;">
          <div>
            <label for="rec-enc-ins">Identifiant patient (INS)</label>
            <input id="rec-enc-ins" class="field" value="${esc(prefillIns)}" required>
          </div>
          <div>
            <label for="rec-enc-class">Type de prise en charge</label>
            <select id="rec-enc-class" class="field" required>
              <option value="AMB">Consultation</option>
              <option value="IMP">Hospitalisation</option>
            </select>
          </div>
          <div>
            <label for="rec-enc-doctor">Médecin responsable (INPE)</label>
            <input id="rec-enc-doctor" class="field" value="TEST-INPE-001" required>
          </div>
          <div>
            <label for="rec-enc-motif">Motif de la visite</label>
            <input id="rec-enc-motif" class="field" placeholder="Ex : Consultation de cardiologie" required>
          </div>
          <div class="wide">
            <button class="button button-primary" type="submit">Enregistrer la prise en charge</button>
          </div>
        </form>
        <div id="rec-new-enc-result" style="margin-top:16px;"></div>
      </div>
    `;
    body.querySelector("#rec-new-enc-form").addEventListener("submit", async e => {
      e.preventDefault();
      const target = body.querySelector("#rec-new-enc-result");
      try {
        const created = await api("/encounters", {
          method: "POST",
          body: JSON.stringify({
            patientIns: body.querySelector("#rec-enc-ins").value.trim(),
            encounterClass: body.querySelector("#rec-enc-class").value,
            doctorInpe: body.querySelector("#rec-enc-doctor").value.trim(),
            motif: body.querySelector("#rec-enc-motif").value.trim()
          })
        });
        showToast(`Prise en charge ${created.encounterId} enregistrée.`);
        target.innerHTML = `
          <div class="info-card">
            <h3>Prise en charge enregistrée</h3>
            <p>Référence : <code>${esc(created.encounterId)}</code> · Type : <strong>${esc(labelOf(created.encounterClass))}</strong> · Statut : ${badge(created.status)}</p>
            <p>Patient : <code>${esc(created.patientIns)}</code> · Médecin : <code>${esc(created.doctorInpe)}</code> · Établissement : ${esc(created.hospitalId)}</p>
          </div>
        `;
      } catch (err) {
        showToast(err.message, true);
      }
    });
  }

  async function loadDischarges(selectedStatus = "WAITING_DEPARTURE") {
    const body = root().querySelector("#rec-body");
    body.innerHTML = `
      <div class="rec-panel">
        <div class="rec-panel-head">
          <h2>Dossiers de sortie</h2>
          <div class="rec-toolbar">
            <select id="rec-status-filter" class="field" style="min-height:38px;width:auto;">
              <option value="WAITING_DEPARTURE" ${selectedStatus === "WAITING_DEPARTURE" ? "selected" : ""}>Prêts pour départ</option>
              <option value="" ${selectedStatus === "" ? "selected" : ""}>Tous les statuts</option>
              <option value="PREPARING" ${selectedStatus === "PREPARING" ? "selected" : ""}>En préparation médicale</option>
              <option value="WAITING_G4_SYNC" ${selectedStatus === "WAITING_G4_SYNC" ? "selected" : ""}>Attente synchronisation DPI</option>
              <option value="COMPLETED" ${selectedStatus === "COMPLETED" ? "selected" : ""}>Sorties finalisées</option>
            </select>
            <button type="button" class="button button-quiet" id="rec-refresh-list">Actualiser</button>
          </div>
        </div>
        <div id="rec-discharges-table"><div class="empty-state">Chargement…</div></div>
      </div>
    `;
    const loadTable = async () => {
      const tableWrap = body.querySelector("#rec-discharges-table");
      tableWrap.innerHTML = `<div class="empty-state">Chargement…</div>`;
      try {
        const val = body.querySelector("#rec-status-filter").value;
        const q = val ? `?status=${encodeURIComponent(val)}` : "";
        const items = await api(`/discharges${q}`);
        if (val === "WAITING_DEPARTURE") {
          const countBadge = document.querySelector("#rec-pending-count");
          if (countBadge) countBadge.textContent = String(items.length);
        }
        tableWrap.innerHTML = renderDischargesTable(items);
        bindOpenButtons(tableWrap);
      } catch (err) {
        tableWrap.innerHTML = `<div class="notice error">${esc(err.message)}</div>`;
      }
    };
    body.querySelector("#rec-status-filter").addEventListener("change", loadTable);
    body.querySelector("#rec-refresh-list").addEventListener("click", loadTable);
    await loadTable();
  }

  async function loadDischargeDetail(id) {
    const body = root().querySelector("#rec-body");
    body.innerHTML = `<div class="empty-state">Chargement du dossier…</div>`;
    try {
      const d = await api(`/discharges/${encodeURIComponent(id)}`);
      const w = d.workflow;
      const canAct = w.status === "WAITING_DEPARTURE" || w.status === "WAITING_G4_SYNC";

      body.innerHTML = `
        <div class="rec-panel">
          <div class="rec-panel-head">
            <div>
              <button type="button" class="button button-quiet" id="rec-back-list">← Retour à la liste</button>
              <h2 style="margin-top:14px;">Dossier #${esc(w.id)} — ${d.patient ? esc(`${d.patient.prenom} ${d.patient.nom}`) : esc(w.patientIns)}</h2>
              <div class="rec-meta-pills">
                <span class="rec-meta-pill">INS : <strong>${esc(w.patientIns)}</strong></span>
                <span class="rec-meta-pill">Séjour : <strong>${esc(w.encounterId)}</strong></span>
                <span class="rec-meta-pill">Établissement : <strong>${esc(w.hospitalId)}</strong></span>
              </div>
            </div>
            <div>${badge(w.status)}</div>
          </div>

          <div class="overview-grid" style="margin-top:16px;">
            <div class="info-card">
              <h3>Validation médicale (lecture seule)</h3>
              ${d.medicalSteps.map(s => `
                <div class="item-row">
                  <strong>${esc(labelOf(s.stepType))}</strong>
                  ${badge(s.status, true)}
                </div>
              `).join("")}
            </div>

            <div class="info-card">
              <h3>Facture de sortie</h3>
              ${d.invoice ? `
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
                  <strong>${esc(d.invoice.invoiceNumber)}</strong>
                  ${badge(d.invoice.status)}
                </div>
                <div class="rec-invoice-total">
                  <span>Total facture</span>
                  <strong>${esc(d.invoice.totalAmount)} ${esc(d.invoice.currency)}</strong>
                </div>
                ${d.invoice.lines.map(l => `
                  <div class="item-row">
                    <span>${esc(l.label)} (x${esc(l.quantity)})</span>
                    <span class="item-value">${esc(l.lineTotal)} ${esc(d.invoice.currency)}</span>
                  </div>
                `).join("")}
                <button type="button" class="button button-primary" style="margin-top:14px;" id="rec-dl-pdf">Télécharger la facture PDF</button>
              ` : `
                <p>Aucune facture générée pour ce dossier.</p>
                <button type="button" class="button button-primary" style="margin-top:14px;" id="rec-gen-inv" ${canAct ? "" : "disabled"}>Générer la facture de sortie</button>
              `}
            </div>
          </div>

          <div class="rec-callout">
            <div>
              <strong>Confirmation du départ effectif</strong>
              <p class="muted">${w.departureConfirmedAt ? `Départ confirmé le ${new Date(w.departureConfirmedAt).toLocaleString("fr-FR")} par ${esc(w.confirmedBy)}` : "Vérifiez la facture et confirmez la sortie physique du patient."}</p>
            </div>
            <button type="button" class="button button-primary" id="rec-confirm-dep" ${canAct ? "" : "disabled"}>Confirmer le départ effectif</button>
          </div>

          <div class="info-card" style="margin-top:16px;">
            <h3>Historique des actions</h3>
            ${d.events.length === 0 ? `<p>Aucune action enregistrée.</p>` : `
              <div class="rec-table-wrap">
                <table class="rec-table">
                  <thead><tr><th>Action</th><th>Intervenant</th><th>Détails</th><th>Date</th></tr></thead>
                  <tbody>
                    ${d.events.map(ev => `
                      <tr>
                        <td><strong>${esc(ev.eventType)}</strong></td>
                        <td><code>${esc(ev.actorId || "-")}</code></td>
                        <td>${esc(ev.details || "-")}</td>
                        <td>${new Date(ev.createdAt).toLocaleString("fr-FR")}</td>
                      </tr>
                    `).join("")}
                  </tbody>
                </table>
              </div>
            `}
          </div>
        </div>
      `;

      body.querySelector("#rec-back-list").addEventListener("click", () => loadDischarges("WAITING_DEPARTURE"));
      const dlBtn = body.querySelector("#rec-dl-pdf");
      if (dlBtn) dlBtn.addEventListener("click", () => openPdf(`/discharges/${encodeURIComponent(w.id)}/invoice/pdf`));
      const genBtn = body.querySelector("#rec-gen-inv");
      if (genBtn) {
        genBtn.addEventListener("click", async () => {
          try {
            const inv = await api(`/discharges/${encodeURIComponent(w.id)}/invoice`, { method: "POST", body: "{}" });
            showToast(`Facture ${inv.invoiceNumber} générée (${inv.totalAmount} ${inv.currency}).`);
            await loadDischargeDetail(w.id);
          } catch (err) {
            showToast(err.message, true);
          }
        });
      }
      body.querySelector("#rec-confirm-dep").addEventListener("click", async () => {
        if (!window.confirm("Confirmer le départ effectif du patient ?")) return;
        try {
          const res = await api(`/discharges/${encodeURIComponent(w.id)}/confirm-departure`, { method: "POST" });
          showToast(res.message, !res.g4SyncConfirmed);
          await loadDischargeDetail(w.id);
        } catch (err) {
          showToast(err.message, true);
        }
      });
    } catch (err) {
      body.innerHTML = `
        <div class="rec-panel">
          <div class="notice error">${esc(err.message)}</div>
          <button type="button" class="button button-quiet" id="rec-err-back" style="margin-top:12px;">← Retour à la liste</button>
        </div>`;
      body.querySelector("#rec-err-back")?.addEventListener("click", () => loadDischarges("WAITING_DEPARTURE"));
    }
  }

  async function loadInvoicesPage() {
    const body = root().querySelector("#rec-body");
    body.innerHTML = `<div class="empty-state">Chargement de la facturation…</div>`;
    try {
      const [waiting, invoices] = await Promise.all([
        api("/discharges?status=WAITING_DEPARTURE"),
        api("/invoices")
      ]);
      const unbilled = waiting.filter(d => d.invoiceStatus !== "GENERATED");
      body.innerHTML = `
        <div class="rec-panel">
          <div class="rec-panel-head">
            <h2>Dossiers en attente de facturation</h2>
            <button type="button" class="button button-quiet" id="rec-refresh-inv">Actualiser</button>
          </div>
          ${unbilled.length === 0 ? `<div class="empty-state">Tous les dossiers validés ont déjà une facture.</div>` : `
            <div class="rec-table-wrap">
              <table class="rec-table">
                <thead><tr><th>Dossier</th><th>Patient (INS)</th><th>Séjour</th><th>Action</th></tr></thead>
                <tbody>
                  ${unbilled.map(d => `
                    <tr>
                      <td><strong>#${esc(d.id)}</strong></td>
                      <td><code>${esc(d.patientIns)}</code></td>
                      <td><code>${esc(d.encounterId)}</code></td>
                      <td><button type="button" class="button button-primary" data-rec-bill="${esc(d.id)}">Générer la facture</button></td>
                    </tr>
                  `).join("")}
                </tbody>
              </table>
            </div>
          `}
        </div>

        <div class="rec-panel" style="margin-top:18px;">
          <h2>Factures de sortie générées</h2>
          ${invoices.length === 0 ? `<div class="empty-state">Aucune facture générée pour le moment.</div>` : `
            <div class="rec-table-wrap">
              <table class="rec-table">
                <thead><tr><th>N° Facture</th><th>Patient (INS)</th><th>Séjour</th><th>Montant total</th><th>Document PDF</th></tr></thead>
                <tbody>
                  ${invoices.map(inv => `
                    <tr>
                      <td><strong>${esc(inv.invoiceNumber)}</strong></td>
                      <td><code>${esc(inv.patientIns)}</code></td>
                      <td><code>${esc(inv.encounterId)}</code></td>
                      <td><strong>${esc(inv.totalAmount)} ${esc(inv.currency)}</strong></td>
                      <td><button type="button" class="button button-primary" data-rec-pdf="${esc(inv.id)}">Télécharger PDF</button></td>
                    </tr>
                  `).join("")}
                </tbody>
              </table>
            </div>
          `}
        </div>
      `;
      body.querySelector("#rec-refresh-inv").addEventListener("click", loadInvoicesPage);
      body.querySelectorAll("[data-rec-bill]").forEach(btn => {
        btn.addEventListener("click", async () => {
          try {
            const inv = await api(`/discharges/${encodeURIComponent(btn.dataset.recBill)}/invoice`, { method: "POST", body: "{}" });
            showToast(`Facture ${inv.invoiceNumber} générée.`);
            await loadInvoicesPage();
          } catch (err) {
            showToast(err.message, true);
          }
        });
      });
      body.querySelectorAll("[data-rec-pdf]").forEach(btn => {
        btn.addEventListener("click", () => openPdf(`/invoices/${encodeURIComponent(btn.dataset.recPdf)}/pdf`));
      });
    } catch (err) {
      body.innerHTML = `<div class="notice error">${esc(err.message)}</div>`;
    }
  }

  function openSection(section, params = {}) {
    currentSection = section;
    window.dispatchEvent(new CustomEvent("g5:section", { detail: `rec-${section}` }));
    renderShell();
    if (section === "dashboard") loadDashboard();
    else if (section === "patients") loadPatientsSearch();
    else if (section === "new-encounter") loadNewEncounter(params.ins || "TEST-INS-001");
    else if (section === "discharges") loadDischarges("WAITING_DEPARTURE");
    else if (section === "invoices") loadInvoicesPage();
  }

  window.G5Reception = {
    open(context, section = "dashboard") {
      bridge = context;
      openSection(section);
    },
    close() {
      bridge = null;
      const el = root();
      if (el) el.innerHTML = "";
    }
  };
})();
