"use strict";

const API = "/api/v1";
const CONTEXT_STORAGE_KEY = "g5.patientContext";
const EXCHANGE_CATEGORY_STORAGE_KEY = "g5.exchangeCategories";
const state = {
  token: sessionStorage.getItem("g5.accessToken"),
  user: null,
  activeHospitalId: null,
  authMode: "MOCK",
  g4Mode: "MOCK",
  oidcConfig: null,
  patient: null,
  summary: null,
  encounters: [],
  selectedEncounterId: null,
  activeTab: "overview",
  exchangeOptions: null,
  exchangeMode: "list",
  currentExchangeRequestId: null
};

const elements = {
  loginView: document.querySelector("#login-view"),
  workspaceView: document.querySelector("#workspace-view"),
  sessionActions: document.querySelector("#session-actions"),
  loginButton: document.querySelector("#login-button"),
  logoutButton: document.querySelector("#logout-button"),
  loginError: document.querySelector("#login-error"),
  authModeBanner: document.querySelector("#auth-mode-banner"),
  userName: document.querySelector("#user-name"),
  userRole: document.querySelector("#user-role"),
  hospitalSelect: document.querySelector("#hospital-select"),
  searchForm: document.querySelector("#search-form"),
  insInput: document.querySelector("#ins-input"),
  notice: document.querySelector("#notice"),
  searchResults: document.querySelector("#search-results"),
  patientView: document.querySelector("#patient-view"),
  encounterView: document.querySelector("#encounter-view"),
  exchangeView: document.querySelector("#exchange-view"),
  openExchangeList: document.querySelector("#open-exchange-list")
};

const hospitalNames = {
  "HOSPITAL-RABAT": "Hôpital de démonstration · Rabat",
  "HOSPITAL-CASA": "Hôpital de démonstration · Casablanca"
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function formatDate(value) {
  if (!value) return "Non renseignée par le DPI";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("fr-MA", {
    dateStyle: "medium", timeStyle: value.includes("T") ? "short" : undefined
  }).format(date);
}

function getExchangeCategory(requestId) {
  const categories = JSON.parse(sessionStorage.getItem(EXCHANGE_CATEGORY_STORAGE_KEY) || "{}");
  return categories[requestId] || null;
}

function setExchangeCategory(requestId, category) {
  const categories = JSON.parse(sessionStorage.getItem(EXCHANGE_CATEGORY_STORAGE_KEY) || "{}");
  categories[requestId] = category;
  sessionStorage.setItem(EXCHANGE_CATEGORY_STORAGE_KEY, JSON.stringify(categories));
}

async function request(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.token) headers.set("Authorization", `Bearer ${state.token}`);
  if (state.activeHospitalId) headers.set("X-Active-Hospital-Id", state.activeHospitalId);
  if (options.body) headers.set("Content-Type", "application/json");
  const response = await fetch(`${API}${path}`, { ...options, headers });
  if (response.status === 401) {
    logout("Votre session a expiré. Veuillez vous reconnecter.");
    throw new Error("Session expirée.");
  }
  if (!response.ok) {
    let message = `Erreur du service (${response.status}).`;
    try {
      const problem = await response.json();
      message = problem.detail || problem.message || problem.title || message;
    } catch { /* La réponse peut ne pas contenir un document JSON. */ }
    throw Object.assign(new Error(message), { status: response.status });
  }
  return response.status === 204 ? null : response.json();
}

async function initialize() {
  let localDemo = false;
  if (["localhost", "127.0.0.1", "[::1]"].includes(location.hostname) && new URLSearchParams(location.search).has("dischargeMode")) {
    try { const response = await fetch("/__local_discharge_preview", { cache: "no-store" }); const config = await response.json(); localDemo = response.ok && config.localDischargePreview === true; } catch { /* The static preview is not running. */ }
    if (!localDemo) try { const response = await fetch(`${API}/auth/config`); const config = await response.json(); localDemo = response.ok && config.mockLoginEnabled === true; } catch { /* No local profile: continue with normal authentication. */ }
  }
  if (localDemo && new URLSearchParams(location.search).get("dischargeMode") === "local") {
    const localRequest = async (path, options = {}) => {
      const headers = new Headers(options.headers || {});
      headers.set("X-Local-Role", "MEDECIN");
      headers.set("X-Active-Hospital", "HOSP-001");
      if (options.body) headers.set("Content-Type", "application/json");
      const response = await fetch(`http://localhost:8014/api/v1${path}`, { ...options, headers });
      if (!response.ok) { let message = "Le service de sortie est indisponible ou a refusé la requête."; try { const problem = await response.json(); message = problem.detail || problem.message || message; } catch {} throw Object.assign(new Error(message), { status: response.status }); }
      return response.json();
    };
    window.G5Discharge.open({ user: window.G5DischargeApi.demoUser, hospitalId: "HOSP-001", hospitalName: "Hôpital Démo Tanger", demoOnly: true,
      request: localRequest, logout: () => {}, openPatients: () => {}, openExchange: () => {} });
    return;
  }
  if (localDemo && new URLSearchParams(location.search).get("dischargeMode") === "mock") {
    const fixture = window.G5DischargeApi.demoUser;
    window.G5Discharge.open({ user: fixture, hospitalId: "HOSP-001", hospitalName: "Hôpital Démo Tanger", demoOnly: true,
      request: () => { throw new Error("HTTP indisponible en démonstration"); }, logout: () => {}, openPatients: () => {}, openExchange: () => {} });
    return;
  }
  try {
    const config = await fetch(`${API}/auth/config`).then(response => response.json());
    state.authMode = config.mode;
    state.g4Mode = config.g4Mode;
    state.oidcConfig = config;
    if (config.mockLoginEnabled) {
      document.querySelector("#g1-hospital-login").classList.add("hidden");
      elements.authModeBanner.textContent =
        "Mode local de démonstration : identités et dossiers fictifs, aucune connexion G1 réelle.";
    } else {
      elements.authModeBanner.textContent =
        "Connexion sécurisée par G1 (CIN et code à usage unique).";
      elements.authModeBanner.classList.add("real");
      document.querySelector("#demo-account").disabled = true;
      if (config.oidcLoginEnabled) {
        elements.loginButton.textContent = "Se connecter avec G1";
      } else {
        elements.loginButton.disabled = true;
        elements.loginButton.textContent = "Connexion G1 à configurer";
        elements.loginError.textContent =
          "G1_CLIENT_ID, G1_CLIENT_SECRET et l’URI de retour autorisée doivent être configurés.";
      }
    }
  } catch {
    elements.authModeBanner.textContent = "Le service d’authentification est indisponible.";
    elements.authModeBanner.classList.add("real");
  }

  const callback = new URLSearchParams(window.location.search);
  if (callback.has("code") || callback.has("error")) {
    try {
      if (callback.has("error")) throw new Error("La connexion G1 a été annulée ou refusée.");
      await completeOidcCallback(callback);
      return;
    } catch (error) {
      elements.loginError.textContent = error.message;
      history.replaceState(null, "", "/");
    }
  }

  if (state.token) {
    try {
      state.user = await request("/auth/me");
      showWorkspace();
    } catch {
      sessionStorage.removeItem("g5.accessToken");
      state.token = null;
    }
  }
}

