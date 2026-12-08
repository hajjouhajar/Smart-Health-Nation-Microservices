const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const staticDir = path.resolve(__dirname, "../../main/resources/static");

function buildTestEnvironment({ loadReceptionInitially = true, dischargesShouldFail = false } = {}) {
  class El extends EventTarget {
    constructor(tag = "div", id = null, classes = [], attrs = {}) {
      super();
      this.tagName = tag.toUpperCase();
      this.id = id;
      this.classes = new Set(classes);
      this.attributes = { ...attrs };
      if (id) this.attributes.id = id;
      this.dataset = {};
      for (const [k, v] of Object.entries(attrs)) {
        if (k.startsWith("data-")) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          this.dataset[camel] = v;
        }
      }
      this.children = [];
      this.parent = null;
      this._innerHTML = "";
      this.textContent = "";
      this.value = attrs.value || "";
      this.disabled = "disabled" in attrs;
      this.hidden = "hidden" in attrs;
      this.style = {};
      this.classList = {
        contains: name => this.classes.has(name),
        add: (...names) => names.forEach(n => this.classes.add(n)),
        remove: (...names) => names.forEach(n => this.classes.delete(n)),
        toggle: (name, force) => {
          if (force === undefined) {
            if (this.classes.has(name)) { this.classes.delete(name); return false; }
            this.classes.add(name); return true;
          }
          if (force) this.classes.add(name); else this.classes.delete(name);
          return !!force;
        }
      };
      Object.defineProperty(this, "className", {
        get: () => [...this.classes].join(" "),
        set: val => { this.classes = new Set(String(val).split(/\s+/).filter(Boolean)); }
      });
      Object.defineProperty(this, "innerHTML", {
        get: () => this._innerHTML,
        set: val => {
          this._innerHTML = String(val);
          this.children = [];
          this._parseInner(this._innerHTML);
        }
      });
    }
    _parseInner(html) {
      const stack = [this];
      const tokenRe = /<\/?([a-z0-9-]+)([^>]*)>/gi;
      const selfClosing = new Set(["meta", "link", "img", "input", "br", "hr", "path", "rect", "circle", "polyline", "line"]);
      let m;
      while ((m = tokenRe.exec(html)) !== null) {
        const full = m[0];
        const tag = m[1].toLowerCase();
        if (full.startsWith("</")) {
          for (let i = stack.length - 1; i > 0; i--) {
            if (stack[i].tagName.toLowerCase() === tag) { stack.length = i; break; }
          }
          continue;
        }
        const attrStr = m[2];
        const attrs = {};
        const attrRe = /([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'))?/g;
        let am;
        while ((am = attrRe.exec(attrStr)) !== null) {
          if (am[1]) attrs[am[1]] = am[2] ?? am[3] ?? "";
        }
        const classes = (attrs.class || "").split(/\s+/).filter(Boolean);
        const child = new El(tag, attrs.id || null, classes, attrs);
        stack[stack.length - 1].append(child);
        if (!selfClosing.has(tag) && !full.endsWith("/>")) stack.push(child);
      }
    }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
    hasAttribute(k) { return k in this.attributes; }
    toggleAttribute(k, force) { if (force) this.attributes[k] = ""; else delete this.attributes[k]; }
    append(...els) { els.forEach(e => { e.parent = this; this.children.push(e); }); }
    prepend(...els) { els.forEach(e => { e.parent = this; this.children.unshift(e); }); }
    replaceChildren(...els) { this.children = []; this.append(...els); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); }
    contains(el) { return el === this || this.children.some(c => c.contains(el)); }
    focus() {}
    click() { this.dispatchEvent(new Event("click", { cancelable: true })); }
    closest(sel) { return null; }
    _match(sel) {
      if (sel.startsWith("#")) return this.id === sel.slice(1);
      if (sel.startsWith(".")) return this.classes.has(sel.slice(1));
      if (sel === "[data-workspace-nav^='rec-']" || sel === '[data-workspace-nav^="rec-"]') {
        return (this.attributes["data-workspace-nav"] || "").startsWith("rec-");
      }
      if (sel.startsWith("[") && sel.endsWith("]")) {
        return sel.slice(1, -1) in this.attributes;
      }
      return this.tagName.toLowerCase() === sel.toLowerCase();
    }
    querySelectorAll(sel) {
      const parts = sel.split(/\s+/);
      const out = [];
      const walk = node => {
        for (const c of node.children) {
          if (c._match(parts[parts.length - 1])) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      const parts = sel.split(">").map(s => s.trim());
      if (parts.length > 1) return this.querySelector(parts[parts.length - 1]);
      return this.querySelectorAll(sel)[0] || null;
    }
  }

  const html = fs.readFileSync(path.join(staticDir, "index.html"), "utf8");
  const rootDoc = new El("html");
  rootDoc.head = new El("head");
  rootDoc.body = new El("body");
  rootDoc.children.push(rootDoc.head, rootDoc.body);

  const stack = [rootDoc.body];
  const tokenRe = /<\/?([a-z0-9-]+)([^>]*)>/gi;
  const selfClosing = new Set(["meta", "link", "img", "input", "br", "hr", "path", "rect", "circle", "polyline", "line"]);
  let m;
  while ((m = tokenRe.exec(html)) !== null) {
    const full = m[0];
    const tag = m[1].toLowerCase();
    if (tag === "doctype" || tag === "!doctype" || tag === "html" || tag === "head" || tag === "body" || tag === "script" || tag === "title") continue;
    if (full.startsWith("</")) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName.toLowerCase() === tag) { stack.length = i; break; }
      }
      continue;
    }
    const attrStr = m[2];
    const attrs = {};
    const attrRe = /([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'))?/g;
    let am;
    while ((am = attrRe.exec(attrStr)) !== null) {
      if (am[1]) attrs[am[1]] = am[2] ?? am[3] ?? "";
    }
    const classes = (attrs.class || "").split(/\s+/).filter(Boolean);
    const el = new El(tag, attrs.id || null, classes, attrs);
    stack[stack.length - 1].append(el);
    if (!selfClosing.has(tag) && !full.endsWith("/>")) stack.push(el);
  }

  const document = {
    head: rootDoc.head,
    body: rootDoc.body,
    getElementById: id => rootDoc.querySelector("#" + id),
    querySelector: sel => rootDoc.querySelector(sel),
    querySelectorAll: sel => rootDoc.querySelectorAll(sel),
    createElement: tag => new El(tag)
  };

  const storage = new Map();
  const win = new EventTarget();
  win.location = { hostname: "localhost", pathname: "/", search: "", hash: "" };
  win.history = { replaceState() {} };
  win.sessionStorage = {
    getItem: k => storage.has(k) ? storage.get(k) : null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k)
  };
  win.crypto = { getRandomValues: a => a, subtle: { digest: async () => new ArrayBuffer(32) } };
  win.confirm = () => true;
  win.open = () => ({});
  win.setTimeout = () => 1;
  win.URL = { createObjectURL: () => "blob:test", revokeObjectURL: () => {} };
  win.CustomEvent = class CustomEvent extends Event { constructor(t, opts = {}) { super(t, opts); this.detail = opts.detail; } };
  win.Intl = Intl;
  win.URLSearchParams = URLSearchParams;
  win.Headers = class Headers { constructor() { this.m = new Map(); } set(k, v) { this.m.set(k.toLowerCase(), v); } };
  win.FormData = class FormData {};
  win.Event = Event;
  win.document = document;
  win.window = win;

  let currentDemoUser = "receptionist-demo";
  win.fetch = async (url, opts) => {
    if (url === "/api/v1/auth/config") {
      return { ok: true, status: 200, json: async () => ({ mode: "MOCK", g4Mode: "MOCK", mockLoginEnabled: true, oidcLoginEnabled: false }) };
    }
    if (url === "/api/v1/auth/mock-login") {
      const parsed = JSON.parse(opts.body);
      currentDemoUser = parsed.demoUserId;
      return { ok: true, status: 200, json: async () => ({ accessToken: "token-" + currentDemoUser, tokenType: "Bearer", expiresIn: 1800 }) };
    }
    if (url === "/api/v1/auth/me") {
      if (currentDemoUser === "doctor-demo") {
        return {
          ok: true, status: 200,
          json: async () => ({ userId: "doctor-100", displayName: "Dr Amine Démo", role: "MEDECIN", roles: ["MEDECIN"], hospitalIds: ["HOSPITAL-RABAT", "HOSPITAL-CASA"], activeHospitalId: null, professionalId: "INPE-DEMO-001" })
        };
      }
      return {
        ok: true, status: 200,
        json: async () => ({ userId: "reception-100", displayName: "Salma Réception", role: "RECEPTIONNISTE", roles: ["RECEPTIONNISTE"], hospitalIds: ["HOSPITAL-RABAT"], activeHospitalId: null, professionalId: "INPE-DEMO-REC-001" })
      };
    }
    if (url === "/api/v1/exchange/requests") {
      return { ok: true, status: 200, json: async () => [] };
    }
    if (url.startsWith("/api/reception/discharges")) {
      if (dischargesShouldFail) {
        return { ok: false, status: 502, json: async () => ({ status: 502, error: "Bad Gateway" }) };
      }
      return {
        ok: true, status: 200,
        json: async () => ([
          { id: 1, patientIns: "TEST-INS-001", encounterId: "ENC-DEMO-001", status: "WAITING_DEPARTURE", invoiceStatus: "NOT_CREATED", invoiceId: null },
          { id: 2, patientIns: "TEST-INS-002", encounterId: "ENC-DEMO-002", status: "WAITING_DEPARTURE", invoiceStatus: "GENERATED", invoiceId: "FAC-2026-0001" }
        ])
      };
    }
    if (url === "/api/reception/invoices") {
      return { ok: true, status: 200, json: async () => [{ id: 10, invoiceNumber: "FAC-2026-0001", patientIns: "TEST-INS-002", encounterId: "ENC-DEMO-002", totalAmount: 850, currency: "MAD" }] };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  const ctx = vm.createContext(win);
  const scripts = ["discharge/discharge-api.js", "discharge/discharge-ui.js"];
  if (loadReceptionInitially) scripts.push("reception/reception-ui.js");
  scripts.push("app.js", "medical-scribe/portal.js");
  for (const script of scripts) {
    vm.runInContext(fs.readFileSync(path.join(staticDir, script), "utf8"), ctx, { filename: script });
  }
  return { win, document, ctx };
}

test("receptionist login shows sidebar sections, renders dashboard and switches across all 5 views", async () => {
  const { document } = buildTestEnvironment();
  await new Promise(r => setTimeout(r, 20));

  document.querySelector("#demo-account").value = "receptionist-demo";
  document.querySelector("#login-button").click();
  await new Promise(r => setTimeout(r, 40));

  const receptionView = document.querySelector("#reception-view");
  assert.equal(document.querySelector("#workspace-view").classList.contains("hidden"), false);
  assert.equal(receptionView.classList.contains("hidden"), false);
  assert.equal(document.querySelector("#nav-patients").classList.contains("hidden"), true);
  assert.equal(document.querySelector("#open-discharge").classList.contains("hidden"), true);
  assert.equal(document.querySelector("#rec-nav-dashboard").classList.contains("hidden"), false);
  assert.equal(document.querySelector("#rec-nav-dashboard").classList.contains("active"), true);
  assert.equal(document.querySelector("#rec-pending-count").textContent, "2");
  assert.match(receptionView.innerHTML, /Tableau de bord accueil/);
  assert.match(receptionView.querySelector("#rec-body").innerHTML, /TEST-INS-001/);

  document.querySelector("#rec-nav-patients").click();
  assert.equal(document.querySelector("#rec-nav-patients").classList.contains("active"), true);
  assert.match(receptionView.innerHTML, /Recherche patient/);

  document.querySelector("#rec-nav-new-encounter").click();
  assert.equal(document.querySelector("#rec-nav-new-encounter").classList.contains("active"), true);
  assert.match(receptionView.innerHTML, /Nouvelle prise en charge/);

  document.querySelector("#rec-nav-invoices").click();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(document.querySelector("#rec-nav-invoices").classList.contains("active"), true);
  assert.match(receptionView.querySelector("#rec-body").innerHTML, /FAC-2026-0001/);

  document.querySelector("#logout-button").click();
  assert.equal(document.querySelector("#login-view").classList.contains("hidden"), false);
  assert.equal(receptionView.classList.contains("hidden"), true);

  document.querySelector("#demo-account").value = "doctor-demo";
  document.querySelector("#login-button").click();
  await new Promise(r => setTimeout(r, 30));

  assert.equal(document.querySelector("#nav-patients").classList.contains("hidden"), false);
  assert.equal(document.querySelector("#open-exchange-list").classList.contains("hidden"), false);
  assert.equal(document.querySelector("#open-discharge").classList.contains("hidden"), false);
  assert.equal(document.querySelector("#rec-nav-dashboard").classList.contains("hidden"), true);
  assert.equal(receptionView.classList.contains("hidden"), true);
});

test("receptionist space dynamically recovers if reception-ui.js was not preloaded or reports load error", async () => {
  const { document, ctx } = buildTestEnvironment({ loadReceptionInitially: false });
  await new Promise(r => setTimeout(r, 20));

  document.querySelector("#demo-account").value = "receptionist-demo";
  document.querySelector("#login-button").click();
  await new Promise(r => setTimeout(r, 20));

  const receptionView = document.querySelector("#reception-view");
  assert.equal(receptionView.classList.contains("hidden"), false);
  assert.equal(document.querySelector("#rec-nav-dashboard").classList.contains("active"), true);
  const injected = document.head.children.find(el => el.tagName === "SCRIPT" && el.src?.includes("/reception/reception-ui.js"));
  assert.ok(injected, "app.js should inject reception-ui.js dynamically when missing");

  // Simulate script finishing load cleanly
  vm.runInContext(fs.readFileSync(path.join(staticDir, "reception/reception-ui.js"), "utf8"), ctx, { filename: "reception/reception-ui.js" });
  injected.onload();
  await new Promise(r => setTimeout(r, 20));
  assert.match(receptionView.innerHTML, /Tableau de bord accueil/);
});

test("receptionist dashboard displays helpful French error when 8014 is unreachable", async () => {
  const { document } = buildTestEnvironment({ dischargesShouldFail: true });
  await new Promise(r => setTimeout(r, 20));

  document.querySelector("#demo-account").value = "receptionist-demo";
  document.querySelector("#login-button").click();
  await new Promise(r => setTimeout(r, 30));

  const body = document.querySelector("#reception-view").querySelector("#rec-body");
  assert.match(body.innerHTML, /port 8014.*indisponible/i);
});
