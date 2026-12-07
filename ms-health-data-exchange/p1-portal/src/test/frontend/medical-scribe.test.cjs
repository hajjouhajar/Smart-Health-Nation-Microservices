const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Exercise the integration against HDE's public context event, without changing its app.js.
class Element extends EventTarget {
  constructor(tag = 'section') {
    super(); this.tag = tag; this.children = []; this.classes = new Set(); this.attributes = {};
    this.style = {};
    this.classList = {
      contains: name => this.classes.has(name),
      add: name => this.classes.add(name),
      toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name)
    };
    if (tag === 'iframe') this.contentWindow = new EventTarget();
  }
  append(...elements) { for (const element of elements) { element.parent = this; this.children.push(element); } }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name] || null; }
  focus() {}
  remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
  click() { this.dispatchEvent(new Event('click', {cancelable: true})); }
}

function setup() {
  const window = new EventTarget();
  window.confirm = () => false;
  const workspace = new Element();
  const patient = new Element();
  const alreadyHidden = new Element(); alreadyHidden.classList.add('hidden');
  workspace.append(patient, alreadyHidden);
  const logout = new Element('button');
  const button = new Element('button'), patients = new Element('button'), exchange = new Element('button');
  button.setAttribute('data-workspace-nav', 'scribe');
  patients.setAttribute('data-workspace-nav', 'patients');
  exchange.setAttribute('data-workspace-nav', 'exchange');
  const nodes = {
    '#workspace-view': workspace, '#logout-button': logout, '#nav-scribe': button,
    '#nav-patients': patients, '#open-exchange-list': exchange,
    '#professional-sidebar': new Element(), '#sidebar-user-name': new Element(),
    '#sidebar-avatar': new Element(), '#sidebar-patient-ins': new Element(), '#sidebar-encounter': new Element(),
    '#hospital-select': new Element('select'), '#exchange-view': new Element(),
    '#patient-view': patient, '#ins-input': new Element('input')
  };
  const document = {
    body: new Element('body'),
    querySelector: selector => nodes[selector],
    querySelectorAll: () => [patients, exchange, button],
    createElement: tag => new Element(tag)
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../../main/resources/static/medical-scribe/portal.js'), 'utf8'), {window, document, Event, URLSearchParams});
  function context(detail) { const event = new Event('g5:patient-context'); event.detail = detail; window.dispatchEvent(event); }
  function session(detail) { const event = new Event('g5:session'); event.detail = detail; window.dispatchEvent(event); }
  return {window, workspace, patient, alreadyHidden, logout, button, context, session, patients, exchange, nodes, document};
}

test('only a physician with a selected encounter can open Scribe; returning preserves the HDE dossier', () => {
  const app = setup();
  app.context({currentUserRole: 'RECEPTIONNISTE', encounterId: 'encounter-fhir-demo-501'});
  assert.equal(app.button.classList.contains('hidden'), true);
  app.button.click(); assert.equal(app.workspace.children.length, 2);
  app.context({currentUserRole: 'MEDECIN'}); assert.equal(app.button.disabled, true);
  app.context({currentUserRole: 'MEDECIN', patientIns: 'INS-DEMO-001', encounterId: 'encounter-fhir-demo-501'});
  app.button.click();
  const panel = app.workspace.children[2];
  assert.equal(panel.children[2].src, '/medical-scribe/frame.html?patientIns=INS-DEMO-001&encounterId=encounter-fhir-demo-501');
  assert.equal(app.patient.classList.contains('hidden'), true);
  panel.children[0].click();
  assert.equal(app.workspace.children.length, 2);
  assert.equal(app.patient.classList.contains('hidden'), false);
  assert.equal(app.alreadyHidden.classList.contains('hidden'), true);
});

test('unsaved edits or recording can cancel both return and logout; confirmed close releases the frame', () => {
  const app = setup();
  app.context({currentUserRole: 'MEDECIN', patientIns: 'INS-DEMO-001', encounterId: 'encounter-fhir-demo-501'});
  app.button.click();
  const panel = app.workspace.children[2];
  panel.children[2].contentWindow.addEventListener('beforeunload', event => event.preventDefault());
  panel.children[0].click(); assert.equal(app.workspace.children.length, 3);
  const logoutEvent = new Event('click', {cancelable: true});
  app.logout.dispatchEvent(logoutEvent);
  assert.equal(logoutEvent.defaultPrevented, true);
  assert.equal(app.workspace.children.length, 3);
  app.window.confirm = () => true;
  panel.children[0].click();
  assert.equal(app.workspace.children.length, 2);
});

test('professional sidebar persists in Scribe, guards switching sections and resets on session expiry', () => {
  const app = setup();
  app.session({displayName: 'Dr Amine', role: 'MEDECIN'});
  assert.equal(app.document.body.classList.contains('professional'), true);
  assert.equal(app.button.disabled, true);
  app.context({currentUserRole: 'MEDECIN', patientIns: 'INS-DEMO-001', encounterId: 'encounter-fhir-demo-501', activeHospitalId: 'HOSPITAL-RABAT'});
  app.button.click();
  assert.equal(app.nodes['#professional-sidebar'].classList.contains('hidden'), false);
  assert.equal(app.button.getAttribute('aria-current'), 'page');
  const panel = app.workspace.children[2];
  panel.children[2].contentWindow.addEventListener('beforeunload', event => event.preventDefault());
  app.patients.click();
  assert.equal(app.workspace.children.length, 3);
  const change = new Event('change', {cancelable: true});
  app.nodes['#hospital-select'].value = 'HOSPITAL-CASA';
  app.nodes['#hospital-select'].dispatchEvent(change);
  assert.equal(change.defaultPrevented, true);
  assert.equal(app.nodes['#hospital-select'].value, 'HOSPITAL-RABAT');
  app.session(null);
  assert.equal(app.workspace.children.length, 2);
  assert.equal(app.document.body.classList.contains('professional'), false);
  assert.equal(app.nodes['#professional-sidebar'].classList.contains('hidden'), true);
});