async function login() {
  elements.loginError.textContent = "";
  elements.loginButton.disabled = true;
  try {
    if (state.authMode === "OIDC") {
      await startOidcLogin();
      return;
    }
    const response = await fetch(`${API}/auth/mock-login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ demoUserId: document.querySelector("#demo-account").value })
    });
    if (!response.ok) {
      const problem = await response.json().catch(() => ({}));
      throw new Error(problem.detail || problem.title || "Connexion impossible.");
    }
    const token = await response.json();
    state.token = token.accessToken;
    sessionStorage.setItem("g5.accessToken", state.token);
    state.user = await request("/auth/me");
    showWorkspace();
  } catch (error) {
    elements.loginError.textContent = error.message;
  } finally {
    elements.loginButton.disabled = false;
  }
}

async function startOidcLogin() {
  if (!state.oidcConfig?.oidcLoginEnabled) {
    throw new Error("La configuration du client G1 est incomplète.");
  }
  const randomBytes = crypto.getRandomValues(new Uint8Array(32));
  const verifier = base64Url(randomBytes);
  const stateValue = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(verifier)
  )));
  sessionStorage.setItem("g5.oidc.state", stateValue);
  sessionStorage.setItem("g5.oidc.verifier", verifier);
  const authorize = new URL(state.oidcConfig.authorizationEndpoint);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: state.oidcConfig.oidcClientId,
    scope: "openid",
    redirect_uri: state.oidcConfig.oidcRedirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: stateValue
  });
  const hospitalId = document.querySelector("#g1-active-hospital").value.trim();
  if (hospitalId) authorize.searchParams.set("etablissement_id", hospitalId);
  window.location.assign(authorize);
}

async function completeOidcCallback(params) {
  const expectedState = sessionStorage.getItem("g5.oidc.state");
  const verifier = sessionStorage.getItem("g5.oidc.verifier");
  sessionStorage.removeItem("g5.oidc.state");
  sessionStorage.removeItem("g5.oidc.verifier");
  if (!expectedState || params.get("state") !== expectedState || !verifier) {
    throw new Error("La vérification de sécurité de la connexion G1 a échoué. Recommencez.");
  }
  const response = await fetch(`${API}/auth/oidc/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: params.get("code"), codeVerifier: verifier })
  });
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    throw new Error(problem.detail || problem.title || "La connexion G1 a échoué.");
  }
  const token = await response.json();
  state.token = token.accessToken;
  sessionStorage.setItem("g5.accessToken", state.token);
  history.replaceState(null, "", "/");
  state.user = await request("/auth/me");
  showWorkspace();
}

function base64Url(bytes) {
  let binary = "";
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function showWorkspace() {
  if (!state.user) return;
  elements.loginView.classList.add("hidden");
  elements.workspaceView.classList.remove("hidden");
  document.querySelector("#professional-sidebar")?.classList.remove("hidden");
  document.querySelector(".app-shell")?.classList.add("professional");
  elements.sessionActions.classList.remove("hidden");
  elements.userName.textContent = state.user.displayName;
  elements.userRole.textContent = state.user.role === "MEDECIN" ? "ESPACE MÉDECIN" : "ESPACE RÉCEPTION";
  elements.hospitalSelect.replaceChildren(...state.user.hospitalIds.map(hospitalId => {
    const option = document.createElement("option");
    option.value = hospitalId;
    option.textContent = hospitalNames[hospitalId] || hospitalId;
    return option;
  }));
  const preferredHospitalId = state.user.activeHospitalId
    || state.activeHospitalId || sessionStorage.getItem("g5.activeHospitalId");
  const selected = state.user.hospitalIds.includes(preferredHospitalId)
    ? preferredHospitalId : state.user.hospitalIds[0];
  state.activeHospitalId = selected;
  elements.hospitalSelect.value = selected;
  elements.hospitalSelect.disabled = state.user.role === "RECEPTIONNISTE"
    || (state.authMode === "OIDC" && Boolean(state.user.activeHospitalId));
  const isDoctor = state.user.role === "MEDECIN";
  const isReception = state.user.role === "RECEPTIONNISTE";

  document.querySelector("#sidebar-user-name").textContent = state.user.displayName;

  document.querySelector("#nav-patients")?.classList.toggle("hidden", !isDoctor);
  elements.openExchangeList.classList.toggle("hidden", !isDoctor);
  document.querySelector("#open-discharge")?.classList.toggle("hidden", !isDoctor);
  document.querySelector(".sidebar-context")?.classList.toggle("hidden", !isDoctor);
  document.querySelector(".workspace-heading")?.classList.toggle("hidden", !isDoctor);
  elements.searchForm.classList.toggle("hidden", !isDoctor);

  document.querySelectorAll("[data-workspace-nav^='rec-']").forEach(btn => {
    btn.classList.toggle("hidden", !isReception);
  });
  const receptionView = document.querySelector("#reception-view");
  if (receptionView) receptionView.classList.toggle("hidden", !isReception);

  if (!isReception) window.G5Reception?.close();

  sessionStorage.setItem("g5.activeHospitalId", selected);
  persistPatientContext();
  if (isDoctor) loadExchangeRequests();
  window.dispatchEvent(new CustomEvent("g5:session", {detail: {displayName: state.user.displayName, role: state.user.role}}));
  if (isDoctor && location.hash.startsWith("#/doctor/discharges")) document.querySelector("#open-discharge").click();
  if (isReception) {
    openReceptionSection("dashboard");
  }
}

let receptionLoadPromise = null;

function ensureReceptionModule() {
  if (window.G5Reception) return Promise.resolve(window.G5Reception);
  if (receptionLoadPromise) return receptionLoadPromise;
  receptionLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `/reception/reception-ui.js?v=${Date.now()}`;
    script.onload = () => window.G5Reception
      ? resolve(window.G5Reception)
      : reject(new Error("Le module de l’espace réceptionniste n’a pas pu s’initialiser."));
    script.onerror = () => reject(new Error("Impossible de charger le module de l’espace réceptionniste (/reception/reception-ui.js)."));
    document.head?.append(script) || document.body?.append(script);
  }).finally(() => {
    receptionLoadPromise = null;
  });
  return receptionLoadPromise;
}

