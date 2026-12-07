// Workspace navigation around the existing HDE and Medical Scribe components.
(() => {
  let context = null, role = '', panel = null, frame = null, hidden = [];
  const sidebar = document.querySelector('#professional-sidebar');
  const button = document.querySelector('#nav-scribe');
  const patients = document.querySelector('#nav-patients');
  const exchange = document.querySelector('#open-exchange-list');
  const navigation = document.querySelectorAll('[data-workspace-nav]');

  function active(section) {
    navigation.forEach(item => {
      const selected = item.getAttribute('data-workspace-nav') === section;
      item.classList.toggle('active', selected);
      item.setAttribute('aria-current', selected ? 'page' : 'false');
    });
  }

  function updateContext() {
    button.classList.toggle('hidden', role !== 'MEDECIN');
    button.disabled = role !== 'MEDECIN' || !context?.encounterId;
    button.title = button.disabled ? 'Ouvrez un dossier patient puis une consultation.' : 'Dicter et rédiger le compte rendu';
    document.querySelector('#sidebar-patient-ins').textContent = context?.patientIns || 'Aucun patient sélectionné';
    document.querySelector('#sidebar-encounter').textContent = context?.encounterId || 'Ouvrez un dossier puis une consultation.';
  }

  window.addEventListener('g5:session', event => {
    const user = event.detail;
    role = user?.role || '';
    sidebar.classList.toggle('hidden', !user);
    document.body.classList.toggle('professional', !!user);
    document.querySelector('#sidebar-user-name').textContent = user?.displayName || 'Professionnel de santé';
    document.querySelector('#sidebar-avatar').textContent = (user?.displayName || 'Professionnel Santé').split(/\s+/).slice(0, 2).map(part => part[0]).join('');
    if (!user) { close(true); context = null; }
    active('patients');
    updateContext();
  });

  window.addEventListener('g5:patient-context', event => {
    context = event.detail;
    if (context?.currentUserRole) role = context.currentUserRole;
    updateContext();
    if (!panel) active('patients');
  });
  window.addEventListener('g5:section', event => active(event.detail));

  function close(force = false) {
    if (!panel) return true;
    const event = new Event('beforeunload', {cancelable: true});
    try { frame.contentWindow.dispatchEvent(event); } catch { /* A failed frame has no editable Scribe document. */ }
    if (!force && event.defaultPrevented && !window.confirm('Des modifications ou un enregistrement ne sont pas sauvegardés. Quitter Medical Scribe ?')) return false;
    panel.remove();
    hidden.forEach(([element, wasHidden]) => element.classList.toggle('hidden', wasHidden));
    panel = null; frame = null; hidden = [];
    active('patients');
    button.focus();
    return true;
  }

  button.addEventListener('click', () => {
    if (!context?.encounterId || role !== 'MEDECIN' || panel) return;
    const workspace = document.querySelector('#workspace-view');
    hidden = Array.from(workspace.children).map(element => [element, element.classList.contains('hidden')]);
    hidden.forEach(([element]) => element.classList.add('hidden'));
    panel = document.createElement('section');
    panel.className = 'medical-scribe-workspace';
    panel.setAttribute('aria-label', 'Assistant IA de la consultation');
    const back = document.createElement('button');
    back.type = 'button'; back.className = 'button button-quiet';
    back.textContent = '← Retour au dossier patient';
    back.addEventListener('click', () => close());
    const heading = document.createElement('header');
    heading.className = 'scribe-page-heading';
    const title = document.createElement('h1'); title.textContent = 'Assistant médical IA';
    const description = document.createElement('p'); description.textContent = 'Dictée, transcription et compte rendu · ' + context.patientIns;
    heading.append(title, description);
    frame = document.createElement('iframe');
    frame.title = 'AI Medical Scribe — consultation sélectionnée';
    frame.allow = 'microphone'; frame.className = 'medical-scribe-frame';
    frame.src = '/medical-scribe/frame.html?' + new URLSearchParams({patientIns: context.patientIns, encounterId: context.encounterId});
    panel.append(back, heading, frame);
    workspace.append(panel);
    active('scribe');
    back.focus();
  });

  patients.addEventListener('click', () => {
    if (!close()) return;
    document.querySelector('#exchange-view').classList.add('hidden');
    document.querySelector('#patient-view').classList.toggle('hidden', !context);
    active('patients');
    if (!context) document.querySelector('#ins-input').focus();
  });

  // Run before existing HDE handlers so unsaved audio/text can cancel navigation.
  const navGuards = [[exchange, 'click'], [document.querySelector('#logout-button'), 'click'], [document.querySelector('#hospital-select'), 'change']];
  const dischargeNav = document.querySelector('#open-discharge');
  if (dischargeNav) navGuards.push([dischargeNav, 'click']);
  for (const [element, type] of navGuards) {
    element.addEventListener(type, event => {
      if (!close()) {
        if (type === 'change' && context?.activeHospitalId) element.value = context.activeHospitalId;
        event.preventDefault(); event.stopImmediatePropagation();
      }
    }, true);
  }
})();