async function openReceptionSection(section = "dashboard") {
  if (!state.user || state.user.role !== "RECEPTIONNISTE") return;
  clearNotice();
  elements.patientView.classList.add("hidden");
  elements.searchResults.classList.add("hidden");
  elements.encounterView.classList.add("hidden");
  elements.exchangeView.classList.add("hidden");
  const receptionView = document.querySelector("#reception-view");
  if (receptionView) receptionView.classList.remove("hidden");
  window.dispatchEvent(new CustomEvent("g5:section", { detail: `rec-${section}` }));

  try {
    if (window.G5Reception) {
      window.G5Reception.open({
        getToken: () => state.token,
        getHospitalId: () => state.activeHospitalId,
        logout
      }, section);
      return;
    }
    if (receptionView) {
      receptionView.innerHTML = `<div class="empty-state">Chargement de l’espace réceptionniste…</div>`;
    }
    const reception = await ensureReceptionModule();
    if (!state.user || state.user.role !== "RECEPTIONNISTE") return;
    reception.open({
      getToken: () => state.token,
      getHospitalId: () => state.activeHospitalId,
      logout
    }, section);
  } catch (error) {
    if (receptionView) {
      receptionView.innerHTML = `
        <div class="rec-panel">
          <div class="notice error">${escapeHtml(error?.message || "Erreur d’affichage de l’espace réceptionniste.")}</div>
          <button type="button" class="button button-primary" id="rec-retry-load" style="margin-top:12px;">Réessayer</button>
        </div>`;
      receptionView.querySelector("#rec-retry-load")?.addEventListener("click", () => openReceptionSection(section));
    } else {
      showNotice(error?.message || "Erreur d’affichage de l’espace réceptionniste.", true);
    }
  }
}

function logout(message = "") {
  window.G5Discharge.closeAndReset();
  window.G5Reception?.close();
  state.token = null;
  state.user = null;
  state.patient = null;
  state.summary = null;
  state.encounters = [];
  sessionStorage.removeItem("g5.accessToken");
  sessionStorage.removeItem("g5.activeHospitalId");
  sessionStorage.removeItem(CONTEXT_STORAGE_KEY);
  elements.workspaceView.classList.add("hidden");
  elements.sessionActions.classList.add("hidden");
  elements.loginView.classList.remove("hidden");
  document.querySelector("#professional-sidebar")?.classList.add("hidden");
  document.querySelector(".app-shell")?.classList.remove("professional");
  elements.patientView.classList.add("hidden");
  elements.searchResults.classList.add("hidden");
  elements.encounterView.classList.add("hidden");
  elements.exchangeView.classList.add("hidden");
  document.querySelector("#reception-view")?.classList.add("hidden");
  if (message) elements.loginError.textContent = message;
  window.dispatchEvent(new CustomEvent("g5:session", {detail: null}));
}

function showNotice(message, isError = false) {
  elements.notice.textContent = message;
  elements.notice.classList.toggle("error", isError);
  elements.notice.classList.remove("hidden");
}

function clearNotice() {
  elements.notice.classList.add("hidden");
  elements.notice.textContent = "";
}

function persistPatientContext(encounterId = null) {
  if (!state.user || !state.patient || !state.activeHospitalId) {
    sessionStorage.removeItem(CONTEXT_STORAGE_KEY);
    window.dispatchEvent(new CustomEvent("g5:patient-context", { detail: null }));
    return;
  }
  const context = {
    patientIns: state.patient.patientIns,
    g4PatientId: state.patient.patientReference,
    encounterId,
    activeHospitalId: state.activeHospitalId,
    currentUserId: state.user.userId,
    currentUserRole: state.user.role
  };
  sessionStorage.setItem(CONTEXT_STORAGE_KEY, JSON.stringify(context));
  window.dispatchEvent(new CustomEvent("g5:patient-context", { detail: context }));
}

function renderSearchResults(patients) {
  elements.searchResults.classList.remove("hidden");
  if (!patients.length) {
    elements.searchResults.innerHTML = `<div class="empty-state">Aucun patient trouvé pour cet INS dans le contexte sélectionné.</div>`;
    return;
  }
  const canOpenClinicalRecord = state.user.role === "MEDECIN";
  elements.searchResults.innerHTML = `<h2 class="section-heading">Résultats <span class="result-meta">${patients.length} patient${patients.length > 1 ? "s" : ""}</span></h2>` +
    patients.map(patient => {
      const card = `<span class="patient-title"><span class="avatar">${escapeHtml(patient.givenName[0])}${escapeHtml(patient.familyName[0])}</span>
        <span><strong>${escapeHtml(patient.givenName)} ${escapeHtml(patient.familyName)}</strong>
        <small>INS · ${escapeHtml(patient.patientIns)}</small></span></span>`;
      return canOpenClinicalRecord
        ? `<button class="result-card" type="button" data-patient-reference="${escapeHtml(patient.patientReference)}" data-patient-ins="${escapeHtml(patient.patientIns)}">${card}<span class="result-arrow" aria-hidden="true">→</span></button>`
        : `<div class="result-card">${card}<span class="result-meta">Identité administrative</span></div>`;
    }).join("");
  elements.searchResults.querySelectorAll("[data-patient-reference]").forEach(button => {
    button.addEventListener("click", () => openPatient(
      button.dataset.patientReference, button.dataset.patientIns));
  });
}

async function searchPatient(event) {
  event.preventDefault();
  clearNotice();
  state.patient = null;
  state.summary = null;
  state.encounters = [];
  state.selectedEncounterId = null;
  state.patientIns = elements.insInput.value.trim();
  persistPatientContext();
  elements.patientView.classList.add("hidden");
  elements.encounterView.classList.add("hidden");
  elements.exchangeView.classList.add("hidden");
  elements.searchResults.classList.remove("hidden");
  elements.searchResults.innerHTML = `<div class="empty-state">Recherche dans le DPI…</div>`;
  try {
    const patients = await request(`/patients/search?ins=${encodeURIComponent(state.patientIns)}`);
    renderSearchResults(patients);
  } catch (error) {
    elements.searchResults.classList.add("hidden");
    showNotice(error.message, true);
  }
}

async function openPatient(patientReference, patientIns) {
  clearNotice();
  elements.exchangeView.classList.add("hidden");
  elements.searchResults.classList.add("hidden");
  elements.patientView.classList.remove("hidden");
  elements.patientView.innerHTML = `<div class="empty-state">Chargement du dossier depuis le DPI G4…</div>`;
  try {
    const [patient, summary, encounters] = await Promise.all([
      request(`/patients/${encodeURIComponent(patientIns)}`),
      request(`/patients/${encodeURIComponent(patientIns)}/clinical-summary`),
      request(`/patients/${encodeURIComponent(patientIns)}/encounters`)
    ]);
    state.patient = patient;
    state.summary = summary;
    state.encounters = encounters;
    state.patientIns = patientIns;
    state.selectedEncounterId = summary.activeEncounter?.encounterId || null;
    state.activeTab = "overview";
    persistPatientContext(state.selectedEncounterId);
    renderPatient();
    elements.encounterView.classList.add("hidden");
  } catch (error) {
    elements.patientView.classList.add("hidden");
    showNotice(error.message, true);
  }
}

function renderPatient() {
  const patient = state.patient;
  const initials = `${patient.givenName?.[0] || ""}${patient.familyName?.[0] || ""}`;
  const tabs = [
    ["overview", "Vue d’ensemble"],
    ["encounters", "Consultations & séjours"],
    ["history", "Antécédents & allergies"],
    ["observations", "Observations"],
    ["medications", "Prescriptions"],
    ["documents", "Résultats, actes & documents"]
  ];
  elements.patientView.innerHTML = `
    <article class="patient-card">
      <header class="patient-banner">
        <div class="patient-identity"><span class="avatar">${escapeHtml(initials)}</span><div>
          <h2>${escapeHtml(patient.givenName)} ${escapeHtml(patient.familyName)}</h2>
          <p>Dossier lu à la demande depuis le DPI G4 · ${escapeHtml(hospitalNames[state.activeHospitalId] || state.activeHospitalId)}</p>
        </div></div>
        <span class="patient-ins">INS · ${escapeHtml(patient.patientIns)}</span>
      </header>
      <div class="exchange-toolbar" style="padding:14px 20px 0">
        <span class="muted">Besoin d’un document d’un autre établissement ?</span>
        <button id="new-exchange-request" class="button button-primary" type="button">Demander un document externe</button>
      </div>
      <div class="patient-facts">
        <div class="fact"><span>Date de naissance</span><strong>${escapeHtml(formatDate(patient.birthDate))}</strong></div>
        <div class="fact"><span>Sexe</span><strong>${escapeHtml(patient.gender || "Non renseigné")}</strong></div>
        <div class="fact"><span>Référence Patient G4</span><strong>${escapeHtml(patient.patientReference)}</strong></div>
        <div class="fact"><span>Établissement dossier</span><strong>${escapeHtml(hospitalNames[patient.currentHospitalId] || patient.currentHospitalId || "Non renseigné par le DPI")}</strong></div>
      </div>
      <nav class="tabs" aria-label="Sections du dossier">
        ${tabs.map(([id, title]) => `<button class="tab ${state.activeTab === id ? "active" : ""}" type="button" data-tab="${id}">${title}</button>`).join("")}
      </nav>
      <div id="tab-panel" class="tab-panel">${renderTab()}</div>
    </article>`;
  elements.patientView.querySelectorAll("[data-tab]").forEach(button => {
    button.addEventListener("click", () => {
      state.activeTab = button.dataset.tab;
      renderPatient();
    });
  });
  elements.patientView.querySelectorAll("[data-encounter-id]").forEach(button => {
    button.addEventListener("click", () => openEncounter(button.dataset.encounterId));
  });
  document.querySelector("#new-exchange-request").addEventListener("click", openExchangeForm);
}

function renderTab() {
  const summary = state.summary;
  if (state.activeTab === "overview") {
    const active = summary.activeEncounter;
    return `<div class="overview-grid">
      <section class="info-card"><h3>Allergies et alertes</h3><p>${summary.allergies.length ? summary.allergies.map(escapeHtml).join("<br>") : "Aucune allergie retournée par le DPI."}</p></section>
      <section class="info-card"><h3>Pathologies chroniques</h3><p>${summary.chronicConditions.length ? summary.chronicConditions.map(escapeHtml).join("<br>") : "Aucune pathologie retournée par le DPI."}</p></section>
      <section class="info-card"><h3>Séjour en cours</h3>${active ? encounterRow(active) : "<p>Aucun séjour en cours retourné par le DPI.</p>"}</section>
      <section class="info-card"><h3>Dernière consultation</h3>${summary.lastEncounter ? encounterRow(summary.lastEncounter) : "<p>Aucune rencontre retournée par le DPI.</p>"}</section>
    </div>`;
  }
  if (state.activeTab === "encounters") {
    return state.encounters.length
      ? state.encounters.map(encounterRow).join("")
      : `<div class="empty-state">Aucune consultation ou hospitalisation retournée par le DPI.</div>`;
  }
  if (state.activeTab === "history") {
    const conditions = state.encounters.length ? summary.chronicConditions.map(item => ({
      display: item, type: "Condition", effectiveAt: null, status: "retourné par le DPI"
    })) : [];
    return `<h2 class="section-heading">Allergies</h2>${summary.allergies.length
      ? summary.allergies.map(itemRow).join("")
      : `<div class="empty-state">Aucune allergie retournée par le DPI.</div>`}
      <h2 class="section-heading" style="margin-top:20px">Antécédents</h2>${conditions.length
      ? conditions.map(itemRow).join("")
      : `<div class="empty-state">Aucun antécédent retourné par le DPI.</div>`}`;
  }
  if (state.activeTab === "observations") return renderItems(summary.observations, "Aucune observation retournée par le DPI.");
  if (state.activeTab === "medications") return renderItems(summary.medicationRequests, "Aucune prescription retournée par le DPI.");
  return `<h2 class="section-heading">Résultats</h2>${renderItems(summary.diagnosticReports, "Aucun rapport de résultat retourné par le DPI.")}<h2 class="section-heading" style="margin-top:20px">Actes</h2>${renderItems(summary.procedures, "Aucun acte retourné par le DPI.")}<h2 class="section-heading" style="margin-top:20px">Documents</h2>${renderItems(summary.documents, "Aucun document retourné par le DPI.")}`;
}

function encounterRow(encounter) {
  const status = encounter.status === "in-progress" ? "En cours" : encounter.status === "finished" ? "Terminée" : encounter.status;
  return `<button class="result-card" type="button" data-encounter-id="${escapeHtml(encounter.encounterId)}">
    <span><span class="patient-title"><strong>${escapeHtml(encounter.type)}</strong><span class="status-chip">${escapeHtml(status)}</span></span>
      <small class="result-meta">${escapeHtml(formatDate(encounter.start))} · ${escapeHtml(encounter.practitioner || "Praticien non renseigné")} · ${escapeHtml(encounter.reason || "")}</small></span>
    <span class="result-arrow" aria-hidden="true">→</span>
  </button>`;
}

function itemRow(item) {
  if (typeof item === "string") {
    return `<div class="item-row"><span><strong>${escapeHtml(item)}</strong><small>Information retournée par le DPI</small></span></div>`;
  }
  return `<div class="item-row"><span><strong>${escapeHtml(item.display || item.type)}</strong>
    <small>${escapeHtml(item.type || "")}${item.effectiveAt ? ` · ${escapeHtml(formatDate(item.effectiveAt))}` : ""}${item.status ? ` · ${escapeHtml(item.status)}` : ""}</small></span>
    <span class="item-value">${escapeHtml([item.value, item.unit].filter(Boolean).join(" "))}</span></div>`;
}

function renderItems(items, emptyMessage) {
  return items.length ? items.map(itemRow).join("") : `<div class="empty-state">${escapeHtml(emptyMessage)}</div>`;
}

async function openEncounter(encounterId) {
  clearNotice();
  elements.encounterView.classList.remove("hidden");
  elements.encounterView.innerHTML = `<div class="empty-state">Chargement de la rencontre…</div>`;
  try {
    const detail = await request(`/encounters/${encodeURIComponent(encounterId)}?patientIns=${encodeURIComponent(state.patientIns)}&patientReference=${encodeURIComponent(state.patient.patientReference)}`);
    const encounter = detail.encounter;
    state.selectedEncounterId = encounterId;
    persistPatientContext(encounterId);
    elements.encounterView.innerHTML = `
      <article class="encounter-card">
        <div class="encounter-toolbar"><button id="back-to-record" class="button button-quiet" type="button">← Retour au dossier</button><span class="status-chip">${escapeHtml(encounter.status)}</span></div>
        <h2>${escapeHtml(encounter.type)}</h2>
        <p>${escapeHtml(formatDate(encounter.start))} · ${escapeHtml(encounter.practitioner || "Praticien non renseigné")} · ${escapeHtml(encounter.reason || "")}</p>
        <div class="overview-grid" style="margin-top:18px">
          <section class="info-card"><h3>Observations</h3>${renderItems(detail.observations, "Aucune observation pour cette rencontre.")}</section>
          <section class="info-card"><h3>Diagnostics et antécédents</h3>${renderItems(detail.conditions, "Aucun diagnostic retourné.")}</section>
          <section class="info-card"><h3>Actes</h3>${renderItems(detail.procedures, "Aucun acte retourné.")}</section>
          <section class="info-card"><h3>Prescriptions</h3>${renderItems(detail.medicationRequests, "Aucune prescription retournée.")}</section>
          <section class="info-card"><h3>Documents et résultats</h3>${renderItems([...detail.diagnosticReports, ...detail.documents], "Aucun document ou résultat retourné.")}</section>
        </div>
      </article>`;
    document.querySelector("#back-to-record").addEventListener("click", () => {
      elements.encounterView.classList.add("hidden");
      state.selectedEncounterId = state.summary.activeEncounter?.encounterId || null;
      persistPatientContext(state.selectedEncounterId);
    });
  } catch (error) {
    elements.encounterView.classList.add("hidden");
    showNotice(error.message, true);
  }
}

function statusLabel(status) {
  return ({
    PENDING: "En traitement",
    AWAITING_AUTHORIZATION: "En attente d’autorisation",
    AUTHORIZED: "Autorisé",
    REJECTED: "Refusé",
    EXPIRED: "Expiré",
    COMPLETED: "Document consulté",
    FAILED: "Échec technique"
  })[status] || status;
}

function openExchangeList() {
  window.dispatchEvent(new CustomEvent("g5:section", {detail: "exchange"}));
  state.exchangeMode = "list";
  elements.patientView.classList.add("hidden");
  elements.encounterView.classList.add("hidden");
  elements.exchangeView.classList.remove("hidden");
  elements.exchangeView.innerHTML = `
    <div class="exchange-toolbar"><h2>Mes demandes de partage</h2>
      <button class="button button-quiet" data-exchange-back type="button">Retour à l’espace patient</button>
    </div>
    <form id="exchange-filters" class="exchange-form">
      <div><label for="exchange-filter-status">Statut</label><select id="exchange-filter-status" class="field">
        <option value="">Tous les statuts</option>
        ${["PENDING","AWAITING_AUTHORIZATION","AUTHORIZED","REJECTED","EXPIRED","COMPLETED","FAILED"]
          .map(status => `<option value="${status}">${statusLabel(status)}</option>`).join("")}
      </select></div>
      <div><label for="exchange-filter-source">Établissement source</label><select id="exchange-filter-source" class="field"><option value="">Tous</option></select></div>
      <div><label for="exchange-filter-from">Créée à partir du</label><input id="exchange-filter-from" class="field" type="date"></div>
      <div><label for="exchange-filter-to">Créée jusqu’au</label><input id="exchange-filter-to" class="field" type="date"></div>
      <div class="wide"><button class="button button-primary" type="submit">Filtrer les demandes</button></div>
    </form>
    <div id="exchange-request-list" class="exchange-list"><div class="empty-state">Chargement…</div></div>`;
  elements.exchangeView.querySelector("[data-exchange-back]").addEventListener("click", () => {
    elements.exchangeView.classList.add("hidden");
    if (state.patient) elements.patientView.classList.remove("hidden");
  });
  elements.exchangeView.querySelector("#exchange-filters").addEventListener("submit", event => {
    event.preventDefault();
    loadExchangeRequests();
  });
  loadExchangeOptions().then(() => loadExchangeRequests());
}

async function loadExchangeOptions() {
  try {
    state.exchangeOptions = await request("/exchange/options");
    const source = elements.exchangeView.querySelector("#exchange-filter-source");
    if (source) {
      source.innerHTML = `<option value="">Tous</option>` +
        state.exchangeOptions.sourceHospitalIds.map(id =>
          `<option value="${escapeHtml(id)}">${escapeHtml(hospitalNames[id] || id)}</option>`).join("");
    }
  } catch (error) {
    showNotice(error.message, true);
  }
}

async function loadExchangeRequests() {
  if (!state.user || state.user.role !== "MEDECIN") return;
  const query = new URLSearchParams();
  const status = elements.exchangeView.querySelector("#exchange-filter-status")?.value;
  const source = elements.exchangeView.querySelector("#exchange-filter-source")?.value;
  const from = elements.exchangeView.querySelector("#exchange-filter-from")?.value;
  const to = elements.exchangeView.querySelector("#exchange-filter-to")?.value;
  if (status) query.set("status", status);
  if (source) query.set("sourceHospitalId", source);
  if (from) query.set("createdFrom", `${from}T00:00:00Z`);
  if (to) query.set("createdTo", `${to}T23:59:59Z`);
  try {
    state.exchangeRequests = await request(`/exchange/requests${query.size ? `?${query}` : ""}`);
    const list = elements.exchangeView.querySelector("#exchange-request-list");
    if (list) {
      list.innerHTML = state.exchangeRequests.length ? state.exchangeRequests.map(item => `
        <button class="result-card" type="button" data-exchange-request="${escapeHtml(item.requestId)}">
          <span><span class="patient-title"><strong>${escapeHtml(item.documentCategory || getExchangeCategory(item.requestId) || "Type non conservé")} · ${escapeHtml(item.patientIns)}</strong>
            <span class="status-chip">${escapeHtml(statusLabel(item.status))}</span></span>
            <small class="result-meta">Source : ${escapeHtml(hospitalNames[item.sourceHospitalId] || item.sourceHospitalId)} · ${escapeHtml(formatDate(item.createdAt))}</small>
          </span><span class="result-arrow" aria-hidden="true">→</span>
        </button>`).join("") : `<div class="empty-state">Aucune demande ne correspond aux filtres.</div>`;
      list.querySelectorAll("[data-exchange-request]").forEach(button =>
        button.addEventListener("click", () => openExchangeDetail(button.dataset.exchangeRequest)));
    }
  } catch (error) {
    const list = elements.exchangeView.querySelector("#exchange-request-list");
    if (list) list.innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
  }
}

async function openExchangeForm() {
  window.dispatchEvent(new CustomEvent("g5:section", {detail: "exchange"}));
  if (!state.patient || state.user.role !== "MEDECIN") return;
  state.exchangeMode = "new";
  elements.patientView.classList.add("hidden");
  elements.exchangeView.classList.remove("hidden");
  elements.exchangeView.innerHTML = `<div class="empty-state">Chargement des options de partage…</div>`;
  try {
    state.exchangeOptions = await request("/exchange/options");
    if (!state.exchangeOptions.sourceHospitalIds.length
        || !state.exchangeOptions.documentCategories.length) {
      elements.exchangeView.innerHTML = `
        <div class="exchange-toolbar"><h2>Nouvelle demande de partage</h2>
          <button class="button button-quiet" data-exchange-back type="button">Retour au dossier</button>
        </div>
        <div class="notice">Le catalogue des établissements sources ou des types de documents n’est pas configuré pour ce mode d’authentification.</div>`;
      elements.exchangeView.querySelector("[data-exchange-back]").addEventListener("click", () => {
        elements.exchangeView.classList.add("hidden");
        elements.patientView.classList.remove("hidden");
      });
      return;
    }
    elements.exchangeView.innerHTML = `
      <div class="exchange-toolbar"><h2>Nouvelle demande de partage</h2>
        <button class="button button-quiet" data-exchange-back type="button">Retour au dossier</button>
      </div>
      <p class="muted">Patient : ${escapeHtml(state.patient.givenName)} ${escapeHtml(state.patient.familyName)}
        · INS ${escapeHtml(state.patient.patientIns)} · Établissement demandeur :
        ${escapeHtml(hospitalNames[state.activeHospitalId] || state.activeHospitalId)}</p>
      <form id="exchange-create-form" class="exchange-form">
        <div><label for="exchange-source">Établissement source</label><select id="exchange-source" name="sourceHospitalId" class="field" required>
          ${state.exchangeOptions.sourceHospitalIds.map(id =>
            `<option value="${escapeHtml(id)}">${escapeHtml(hospitalNames[id] || id)}</option>`).join("")}
        </select></div>
        <div><label for="exchange-category">Type de document</label><select id="exchange-category" name="documentCategory" class="field" required>
          ${state.exchangeOptions.documentCategories.map(category =>
            `<option value="${escapeHtml(category)}">${escapeHtml(category.replaceAll("_", " ").toLowerCase())}</option>`).join("")}
        </select></div>
        <div class="wide"><label for="exchange-encounter">Consultation ou séjour lié (facultatif)</label>
          <select id="exchange-encounter" name="encounterId" class="field"><option value="">Aucun</option>
            ${state.encounters.map(item => `<option value="${escapeHtml(item.encounterId)}">${escapeHtml(item.type)} · ${escapeHtml(formatDate(item.start))}</option>`).join("")}
          </select></div>
        <div class="wide"><label for="exchange-reason">Justification médicale (10 à 500 caractères)</label>
          <textarea id="exchange-reason" name="reason" class="field" minlength="10" maxlength="500" required></textarea></div>
        <section class="info-card wide"><h3>Résumé avant soumission</h3><p id="exchange-summary"></p></section>
        <div class="wide"><button class="button button-primary" type="submit">Soumettre la demande</button></div>
      </form>
      <div class="notice">En mode démo, les décisions et documents sont fictifs. En mode réel, la demande reste en attente tant que le fournisseur d’autorisation n’est pas branché.</div>`;
    elements.exchangeView.querySelector("[data-exchange-back]").addEventListener("click", () => {
      elements.exchangeView.classList.add("hidden");
      elements.patientView.classList.remove("hidden");
    });
    const form = elements.exchangeView.querySelector("#exchange-create-form");
    form.addEventListener("submit", submitExchangeRequest);
    form.addEventListener("input", updateExchangeSummary);
    form.addEventListener("change", updateExchangeSummary);
    updateExchangeSummary();
  } catch (error) {
    elements.exchangeView.innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
  }
}

function updateExchangeSummary() {
  const form = elements.exchangeView.querySelector("#exchange-create-form");
  const summary = elements.exchangeView.querySelector("#exchange-summary");
  if (!form || !summary) return;
  const values = new FormData(form);
  const sourceHospitalId = values.get("sourceHospitalId");
  const category = values.get("documentCategory");
  const encounterId = values.get("encounterId");
  const encounter = state.encounters.find(item => item.encounterId === encounterId);
  summary.textContent = [
    `Patient : ${state.patient.givenName} ${state.patient.familyName} · INS ${state.patient.patientIns}`,
    `Demandeur : ${hospitalNames[state.activeHospitalId] || state.activeHospitalId}`,
    `Source : ${hospitalNames[sourceHospitalId] || sourceHospitalId}`,
    `Document : ${category}`,
    `Rencontre : ${encounter ? `${encounter.type} · ${formatDate(encounter.start)}` : "Aucune"}`,
    `Justification : ${values.get("reason") || "À renseigner"}`
  ].join("\n");
}

async function submitExchangeRequest(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const payload = {
    patientIns: state.patient.patientIns,
    patientReference: state.patient.patientReference,
    encounterId: form.get("encounterId") || null,
    sourceHospitalId: form.get("sourceHospitalId"),
    documentCategory: form.get("documentCategory"),
    reason: String(form.get("reason")).trim()
  };
  try {
    const created = await request("/exchange/requests", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    setExchangeCategory(created.requestId, payload.documentCategory);
    openExchangeDetail(created.requestId, payload.documentCategory);
  } catch (error) {
    showNotice(error.message, true);
  }
}

async function openExchangeDetail(requestId, categoryOverride = null) {
  state.currentExchangeRequestId = requestId;
  elements.exchangeView.classList.remove("hidden");
  elements.patientView.classList.add("hidden");
  elements.exchangeView.innerHTML = `<div class="empty-state">Chargement de la demande…</div>`;
  try {
    const [item, events] = await Promise.all([
      request(`/exchange/requests/${encodeURIComponent(requestId)}`),
      request(`/exchange/requests/${encodeURIComponent(requestId)}/events`)
    ]);
    const category = categoryOverride || item.documentCategory || getExchangeCategory(requestId);
    if (category) setExchangeCategory(requestId, category);
    if (!state.exchangeOptions) {
      state.exchangeOptions = await request("/exchange/options");
    }
    let documents = [];
    let documentError = "";
    if (["AUTHORIZED", "COMPLETED"].includes(item.status)
        || (state.g4Mode === "FHIR" && item.status === "AWAITING_AUTHORIZATION")) {
      try {
        if (category) {
          documents = await request(`/exchange/requests/${encodeURIComponent(requestId)}/documents?documentCategory=${encodeURIComponent(category)}`);
        } else {
          documentError = "Choisissez une catégorie de document pour continuer; le schéma ne la conserve pas.";
        }
      } catch (error) {
        documentError = error.message;
      }
    }
    elements.exchangeView.innerHTML = `
      <div class="exchange-toolbar"><h2>Détail de la demande</h2>
        <button class="button button-quiet" data-exchange-back type="button">Retour aux demandes</button>
      </div>
      <div class="overview-grid">
        <section class="info-card"><h3>Référence · ${escapeHtml(item.requestId)}</h3>
          <p>Patient INS · ${escapeHtml(item.patientIns)}<br>
          Établissement demandeur · ${escapeHtml(hospitalNames[item.targetHospitalId] || item.targetHospitalId)}<br>
          Établissement source · ${escapeHtml(hospitalNames[item.sourceHospitalId] || item.sourceHospitalId)}<br>
          Document · ${escapeHtml(category || "À sélectionner")}<br>
          Créée · ${escapeHtml(formatDate(item.createdAt))}<br>
          Statut · ${escapeHtml(statusLabel(item.status))}</p></section>
        <section class="info-card"><h3>Justification médicale</h3><p>${escapeHtml(item.reason)}</p></section>
      </div>
      <h3 class="section-heading" style="margin-top:20px">Historique</h3>
      ${events.map(entry => `<div class="exchange-event"><strong>${escapeHtml(entry.eventType.replaceAll("_", " "))}</strong>
        <small>${escapeHtml(formatDate(entry.createdAt))} · ${escapeHtml(entry.details || "")}</small></div>`).join("")}
      ${!category && (["AUTHORIZED", "COMPLETED"].includes(item.status)
          || (state.g4Mode === "FHIR" && item.status === "AWAITING_AUTHORIZATION")) ? `
        <form id="exchange-category-form" class="exchange-form">
          <div><label for="exchange-read-category">Type de document</label>
            <select id="exchange-read-category" class="field" required>
              ${state.exchangeOptions.documentCategories.map(value =>
                `<option value="${escapeHtml(value)}">${escapeHtml(value.replaceAll("_", " ").toLowerCase())}</option>`).join("")}
            </select></div>
          <div><button class="button button-primary" type="submit">Rechercher les documents</button></div>
        </form>` : ""}
      <h3 class="section-heading" style="margin-top:20px">${item.status === "AWAITING_AUTHORIZATION" ? "Documents disponibles (validation G4 à l’ouverture)" : "Document autorisé"}</h3>
      ${documents.length ? documents.map(doc => `<div class="exchange-document">
        <strong>${escapeHtml(doc.category)} · ${escapeHtml(doc.description)}</strong>
        <small>${escapeHtml(hospitalNames[doc.sourceHospitalId] || doc.sourceHospitalId)} · ${escapeHtml(formatDate(doc.issuedAt))}</small>
        <button class="button button-primary" type="button" data-open-document="${escapeHtml(doc.contentUrl)}">Consulter le document</button>
      </div>`).join("") : `<div class="empty-state">${escapeHtml(documentError || "Aucun document disponible pour cette demande ou l’autorisation n’est pas accordée.")}</div>`}
      <div id="exchange-document-content" class="exchange-document-content hidden"></div>`;
    elements.exchangeView.querySelector("[data-exchange-back]").addEventListener("click", openExchangeList);
    const categoryForm = elements.exchangeView.querySelector("#exchange-category-form");
    if (categoryForm) {
      categoryForm.addEventListener("submit", event => {
        event.preventDefault();
        const selectedCategory = elements.exchangeView.querySelector("#exchange-read-category").value;
        setExchangeCategory(requestId, selectedCategory);
        openExchangeDetail(requestId, selectedCategory);
      });
    }
    elements.exchangeView.querySelectorAll("[data-open-document]").forEach(button =>
      button.addEventListener("click", () => openExchangeDocument(button.dataset.openDocument)));
  } catch (error) {
    elements.exchangeView.innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
  }
}

async function openExchangeDocument(contentUrl) {
  try {
    const headers = new Headers();
    if (state.token) headers.set("Authorization", `Bearer ${state.token}`);
    if (state.activeHospitalId) headers.set("X-Active-Hospital-Id", state.activeHospitalId);
    const response = await fetch(contentUrl, { headers });
    if (!response.ok) throw new Error(`Impossible d’ouvrir le document (${response.status}).`);
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.target = "_blank";
    link.rel = "noopener";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    if (state.currentExchangeRequestId) {
      await openExchangeDetail(state.currentExchangeRequestId);
    }
  } catch (error) {
    showNotice(error.message, true);
  }
}

elements.loginButton.addEventListener("click", login);
elements.logoutButton.addEventListener("click", () => logout());
elements.searchForm.addEventListener("submit", searchPatient);
elements.openExchangeList.addEventListener("click", openExchangeList);
document.querySelector("#open-discharge").addEventListener("click", () => {
  window.dispatchEvent(new CustomEvent("g5:section", {detail: "discharge"}));
  window.G5Discharge.open({
    user: state.user, hospitalId: state.activeHospitalId,
    hospitalName: hospitalNames[state.activeHospitalId] || state.activeHospitalId,
    allowCreate: state.authMode === "MOCK",
    request,
    logout,
    openPatients: () => {
      elements.exchangeView.classList.add("hidden");
      window.dispatchEvent(new CustomEvent("g5:section", {detail: "patients"}));
    },
    openExchange: openExchangeList
  });
});
document.querySelectorAll("[data-workspace-nav^='rec-']").forEach(btn => {
  btn.addEventListener("click", () => {
    if (!state.user || state.user.role !== "RECEPTIONNISTE") return;
    const section = btn.getAttribute("data-workspace-nav").replace("rec-", "");
    openReceptionSection(section);
  });
});
elements.hospitalSelect.addEventListener("change", event => {
  state.activeHospitalId = event.target.value;
  sessionStorage.setItem("g5.activeHospitalId", state.activeHospitalId);
  state.patient = null;
  state.summary = null;
  state.selectedEncounterId = null;
  elements.patientView.classList.add("hidden");
  elements.encounterView.classList.add("hidden");
  elements.exchangeView.classList.add("hidden");
  elements.searchResults.classList.add("hidden");
  clearNotice();
  persistPatientContext();
  if (state.user.role === "MEDECIN") loadExchangeRequests();
});

window.G5PatientContext = {
  storageKey: CONTEXT_STORAGE_KEY,
  getCurrent: () => {
    const value = sessionStorage.getItem(CONTEXT_STORAGE_KEY);
    return value ? JSON.parse(value) : null;
  }
};

initialize();
