'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));
const dt = (ts) => (ts ? new Date(Number(ts)).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—');

const S = { status: null, info: null, clients: [], devices: [], logs: [], stats: null, view: 'dash', editing: null,
  clientQuery: '', logQuery: '', logType: '',
  deviceClient: null, devicePending: [], expandedClient: null, deviceQuery: '', editingDevice: null,
  factory: { status: null, building: false, dist: null, artifacts: [] },
  keygen: { status: null, list: [], lastKey: '', lastLid: '', clientId: null, revokes: [], query: '', page: 1 },
  relay: { configured: false, url: '', posts: [], unknown: [], error: '', busy: false, lastOk: 0, picks: {}, timer: null,
    query: '', pageUnknown: 1, pagePosts: 1 } };

const PAGE_SIZE = 5;

function pagerSlice(items, page) {
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const p = Math.min(Math.max(1, Math.floor(Number(page)) || 1), pages);
  return { pages, page: p, items: items.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE) };
}

const LOG_LABELS = {
  acces: ['Accès', 'ok'],
  demarrage: ['Démarrage', 'ok'],
  'demarrage-verrouille': ['Démarrage refusé', 'bad'],
  activation: ['Activation', 'ok'],
  'activation-cli': ['Activation (CLI)', 'ok'],
  'activation-cli-echouee': ['Activation CLI échouée', 'bad'],
  rattache: ['Poste rattaché', 'gold'],
  modifie: ['Appareil modifié', 'neutral'],
  bloque: ['Machine bloquée', 'bad'],
  autorise: ['Machine autorisée', 'ok'],
  supprime: ['Machine retirée', 'neutral']
};
function logLabel(result) {
  const r = LOG_LABELS[result] || [String(result || '—'), 'neutral'];
  return { label: r[0], kind: r[1] };
}
function logBadge(result) {
  const l = logLabel(result);
  return `<span class="badge ${l.kind}">${esc(l.label)}</span>`;
}
function frDate(ts) {
  return ts ? new Date(Number(ts)).toLocaleDateString('fr-FR') : '—';
}

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copié dans le presse-papiers');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast('Copié dans le presse-papiers');
  }
}

/* ============================ ECRAN LICENCE ============================ */

function renderGate() {
  const st = S.status;
  $('#shell').classList.add('hidden');
  $('#gate').classList.remove('hidden');
  $('#gate-version').textContent = 'Version ' + (S.info ? S.info.version : '?')
    + ' — exécution ' + (S.info ? S.info.releaseName : '?')
    + (S.info && S.info.portable ? ' (sans installation)' : '');

  const code = st.machineCode || '(illisible)';
  const codeBox = `
    <p class="lbl-strong">Code machine de ce PC</p>
    <div class="code-box"><code id="mcode">${esc(code)}</code><button class="ghost" id="btn-copy">Copier</button></div>`;
  const form = `
    <label class="lbl-strong">Clé de licence reçue</label>
    <textarea class="key" id="key-input" placeholder="SASSO1.xxxxx.xxxxx"></textarea>
    <div class="form-actions mt12">
      <button class="primary" id="btn-activate">Activer la licence</button>
      <button class="ghost" id="btn-paste">Coller</button>
    </div>`;

  let body = '';
  const alerts = [...(st.errors || []), ...(st.warnings || [])];
  if (st.activated && !st.valid) {
    $('#gate-kicker').textContent = st.trial ? 'Licence d\'évaluation terminée' : 'Licence non valable sur ce poste';
    body += alerts.map((m) => `<div class="alert ${st.errors.includes(m) ? 'bad' : 'warn'}">${esc(m)}</div>`).join('');
    body += `<div class="lock"><div class="icon">🔒</div><h2>Accès suspendu</h2>
      <p class="muted">Envoyez votre code machine à votre revendeur pour recevoir une nouvelle clé.</p></div>`;
  } else if (st.loadError && !st.activated) {
    $('#gate-kicker').textContent = 'Licence non reconnue sur ce poste';
    body += `<div class="alert bad">${esc(st.loadError)}</div>`;
    if (st.foreign || st.hardware) body += `<div class="lock"><div class="icon">⛔</div><h2>Application verrouillée</h2>
      <p class="muted">Cette copie de SassOmar n'a pas de licence valide pour ce poste.</p></div>`;
  } else {
    $('#gate-kicker').textContent = 'Application sous licence — première activation';
    body += `<ol class="steps">
        <li>Copiez le <strong>code machine</strong> ci-dessous et envoyez-le à votre revendeur (WhatsApp, e-mail…).</li>
        <li>Vous recevez une <strong>clé SASSO1…</strong> valable uniquement pour ce code.</li>
        <li>Collez-la ci-dessous puis cliquez sur <strong>Activer</strong>. L'opération ne se fait qu'une fois.</li>
      </ol>`;
  }
  body += codeBox + form;
  $('#gate-body').innerHTML = body;
  $('#btn-copy').onclick = () => copy(code);
  $('#btn-activate').onclick = activate;
  $('#btn-paste').onclick = async () => {
    try { $('#key-input').value = await navigator.clipboard.readText(); } catch { toast('Utilisez Ctrl+V', 'bad'); }
  };
}

async function activate() {
  const btn = $('#btn-activate');
  btn.disabled = true;
  btn.textContent = 'Vérification…';
  try {
    const res = await window.sass.licence.activate($('#key-input').value);
    if (!res.ok) {
      toast(res.message, 'bad');
      if (res.machineCode) $('#mcode').textContent = res.machineCode;
      btn.disabled = false;
      btn.textContent = 'Activer la licence';
      return;
    }
    S.status = res.status;
    toast('Licence activée');
    await enterShell();
  } catch (e) {
    toast(e.message, 'bad');
    btn.disabled = false;
    btn.textContent = 'Activer la licence';
  }
}

/* ============================ CONSOLE ============================ */

async function enterShell() {
  await refreshAll();
  $('#gate').classList.add('hidden');
  $('#boot').classList.add('hidden');
  $('#shell').classList.remove('hidden');
  showView(S.view);
  paintChrome();
}

function paintChrome() {
  const st = S.status;
  const lic = st.licence || {};
  $('#side-plan').textContent = (lic.plan || '—') + (lic.customer ? ' · ' + lic.customer.name : '');
  $('#side-machine').textContent = 'Machine ' + (st.machineCode || '');
  const pill = $('#side-lic');
  if (st.free) {
    pill.className = 'lic-pill';
    pill.textContent = 'Accès libre';
  } else if (!st.valid) {
    pill.className = 'lic-pill bad';
    pill.textContent = 'Licence bloquée';
  } else if (st.trial) {
    pill.className = 'lic-pill warn';
    pill.textContent = 'Évaluation' + (st.daysLeft !== null ? ' · ' + st.daysLeft + ' j' : '');
  } else if (st.daysLeft !== null && st.daysLeft <= 30) {
    pill.className = 'lic-pill warn';
    pill.textContent = 'Expire dans ' + st.daysLeft + ' j';
  } else {
    pill.className = 'lic-pill';
    pill.textContent = lic.expires === 'Duree illimitee' ? 'Licence à durée illimitée' : 'Licence valide';
  }
  const dot = $('#status-dot');
  dot.className = 'status-dot ' + (!st.valid ? 'bad' : (st.warnings || []).length ? 'warn' : '');
  const banners = [...(st.errors || []).map((m) => ['bad', m]), ...(st.warnings || []).map((m) => ['warn', m])];
  $('#banner').innerHTML = banners.map(([k, m]) => `<div class="alert ${k}">${esc(m)}</div>`).join('');
}

function showView(view) {
  if (S.view === 'relay' && view !== 'relay') stopRelayPoll();
  if (S.view === 'devices' && view !== 'devices') {
    // Le champ de recherche ne conserve aucune saisie : on repart vierge au retour.
    const f = $('#device-filter');
    if (f) { f.value = ''; }
    S.deviceClient = null;
    S.deviceQuery = '';
    hideDeviceResults();
    syncDeviceClear();
  }
  S.view = view;
  $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $$('.view').forEach((v) => v.classList.add('hidden'));
  const map = {
    dash: ['Tableau de bord', "Vue d'ensemble de votre activité"],
    clients: ['Clients', 'Votre fichier clients, stocké sur ce PC'],
    devices: ['Appareils', 'Machines rattachées à vos clients'],
    relay: ['Relais', 'Activation à distance des postes clients'],
    factory: ['Usine', 'Compiler un SaaS hors-ligne en .exe ou .apk sous licence'],
    keygen: ['Émission', 'Générer les clés de licence de vos clients'],
    log: ['Journal', 'Historique des événements de la Console'],
    licence: ['Licence', 'Licence de cette Console et sécurité du poste'],
    settings: ['Réglages', 'Relais, données locales et informations']
  };
  $('#view-title').textContent = map[view][0];
  $('#view-sub').textContent = map[view][1];
  $('#view-' + view).classList.remove('hidden');
  if (view === 'dash') renderDash();
  if (view === 'clients') renderClients();
  if (view === 'devices') {
    renderDevices();
    window.sass.keygen.list()
      .then((list) => { S.keygen.list = list || []; if (S.view === 'devices' && !S.editingDevice) renderDevices(); })
      .catch(() => {});
  }
  if (view === 'relay') {
    renderRelay();
    startRelayPoll();
    refreshRelay();
    window.sass.keygen.list().then((list) => { S.keygen.list = list || []; }).catch(() => { S.keygen.list = []; });
  }
  if (view === 'factory') renderFactory();
  if (view === 'keygen') renderKeygen();
  if (view === 'log') refreshLogView();
  if (view === 'licence') {
    $('#lic-replace').classList.add('hidden');
    renderLicence();
  }
  if (view === 'settings') renderSettings();
}

async function refreshAll() {
  S.status = await window.sass.licence.status();
  if (!S.status.valid) { renderGate(); return false; }
  const pack = await window.sass.store.stats();
  S.stats = pack.stats;
  S.limits = pack.limits;
  S.clients = await window.sass.store.clients('');
  S.devices = await window.sass.store.devices('');
  S.logs = await window.sass.store.logs(80);
  return true;
}

async function renderDash() {
  const st = S.status;
  const l = st.licence || {};
  const used = S.devices.filter((d) => d.status === 'autorise').length;
  const blocked = S.devices.filter((d) => d.status === 'bloque').length;
  let licences = null;
  try { licences = await window.sass.keygen.list(); } catch { licences = null; }
  if (licences) S.keygen.list = licences;
  const now = Date.now();
  const active = (licences || []).filter((x) => !x.revoked && !(x.expiresAt && Number(x.expiresAt) <= now)).length;
  const cards = [
    ['Clients', S.stats ? S.stats.clients : 0, (S.limits && S.limits.clients > 0 ? 'limite ' + S.limits.clients : 'sans limite')],
    ['Machines rattachées', S.stats ? S.stats.devices : 0, blocked ? used + ' autorisée(s) · ' + blocked + ' bloquée(s)' : used + ' autorisée(s)'],
    ['Licences actives', licences ? active : '—', licences ? 'sur ' + licences.length + ' émise(s)' : 'émission indisponible'],
    ['Événements (7 jours)', S.stats ? S.stats.recent : 0, 'accès et actions enregistrés']
  ];
  $('#stat-cards').innerHTML = cards.map(([t, v, s]) =>
    `<div class="card"><span>${esc(t)}</span><strong>${esc(v)}</strong><em>${esc(s)}</em></div>`).join('')
    + `<div class="card accent"><span>Licence Console</span><strong>${esc(l.plan || '—')}</strong><em>${esc(l.expires || '')}</em></div>`;

  $('#dash-log').innerHTML = table(
    ['Heure', 'Événement', 'Client / machine', 'Détail'],
    S.logs.slice(0, 8).map((r) => [dt(r.ts), logBadge(r.result),
      esc(r.client_name || '') || (r.code ? `<span class="mono">${esc(r.code)}</span>` : '—'),
      esc(r.reason || '')])
  ) || '<tbody><tr><td class="mini">Aucun événement pour le moment. Les activations, attributions et modifications s\'afficheront ici.</td></tr></tbody>';

  const watch = (licences || []).map((x) => {
    const exp = x.expiresAt ? Number(x.expiresAt) : 0;
    const days = exp ? Math.ceil((exp - now) / 86400000) : null;
    let kind = null;
    if (x.revoked) kind = ['bad', 'Révoquée'];
    else if (days !== null && days < 0) kind = ['bad', 'Expirée'];
    else if (days !== null && days <= 30) kind = ['gold', 'Expire dans ' + days + ' j'];
    return kind ? { x, kind } : null;
  }).filter(Boolean).sort((a, b) => (a.x.expiresAt ? Number(a.x.expiresAt) : Infinity) - (b.x.expiresAt ? Number(b.x.expiresAt) : Infinity));
  $('#dash-watch').innerHTML = licences === null
    ? '<p class="mini">Liste des licences indisponible sur cette installation.</p>'
    : !licences.length
      ? '<p class="mini">Aucune licence émise pour le moment. Utilisez « Émettre une licence » pour créer la première.</p>'
      : watch.length
        ? watch.slice(0, 6).map(({ x, kind }) => `<div class="watch-row"><div><strong>${esc(x.name || '—')}</strong><span class="mini">${esc(x.lid || '')} · ${esc(x.plan || '')}${x.expiresAt ? ' · ' + frDate(x.expiresAt) : ''}</span></div><span class="badge ${kind[0]}">${esc(kind[1])}</span></div>`).join('')
          + (watch.length > 6 ? `<p class="mini mt10">… et ${watch.length - 6} autre(s) à vérifier dans l'onglet Émission.</p>` : '')
        : '<p class="mini">Rien à signaler : aucune licence expirée, révoquée ou expirant dans les 30 jours.</p>';

  const plans = (S.stats && S.stats.perPlan) || {};
  const total = Math.max(1, (S.stats && S.stats.clients) || 0);
  $('#plan-bars').innerHTML = !(S.stats && S.stats.clients)
    ? '<p class="mini">Aucun client enregistré : la répartition s\'affichera ici.</p>'
    : ['Standard', 'Pro', 'Business', 'Entreprise'].map((p) => {
      const n = plans[p] || 0;
      return `<div><div class="plan-row"><span>${p}</span><b>${n}</b></div><div class="bar"><span data-w="${((n / total) * 100).toFixed(1)}"></span></div></div>`;
    }).join('');
  // La CSP interdit l'attribut style dans le HTML genere : la largeur est appliquee via le DOM.
  $('#plan-bars').querySelectorAll('.bar > span').forEach((el) => { el.style.width = el.dataset.w + '%'; });
}

function table(headers, rows) {
  if (!rows.length) return '';
  return '<thead><tr>' + headers.map((h) => `<th>${esc(h)}</th>`).join('') + '</tr></thead><tbody>'
    + rows.map((r) => '<tr>' + r.map((c) => `<td>${c}</td>`).join('') + '</tr>').join('') + '</tbody>';
}

/* ---------- clients ---------- */

function clientFilterMatch(c, q) {
  const t = normText(q).trim();
  if (!t) return true;
  if (clientMatches(c, t)) return true;
  const hay = [c.name, c.city, c.plan, c.note, c.status === 'suspendu' ? 'suspendu' : 'actif', c.phone].join(' ');
  return normText(hay).includes(t);
}

function renderClients() {
  const q = S.clientQuery;
  const list = S.clients.filter((c) => clientFilterMatch(c, q));
  const rows = list.map((c) => {
    const devs = S.devices.filter((d) => d.client_id === c.id);
    const blocked = devs.filter((d) => d.status === 'bloque').length;
    const devCell = devs.length
      ? `<button class="link" data-devices="${c.id}" title="Voir ces machines dans l'onglet Appareils">${devs.length} machine${devs.length > 1 ? 's' : ''}${blocked ? ' · ' + blocked + ' bloquée' + (blocked > 1 ? 's' : '') : ''}</button>`
      : '<span class="mini">aucune</span>';
    return [
      `<b>${esc(c.name)}</b>${c.city ? `<div class="mini">${esc(c.city)}</div>` : ''}${c.note ? `<div class="note-line" title="${esc(c.note)}">${esc(c.note)}</div>` : ''}`,
      `<span class="mono">${esc(c.phone || '—')}</span>`,
      `<span class="badge gold">${esc(c.plan)}</span>`,
      devCell,
      c.status === 'actif' ? '<span class="badge ok">actif</span>' : '<span class="badge bad">suspendu</span>',
      `<button class="link" data-edit="${c.id}">Modifier</button>
       <button class="link" data-toggle="${c.id}">${c.status === 'actif' ? 'Suspendre' : 'Réactiver'}</button>
       <button class="link del" data-del="${c.id}">Supprimer</button>`
    ];
  });
  const t = $('#clients-table');
  t.innerHTML = table(['Client', 'Téléphone', 'Formule', 'Machines', 'Statut', 'Actions'], rows);
  $('#clients-count').textContent = S.clients.length
    ? (q.trim() ? list.length + ' client(s) trouvé(s) sur ' + S.clients.length : S.clients.length + ' client(s) enregistré(s)')
    : '';
  const empty = $('#clients-empty');
  if (!list.length) {
    empty.innerHTML = S.clients.length
      ? `<strong>Aucun client ne correspond à « ${esc(q.trim())} »</strong><span>Modifiez ou videz la recherche pour retrouver vos fiches.</span>`
      : '<strong>Aucun client pour le moment</strong><span>Cliquez sur « Nouveau client » pour enregistrer votre première fiche.</span>';
  }
  empty.classList.toggle('hidden', list.length > 0);
  t.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => openClientForm(Number(b.dataset.edit))));
  t.querySelectorAll('[data-del]').forEach((b) => (b.onclick = () => removeClient(Number(b.dataset.del))));
  t.querySelectorAll('[data-toggle]').forEach((b) => (b.onclick = () => toggleClientStatus(Number(b.dataset.toggle))));
  t.querySelectorAll('[data-devices]').forEach((b) => (b.onclick = () => {
    showView('devices');
    pickDeviceClient(Number(b.dataset.devices));
  }));
}

function openClientForm(id) {
  const c = id ? S.clients.find((x) => x.id === id) : null;
  S.editing = c ? c.id : null;
  $('#client-form').classList.remove('hidden');
  $('#client-form-title').textContent = c ? 'Modifier la fiche client' : 'Nouveau client';
  $('#c-name').value = c ? c.name : '';
  $('#c-phone').value = c ? c.phone : '';
  $('#c-city').value = c ? c.city : '';
  $('#c-plan').value = c ? c.plan : 'Standard';
  $('#c-status').value = c ? c.status : 'actif';
  $('#c-note').value = c ? c.note : '';
  $('#client-form').scrollIntoView({ block: 'nearest' });
  $('#c-name').focus();
}

function closeClientForm() {
  S.editing = null;
  $('#client-form').classList.add('hidden');
}

async function saveClient() {
  const name = $('#c-name').value.trim();
  if (!name) { toast('Le nom du client est obligatoire', 'bad'); $('#c-name').focus(); return; }
  try {
    const payload = {
      id: S.editing,
      name, phone: $('#c-phone').value, city: $('#c-city').value,
      plan: $('#c-plan').value, status: $('#c-status').value, note: $('#c-note').value
    };
    const wasEditing = Boolean(S.editing);
    const saved = await window.sass.store.saveClient(payload);
    if (wasEditing) S.clients = S.clients.map((c) => (c.id === saved.id ? saved : c));
    else S.clients.unshift(saved);
    closeClientForm();
    toast(wasEditing ? 'Fiche mise à jour' : 'Client ajouté');
    S.stats = (await window.sass.store.stats()).stats;
    renderClients();
    renderDash();
  } catch (e) { toast(e.message, 'bad'); }
}

async function toggleClientStatus(id) {
  const c = S.clients.find((x) => x.id === id);
  if (!c) return;
  const next = c.status === 'actif' ? 'suspendu' : 'actif';
  if (next === 'suspendu' && !confirm('Suspendre le client « ' + c.name + ' » ?\nLa fiche reste enregistrée, vous pourrez le réactiver à tout moment.')) return;
  try {
    const saved = await window.sass.store.saveClient({ ...c, status: next });
    S.clients = S.clients.map((x) => (x.id === saved.id ? saved : x));
    if (S.editing === id) $('#c-status').value = next;
    toast(next === 'actif' ? 'Client réactivé' : 'Client suspendu');
    renderClients();
    S.stats = (await window.sass.store.stats()).stats;
    renderDash();
  } catch (e) { toast(e.message, 'bad'); }
}

async function removeClient(id) {
  const c = S.clients.find((x) => x.id === id);
  if (!c) return;
  if (!confirm('Supprimer définitivement la fiche « ' + c.name + ' » et ses machines ?\nCette action est irréversible.')) return;
  try {
    await window.sass.store.deleteClient(id);
  } catch (e) { toast(e.message, 'bad'); return; }
  S.clients = S.clients.filter((x) => x.id !== id);
  S.devices = S.devices.filter((d) => d.client_id !== id);
  if (S.editing === id) closeClientForm();
  if (S.deviceClient === id) { S.deviceClient = null; $('#device-filter').value = ''; syncDeviceClear(); }
  if (S.expandedClient === id) S.expandedClient = null;
  toast('Client supprimé');
  S.stats = (await window.sass.store.stats()).stats;
  S.logs = await window.sass.store.logs(80);
  renderClients();
  renderDash();
}

/* ---------- devices ---------- */

function normText(v) {
  return String(v === null || v === undefined ? '' : v).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function clientMatches(c, q) {
  const t = normText(q).trim();
  if (!t) return true;
  const digits = t.replace(/\D+/g, '');
  const local = digits.replace(/^0+/, '');
  const phone = String(c.phone || '').replace(/\D+/g, '');
  return normText(c.name).includes(t)
    || (digits.length >= 2 && phone.includes(digits))
    || (local.length >= 2 && phone.includes(local));
}

function deviceClient() {
  return S.clients.find((c) => c.id === S.deviceClient) || null;
}

function renderDevices() {
  const picked = deviceClient();
  if (!picked) S.deviceClient = null;
  $('#device-selected').classList.toggle('hidden', !picked);
  if (picked) {
    $('#device-selected-name').textContent = picked.name;
    $('#device-selected-phone').textContent = picked.phone || 'Sans numéro';
  }
  const q = S.deviceQuery;
  const clients = S.clients.filter((c) => !q.trim() || clientMatches(c, q));
  if (S.expandedClient && !clients.some((c) => c.id === S.expandedClient)) S.expandedClient = null;
  if (!S.expandedClient) S.editingDevice = null;
  let html = '';
  if (clients.length) {
    html = '<thead><tr><th>Client</th><th>Téléphone</th><th>Machines</th></tr></thead><tbody>';
    for (const c of clients) {
      const devs = S.devices.filter((d) => d.client_id === c.id);
      const open = S.expandedClient === c.id;
      html += `<tr class="cli-row${open ? ' open' : ''}" data-client="${c.id}">`
        + `<td><span class="chev">${open ? '▾' : '▸'}</span><b>${esc(c.name)}</b>${c.city ? `<div class="mini">${esc(c.city)}</div>` : ''}</td>`
        + `<td>${esc(c.phone || '—')}</td>`
        + `<td><span class="badge ${devs.length ? 'ok' : 'neutral'}">${devs.length} machine${devs.length > 1 ? 's' : ''}</span></td></tr>`;
      if (open) html += deviceSubRow(devs);
    }
    html += '</tbody>';
  }
  const t = $('#devices-table');
  t.innerHTML = html;
  $('#devices-empty').classList.toggle('hidden', clients.length > 0);
  t.querySelectorAll('.cli-row').forEach((tr) => (tr.onclick = () => toggleClientDevices(Number(tr.dataset.client))));
  t.querySelectorAll('[data-rm]').forEach((b) => (b.onclick = (e) => {
    e.stopPropagation();
    removeDevice(Number(b.dataset.rm));
  }));
  t.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = (e) => {
    e.stopPropagation();
    startDeviceEdit(Number(b.dataset.edit));
  }));
  t.querySelectorAll('[data-edit-cancel]').forEach((b) => (b.onclick = (e) => {
    e.stopPropagation();
    S.editingDevice = null;
    renderDevices();
  }));
  t.querySelectorAll('[data-edit-save]').forEach((b) => (b.onclick = (e) => {
    e.stopPropagation();
    saveDeviceEdit(Number(b.dataset.editSave));
  }));
  const editCode = $('#de-code');
  if (editCode) {
    ['#de-code', '#de-label'].forEach((sel) => {
      $(sel).onkeydown = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); saveDeviceEdit(S.editingDevice); }
        if (e.key === 'Escape') { S.editingDevice = null; renderDevices(); }
      };
    });
  }
}

function platformSelect(value) {
  const opts = ['Windows', 'Android', 'macOS', 'Autre'];
  const cur = String(value || 'Windows');
  return (opts.includes(cur) ? opts : [cur, ...opts])
    .map((p) => `<option${p === cur ? ' selected' : ''}>${esc(p)}</option>`).join('');
}

function licenceForMachine(code) {
  const up = String(code || '').trim().toUpperCase();
  if (!up) return { active: false, expired: false, revoked: false };
  let expired = false;
  let revoked = false;
  for (const l of S.keygen.list || []) {
    const covered = (l.machines || []).some((m) => m && m !== '*' && String(m).toUpperCase() === up);
    if (!covered) continue;
    if (l.revoked) { revoked = true; continue; }
    const exp = l.expiresAt ? Number(l.expiresAt) : 0;
    if (exp && exp <= Date.now()) { expired = true; continue; }
    return { active: true, expired: false, revoked: false, licence: l };
  }
  return { active: false, expired, revoked };
}

function licenceBadge(code) {
  const st = licenceForMachine(code);
  if (st.active) return '<span class="badge ok" title="Licence active">activée</span>';
  const title = st.expired ? 'Licence expirée' : st.revoked ? 'Licence révoquée' : 'Aucune licence active pour cette machine';
  return `<span class="badge neutral" title="${title}">non activée</span>`;
}

function deviceSubRow(devs) {
  if (!devs.length) return '<tr class="dev-sub"><td colspan="3"><div class="sub-empty">Aucune machine rattachée à ce client.</div></td></tr>';
  const rows = devs.map((d) => {
    const editing = S.editingDevice === d.id;
    let out = '<tr>'
      + `<td><span class="mono">${esc(d.code)}</span></td>`
      + `<td>${esc(d.label || '—')}</td>`
      + `<td>${esc(d.platform || '—')}</td>`
      + `<td>${licenceBadge(d.code)}</td>`
      + `<td>${dt(d.last_seen || d.first_seen)}</td>`
      + `<td><button class="link" data-edit="${d.id}">Modifier</button>`
      + ` <button class="link del" data-rm="${d.id}">Retirer</button></td></tr>`;
    if (editing) {
      out += '<tr class="dev-edit"><td colspan="6"><div class="dev-edit-row">'
        + `<label class="dev-field">Code machine *<input id="de-code" maxlength="40" value="${esc(d.code)}"></label>`
        + `<label class="dev-field">Libellé<input id="de-label" maxlength="60" value="${esc(d.label || '')}" placeholder="PC bureau"></label>`
        + `<label class="dev-field">Système<select id="de-platform">${platformSelect(d.platform)}</select></label>`
        + `<div class="dev-edit-actions"><button type="button" class="primary" data-edit-save="${d.id}">Enregistrer</button>`
        + '<button type="button" class="ghost" data-edit-cancel>Annuler</button></div>'
        + '</div></td></tr>';
    }
    return out;
  }).join('');
  return '<tr class="dev-sub"><td colspan="3"><div class="sub-wrap"><table class="sub-table">'
    + '<thead><tr><th>Code machine</th><th>Libellé</th><th>Système</th><th>Licence</th><th>Dernière activité</th><th>Actions</th></tr></thead>'
    + `<tbody>${rows}</tbody></table></div></td></tr>`;
}

function startDeviceEdit(id) {
  const d = S.devices.find((x) => x.id === id);
  if (!d) return;
  S.editingDevice = id;
  renderDevices();
  const el = $('#de-label');
  if (el) el.focus();
}

async function saveDeviceEdit(id) {
  if (S.editingDevice !== id) return;
  const d = S.devices.find((x) => x.id === id);
  if (!d) return;
  const code = $('#de-code').value.trim().toUpperCase();
  if (!/^[A-Z0-9-]{4,}$/.test(code)) {
    toast('Code machine invalide (ex : ABCD-EFGH-IJKL-MNOP)', 'bad');
    $('#de-code').focus();
    return;
  }
  try {
    const row = await window.sass.store.updateDevice({
      id, code, label: $('#de-label').value, platform: $('#de-platform').value
    });
    Object.assign(d, row);
    S.editingDevice = null;
    toast('Machine modifiée');
    S.logs = await window.sass.store.logs(80);
    renderDevices();
  } catch (e) {
    toast(e.message, 'bad');
  }
}

function toggleClientDevices(id) {
  const c = S.clients.find((x) => x.id === id);
  if (!c) return;
  S.deviceQuery = '';
  S.editingDevice = null;
  hideDeviceResults();
  if (S.deviceClient === id && S.expandedClient === id) {
    S.expandedClient = null;
    renderDevices();
    return;
  }
  S.deviceClient = id;
  $('#device-filter').value = c.name;
  syncDeviceClear();
  S.expandedClient = id;
  renderDevices();
  if (!$('#device-form').classList.contains('hidden')) paintAttachClient();
}

async function removeDevice(id) {
  const d = S.devices.find((x) => x.id === id);
  if (!confirm('Retirer la machine ' + d.code + ' ?')) return;
  await window.sass.store.deleteDevice({ id, clientId: d.client_id, code: d.code });
  S.devices = S.devices.filter((x) => x.id !== id);
  if (S.editingDevice === id) S.editingDevice = null;
  renderDevices();
}

function showDeviceResults() {
  const box = $('#device-filter-results');
  const q = $('#device-filter').value;
  const found = S.clients.filter((c) => clientMatches(c, q)).slice(0, 8);
  box.innerHTML = !S.clients.length
    ? '<div class="cs-empty">Aucun client enregistré</div>'
    : found.length
      ? found.map((c) => `<button type="button" class="cs-item" data-id="${c.id}"><span class="cs-name">${esc(c.name)}</span><span class="cs-sub">${esc(c.phone || 'Sans numéro')}</span></button>`).join('')
      : '<div class="cs-empty">Aucun client trouvé</div>';
  box.querySelectorAll('.cs-item').forEach((b) => {
    b.onmousedown = (e) => { e.preventDefault(); pickDeviceClient(Number(b.dataset.id)); };
  });
  box.classList.remove('hidden');
}

function hideDeviceResults() {
  $('#device-filter-results').classList.add('hidden');
}

function syncDeviceClear() {
  $('#btn-clear-device-filter').classList.toggle('hidden', !$('#device-filter').value);
}

function clearDeviceSearch() {
  const input = $('#device-filter');
  input.value = '';
  S.deviceClient = null;
  S.deviceQuery = '';
  syncDeviceClear();
  hideDeviceResults();
  renderDevices();
}

function pickDeviceClient(id) {
  const c = S.clients.find((x) => x.id === id);
  if (!c) return;
  S.deviceClient = id;
  S.deviceQuery = '';
  S.expandedClient = id;
  $('#device-filter').value = c.name;
  syncDeviceClear();
  hideDeviceResults();
  renderDevices();
  if (!$('#device-form').classList.contains('hidden')) paintAttachClient();
}

function paintAttachClient() {
  const c = deviceClient();
  $('#d-picked-name').textContent = c ? c.name : '—';
  $('#d-picked-phone').textContent = c ? (c.phone || 'Sans numéro') : '';
}

function paintPending() {
  const ul = $('#d-pending');
  ul.innerHTML = S.devicePending.map((m, i) => `<li><span class="mono">${esc(m.code)}</span><em>${esc([m.label, m.platform].filter(Boolean).join(' · '))}</em><button type="button" class="link del" data-rm-pending="${i}" title="Retirer">×</button></li>`).join('');
  $('#d-pending-empty').classList.toggle('hidden', S.devicePending.length > 0);
  ul.querySelectorAll('[data-rm-pending]').forEach((b) => (b.onclick = () => {
    S.devicePending.splice(Number(b.dataset.rmPending), 1);
    paintPending();
  }));
}

function showMoreMask() {
  $('#device-mask').classList.remove('hidden');
  $('#d-code').focus();
}

function addPendingMachine() {
  const code = $('#d-code').value.trim().toUpperCase();
  if (!/^[A-Z0-9-]{4,}$/.test(code)) {
    toast('Code machine invalide (ex : ABCD-EFGH-IJKL-MNOP)', 'bad');
    $('#d-code').focus();
    return false;
  }
  if (S.devicePending.some((m) => m.code === code)) {
    toast('Cette machine est déjà dans la liste', 'bad');
    return false;
  }
  S.devicePending.push({
    code,
    label: $('#d-label').value.trim().slice(0, 60),
    platform: $('#d-platform').value
  });
  $('#d-code').value = '';
  $('#d-label').value = '';
  paintPending();
  $('#d-code').focus();
  return true;
}

function openDeviceForm() {
  const c = deviceClient();
  if (!c) {
    toast('Recherchez puis sélectionnez un client', 'bad');
    $('#device-filter').focus();
    showDeviceResults();
    return;
  }
  S.devicePending = [];
  paintAttachClient();
  paintPending();
  $('#d-code').value = '';
  $('#d-label').value = '';
  $('#device-form').classList.remove('hidden');
  showMoreMask();
}

async function attachDevices() {
  const c = deviceClient();
  if (!c) { toast('Sélectionnez un client', 'bad'); return; }
  if ($('#d-code').value.trim() && !addPendingMachine()) return;
  if (!S.devicePending.length) { toast('Ajoutez au moins une machine avec +', 'bad'); showMoreMask(); return; }
  let done = 0;
  try {
    for (const m of S.devicePending) {
      const row = await window.sass.store.addDevice({ clientId: c.id, code: m.code, label: m.label, platform: m.platform });
      if (!S.devices.some((d) => d.id === row.id)) S.devices.unshift(row);
      done += 1;
    }
  } catch (e) { toast(e.message, 'bad'); paintPending(); }
  if (done) {
    S.devicePending = [];
    S.expandedClient = c.id;
    $('#device-form').classList.add('hidden');
    $('#device-mask').classList.add('hidden');
    toast(done + (done > 1 ? ' machines attachées à ' : ' machine attachée à ') + c.name);
    S.stats = (await window.sass.store.stats()).stats;
  }
  renderDevices();
}

/* ---------- usine (compilation) ---------- */

async function renderFactory() {
  const st = await window.sass.factory.status();
  S.factory.status = st;
  const el = $('#fac-status');
  if (st.available) {
    el.innerHTML = 'Chaîne d\'outils prête. Dépôt : <span class="mono tiny">' + esc(st.root) + '</span>';
    $('#fac-root-row').classList.add('hidden');
  } else {
    el.innerHTML = '<span class="badge bad">indisponible</span> ' + esc(st.reason);
    $('#fac-root-row').classList.toggle('hidden', !st.packaged);
  }
  $('#btn-fac-build').disabled = !st.available || S.factory.building;
  paintFactoryArtifacts();
}

function facLog(text, cls) {
  const pre = $('#fac-log');
  if (cls) {
    const span = document.createElement('span');
    span.className = cls;
    span.textContent = text + '\n';
    pre.appendChild(span);
  } else {
    pre.appendChild(document.createTextNode(text + '\n'));
  }
  pre.scrollTop = pre.scrollHeight;
}

function paintFactoryArtifacts() {
  const box = $('#fac-artifacts');
  const arts = S.factory.artifacts || [];
  box.innerHTML = arts.map((a) => `<div class="artifact"><span>📦</span><span class="mono">${esc(a)}</span></div>`).join('');
  $('#btn-fac-open').classList.toggle('hidden', !S.factory.dist);
}

async function startBuild() {
  const input = $('#fac-input').value;
  const name = $('#fac-name').value.trim();
  if (!input) { toast('Choisissez le dossier source du SaaS', 'bad'); return; }
  if (!name) { toast('Donnez un nom au produit', 'bad'); return; }
  const targets = [];
  if ($('#fac-nsis').checked) targets.push('nsis');
  if ($('#fac-portable').checked) targets.push('portable');
  if ($('#fac-apk').checked) targets.push('apk');
  if (!targets.length) { toast('Choisissez au moins un format (Setup, Portable ou APK)', 'bad'); return; }
  const opts = {
    input, name, targets,
    mark: $('#fac-mark').value.trim(),
    entry: $('#fac-entry').value.trim() || 'index.html',
    version: $('#fac-version').value.trim() || '1.0.0',
    obfuscate: $('#fac-obf').checked
  };
  try {
    await window.sass.factory.build(opts);
    S.factory.building = true;
    S.factory.artifacts = [];
    S.factory.dist = null;
    $('#fac-log').textContent = '';
    facLog('== Compilation de « ' + name + ' » ==', 'ok');
    $('#btn-fac-build').disabled = true;
    $('#btn-fac-cancel').classList.remove('hidden');
    $('#btn-fac-open').classList.add('hidden');
    paintFactoryArtifacts();
  } catch (e) { toast(e.message, 'bad'); }
}

function onFactoryDone(res) {
  S.factory.building = false;
  $('#btn-fac-build').disabled = !(S.factory.status && S.factory.status.available);
  $('#btn-fac-cancel').classList.add('hidden');
  if (res.code === 0) {
    S.factory.dist = res.dist;
    S.factory.artifacts = res.artifacts || [];
    facLog('== Terminé : ' + (res.artifacts || []).length + ' fichier(s) produit(s) ==', 'ok');
    toast('Compilation réussie');
  } else {
    facLog('== Échec (code ' + res.code + ') ==', 'err');
    if (res.error) facLog(res.error, 'err');
    toast('Compilation échouée — voir le déroulement', 'bad');
  }
  paintFactoryArtifacts();
}

/* ---------- emission (cles client) ---------- */

async function renderKeygen() {
  const st = await window.sass.keygen.status();
  S.keygen.status = st;
  $('#kg-status').innerHTML = st.available
    ? 'Clé fabricant chargée (<span class="mono">' + esc(st.kid) + '</span>). Émission active sur ce PC.'
    : '<span class="badge bad">indisponible</span> ' + esc(st.reason);
  $('#btn-kg-create').disabled = !st.available;
  if (st.available) {
    S.clients = await window.sass.store.clients('');
    S.devices = await window.sass.store.devices('');
    S.keygen.list = await window.sass.keygen.list();
    try {
      const rs = await window.sass.relay.state();
      S.keygen.revokes = rs.configured ? (rs.revokes || []) : [];
    } catch { /* relais injoignable : les ordres restent « à envoyer » */ }
    paintKgClients();
    paintKeygenTable();
  }
}

function revokeStateLines(l) {
  const orders = l.revokes || [];
  if (!orders.length) return '';
  const relay = S.keygen.revokes || [];
  return orders.map((o) => {
    const row = relay.find((r) => r.id === o.id);
    let txt;
    if (!row) txt = 'Révocation à envoyer';
    else if (o.machine === '*') {
      const codes = Object.keys(row.ackedBy || {});
      txt = codes.length ? 'Révocation diffusée — confirmée par ' + codes.join(', ') : 'Révocation en attente de confirmation';
    } else {
      txt = row.ackedAt ? 'Révoquée sur le poste' : 'Révocation en attente';
    }
    return `<div class="mini"><span class="mono">${esc(o.machine)}</span> — ${esc(txt)}</div>`;
  }).join('');
}

function kgClient() {
  return S.clients.find((c) => c.id === S.keygen.clientId) || null;
}

function paintKgClients() {
  const c = kgClient();
  if (!c) S.keygen.clientId = null;
  $('#kg-client-search').value = c ? c.name : '';
  paintKgClientInfo();
  paintKgMachines();
}

function showKgClientResults() {
  const box = $('#kg-client-results');
  const q = $('#kg-client-search').value;
  const found = S.clients.filter((c) => clientMatches(c, q)).slice(0, 8);
  box.innerHTML = !S.clients.length
    ? '<div class="cs-empty">Aucun client enregistré</div>'
    : found.length
      ? found.map((c) => `<button type="button" class="cs-item" data-id="${c.id}"><span class="cs-name">${esc(c.name)}</span><span class="cs-sub">${esc(c.phone || 'Sans numéro')}</span></button>`).join('')
      : '<div class="cs-empty">Aucun client trouvé</div>';
  box.querySelectorAll('.cs-item').forEach((b) => {
    b.onmousedown = (e) => { e.preventDefault(); pickKgClient(Number(b.dataset.id)); };
  });
  box.classList.remove('hidden');
}

function hideKgClientResults() {
  $('#kg-client-results').classList.add('hidden');
}

function pickKgClient(id) {
  const c = S.clients.find((x) => x.id === id);
  if (!c) return;
  S.keygen.clientId = id;
  $('#kg-client-search').value = c.name;
  hideKgClientResults();
  paintKgClientInfo();
  paintKgMachines();
}

function paintKgClientInfo() {
  const c = kgClient();
  $('#kg-phone').value = c ? (c.phone || '') : '';
  $('#kg-city').value = c ? (c.city || '') : '';
  if (c && c.plan) {
    const plan = $('#kg-plan');
    if ([].some.call(plan.options, (o) => o.value === c.plan)) plan.value = c.plan;
  }
}

function licensedMachines() {
  const set = new Set();
  for (const l of S.keygen.list || []) {
    if (l.revoked) continue;
    for (const m of l.machines || []) {
      if (m && m !== '*') set.add(String(m).toUpperCase());
    }
  }
  return set;
}

function paintKgMachines() {
  const client = kgClient();
  const sel = $('#kg-machine');
  const prev = sel.value;
  const owned = client ? S.devices.filter((d) => d.client_id === client.id) : [];
  const licensed = licensedMachines();
  const list = owned.filter((d) => !licensed.has(String(d.code).toUpperCase()));
  sel.innerHTML = '<option value="">— Choisir la machine —</option>'
    + list.map((d) => `<option value="${esc(d.code)}">${esc(d.code)}${d.label ? ' — ' + esc(d.label) : ''}${d.platform ? ' — ' + esc(d.platform) : ''}${d.status === 'bloque' ? ' (bloquée)' : ''}</option>`).join('');
  if (prev && list.some((d) => d.code === prev)) sel.value = prev;
  else if (list.length === 1 && list[0].status !== 'bloque') sel.value = list[0].code;
  $('#kg-machine-hint').classList.toggle('hidden', !client || list.length > 0);
  if (client && !list.length) {
    $('#kg-machine-hint-text').textContent = owned.length
      ? 'Toutes les machines de ce client ont déjà une licence.'
      : "Aucune machine enregistrée pour ce client : ajoutez-la dans l'onglet";
  }
  paintKgMachineCode();
}

function paintKgMachineCode() {
  const client = kgClient();
  const code = $('#kg-machine').value;
  const dev = client ? S.devices.find((d) => d.client_id === client.id && d.code === code) : null;
  $('#kg-code').value = dev ? dev.code : '';
  $('#kg-label').value = dev ? (dev.label || '') : '';
}

function licenceClientDevices(l) {
  const byName = S.clients.find((c) => c.name === l.name && (!l.phone || !c.phone || c.phone === l.phone)) || S.clients.find((c) => c.name === l.name);
  return byName ? S.devices.filter((d) => d.client_id === byName.id) : [];
}

function licenceMatches(l, q) {
  const t = normText(q).trim();
  if (!t) return true;
  const digits = t.replace(/\D+/g, '');
  const phone = String(l.phone || '').replace(/\D+/g, '');
  const hay = normText([
    l.lid, l.name, l.plan, l.issued, l.expires, l.note,
    (l.machines || []).join(' '),
    ...(l.revokes || []).map((o) => o.machine),
    l.revoked ? 'revoquee' : (l.trial ? 'evaluation' : 'active')
  ].join(' '));
  return hay.includes(t) || (digits.length >= 2 && phone.includes(digits));
}

function paintKeygenTable() {
  const all = S.keygen.list || [];
  const searching = Boolean(normText(S.keygen.query).trim());
  const filtered = all.filter((l) => licenceMatches(l, S.keygen.query));
  const view = pagerSlice(filtered, S.keygen.page);
  S.keygen.page = view.page;

  const rows = view.items.map((l) => {
    const devs = licenceClientDevices(l);
    const licensed = devs.filter((d) => (l.machines || []).some((m) => String(m).toUpperCase() === String(d.code).toUpperCase())).length;
    const machinesCell = `${l.used}/${l.slots}`
      + (devs.length ? `<div class="mini" title="Appareils enregistrés pour ${esc(l.name)} : ${licensed} licencié(s) sur ${devs.length}">${devs.length} appareil${devs.length > 1 ? 's' : ''} du client — ${licensed} licencié${licensed > 1 ? 's' : ''}</div>` : '');
    return [
      `<b>${esc(l.name)}</b>${l.phone ? `<div class="mini">${esc(l.phone)}</div>` : ''}`,
      `<span class="badge gold">${esc(l.plan)}</span>`,
      machinesCell,
      esc(l.expires),
      l.revoked
        ? '<span class="badge bad">révoquée</span>' + revokeStateLines(l)
        : l.trial ? '<span class="badge gold">évaluation</span>' : '<span class="badge ok">active</span>',
      `<button class="link" data-copykey="${esc(l.lid)}">Copier clé</button>
     ${l.revoked
    ? ((l.revokes || []).length ? `<button class="link" data-revoke="${esc(l.lid)}" data-resend="1">Renvoyer l'ordre</button>` : '')
    : `<button class="link del" data-revoke="${esc(l.lid)}">Révoquer</button>`}
     <button class="link del" data-del="${esc(l.lid)}" title="Supprimer de la liste">✕</button>`
    ];
  });
  $('#kg-table').innerHTML = table(['Client', 'Formule', 'Machines', 'Expiration', 'Statut', 'Actions'], rows);
  $('#kg-count').textContent = searching
    ? filtered.length + ' sur ' + all.length + ' licence' + (all.length > 1 ? 's' : '')
    : all.length + ' licence' + (all.length > 1 ? 's' : '');
  const empty = $('#kg-empty');
  empty.classList.toggle('hidden', rows.length > 0);
  if (!rows.length) {
    empty.innerHTML = searching
      ? '<strong>Aucune licence ne correspond</strong><span>Modifiez ou videz le champ de recherche.</span>'
      : '<strong>Aucune licence émise</strong><span>Créez une licence ci-dessus pour commencer.</span>';
  }
  $('#kg-pager').classList.toggle('hidden', view.pages <= 1);
  $('#kg-page-info').textContent = 'Page ' + view.page + ' / ' + view.pages;
  $('#kg-prev').disabled = view.page <= 1;
  $('#kg-next').disabled = view.page >= view.pages;
  $('#kg-table').querySelectorAll('[data-copykey]').forEach((b) => (b.onclick = () => {
    const l = S.keygen.list.find((x) => x.lid === b.dataset.copykey);
    if (l && l.lastKey) copy(l.lastKey); else toast('Aucune clé enregistrée pour cette licence', 'bad');
  }));
  $('#kg-table').querySelectorAll('[data-revoke]').forEach((b) => (b.onclick = () => revokeKey(b.dataset.revoke, b.dataset.resend === '1')));
  $('#kg-table').querySelectorAll('[data-del]').forEach((b) => (b.onclick = () => deleteKey(b.dataset.del)));
}

function showKey(key, lid, info) {
  S.keygen.lastKey = key;
  S.keygen.lastLid = lid;
  $('#kg-key').value = key;
  $('#kg-info').innerHTML = info;
  $('#btn-kg-copy').disabled = false;
  $('#btn-kg-save').disabled = false;
}

async function createKey() {
  const client = kgClient();
  if (!client) {
    toast(S.clients.length ? 'Sélectionnez un client dans la liste' : 'Aucun client enregistré : créez-le dans l\'onglet Clients', 'bad');
    if (!S.clients.length) showView('clients');
    return;
  }
  const code = $('#kg-code').value.trim().toUpperCase();
  if (!code) { toast('Choisissez la machine du client dans la liste', 'bad'); return; }
  const btn = $('#btn-kg-create');
  btn.disabled = true;
  try {
    const months = Number($('#kg-months').value);
    const created = await window.sass.keygen.create({
      name: client.name, phone: client.phone || '', city: client.city || '',
      plan: $('#kg-plan').value, slots: Number($('#kg-slots').value) || 1,
      months: Number.isFinite(months) ? months : 12
    });
    const res = await window.sass.keygen.bind({ lid: created.lid, machine: code, label: $('#kg-label').value });
    showKey(res.key, created.lid,
      'Licence <b class="mono">' + esc(created.lid) + '</b> — ' + esc(client.name) + ' (' + esc(created.plan) + '). '
      + 'Machine <span class="mono">' + esc(code) + '</span>. Expire : ' + esc(res.licence.expires) + '.');
    toast('Clé émise pour ' + code);
    S.keygen.list = await window.sass.keygen.list();
    // Les nouvelles licences sont ajoutees en fin de registre : on vide le filtre et on va sur la derniere page.
    S.keygen.query = '';
    $('#kg-filter').value = '';
    S.keygen.page = Math.max(1, Math.ceil(S.keygen.list.length / PAGE_SIZE));
    paintKeygenTable();
    $('#kg-machine').value = '';
    paintKgMachines();
  } catch (e) {
    toast(e.message, 'bad');
  } finally {
    btn.disabled = !(S.keygen.status && S.keygen.status.available);
  }
}

async function deleteKey(lid) {
  if (!confirm('Supprimer la licence ' + lid + ' de la liste ?\n\nC\'est définitif dans votre registre. Une clé déjà remise à un client reste valable sur son PC : pour la bloquer, utilisez plutôt « Révoquer ».')) return;
  try {
    await window.sass.keygen.remove(lid);
    toast('Licence supprimée de la liste');
    S.keygen.list = await window.sass.keygen.list();
    paintKeygenTable();
    paintKgMachines();
  } catch (e) { toast(e.message, 'bad'); }
}

async function revokeKey(lid, resend = false) {
  if (!resend && !confirm('Révoquer la licence ' + lid + ' ?\n\nDéfinitif : chaque poste lié sera renvoyé à l\'écran d\'activation dès son prochain contact avec le relais. Les données du client sont conservées. Pour réactiver, il faudra créer une nouvelle licence.')) return;
  try {
    const res = await window.sass.keygen.revoke(lid);
    if (res.relayError) {
      toast('Révocation enregistrée — ordres à renvoyer : ' + res.relayError, 'bad');
    } else if (res.total) {
      toast((res.note || 'Licence révoquée') + ' — ' + res.sent + ' ordre(s) de révocation déposé(s) sur le relais.');
    } else {
      toast((res.note || 'Licence révoquée') + ' — aucune machine liée : aucun ordre à envoyer.');
    }
    S.keygen.list = await window.sass.keygen.list();
    try {
      const rs = await window.sass.relay.state();
      if (rs.configured) S.keygen.revokes = rs.revokes || [];
    } catch { /* relais injoignable : statut « à envoyer » conservé */ }
    paintKeygenTable();
    paintKgMachines();
  } catch (e) { toast(e.message, 'bad'); }
}

/* ---------- relais (activation à distance) ---------- */

const RELAY_POLL_MS = 3000;
const RELAY_FRESH_MS = 15000;

function relayLicenceFor(code) {
  const now = Date.now();
  const up = String(code || '').toUpperCase();
  return (S.keygen.list || []).find((l) => !l.revoked
    && !(l.expiresAt && Number(l.expiresAt) <= now)
    && (l.machines || []).some((m) => String(m).toUpperCase() === up)) || null;
}

function relayLive(p) {
  return p.interval === 5 && typeof p.ageMs === 'number' && p.ageMs >= 0 && p.ageMs < RELAY_FRESH_MS;
}

// Temoin vert : < 15 s en mode 5 s, < 150 s en mode 60 s. « Activer » reste reserve au mode 5 s.
function relayFresh(p) {
  if (typeof p.ageMs !== 'number' || p.ageMs < 0) return false;
  if (p.interval === 5) return p.ageMs < 15000;
  if (p.interval === 60) return p.ageMs < 150000;
  return false;
}

function relayAge(ts) {
  const d = Math.max(0, Date.now() - Number(ts || 0));
  return d < 60000 ? Math.round(d / 1000) + ' s' : Math.round(d / 60000) + ' min';
}

function relayTableFocused() {
  const el = document.activeElement;
  return Boolean(el && el.closest && el.closest('#view-relay table'));
}

function relayVisibility() {
  if (S.view === 'relay' && document.visibilityState === 'visible') refreshRelay();
}

function startRelayPoll() {
  stopRelayPoll();
  S.relay.timer = setInterval(() => {
    if (S.view === 'relay' && document.visibilityState === 'visible') refreshRelay();
  }, RELAY_POLL_MS);
  document.addEventListener('visibilitychange', relayVisibility);
}

function stopRelayPoll() {
  if (S.relay.timer) { clearInterval(S.relay.timer); S.relay.timer = null; }
  document.removeEventListener('visibilitychange', relayVisibility);
}

async function refreshRelay(force) {
  const R = S.relay;
  if (R.busy) return;
  if (force) {
    const el = document.activeElement;
    if (el && el.blur && el.closest && el.closest('#view-relay table')) el.blur();
  }
  R.busy = true;
  try {
    const res = await window.sass.relay.state();
    R.configured = Boolean(res.configured);
    R.url = res.url || '';
    R.tenant = res.tenant || '';
    R.posts = res.posts || [];
    R.unknown = res.unknown || [];
    R.error = '';
    R.lastOk = Date.now();
  } catch (e) {
    R.error = e.message || 'Relais injoignable.';
  } finally {
    R.busy = false;
  }
  if (S.view === 'relay') renderRelay();
}

function renderRelay() {
  const R = S.relay;
  $('#relay-sub').textContent = R.configured
    ? 'Relais : ' + R.url + (R.tenant ? ' · espace personnel de cette Console' : '') + (R.lastOk ? ' · actualisé à ' + new Date(R.lastOk).toLocaleTimeString('fr-FR') : '')
    : 'Relais indisponible — identité personnelle non générée sur ce PC.';
  $('#relay-alert').innerHTML = R.error
    ? `<div class="alert bad">${esc(R.error)}</div>`
    : (!R.configured ? '<div class="alert warn">Sans relais, l\'activation à distance est indisponible : les clés restent activables à la main.</div>' : '');
  if (relayTableFocused()) return;

  const q = normText(R.query).trim();
  const unknownAll = R.unknown || [];
  const unknownFiltered = unknownAll.filter((u) => relayEntryMatches(u, q));
  const unk = pagerSlice(unknownFiltered, R.pageUnknown);
  R.pageUnknown = unk.page;
  const unknownRows = unk.items.map((u) => {
    const pick = Number(R.picks[u.code]) || '';
    const opts = S.clients.map((c) => `<option value="${c.id}"${Number(pick) === c.id ? ' selected' : ''}>${esc(c.name)}${c.phone ? ' — ' + esc(c.phone) : ''}</option>`).join('');
    const action = S.clients.length
      ? `<div class="relay-actions"><select class="relay-client-pick" data-code="${esc(u.code)}"><option value="">— Choisir un client —</option>${opts}</select>`
        + `<button class="primary" data-relay-attach="${esc(u.code)}">Rattacher</button></div>`
      : '<span class="mini">Créez d\'abord un client dans l\'onglet Clients.</span>';
    return [
      `<span class="mono">${esc(u.code)}</span>`,
      esc(u.app || '—') + (u.version ? ' <span class="mini">v' + esc(u.version) + '</span>' : ''),
      esc(u.platform || '—'),
      u.interval === 5 ? '<span class="badge gold">Direct 5 s</span>' : '<span class="badge neutral">Standard 60 s</span>',
      relayAge(u.last_seen),
      action
    ];
  });
  $('#relay-unknown').innerHTML = table(['Code machine', 'Application', 'Système', 'Cadence', 'Vu', 'Rattacher à un client'], unknownRows);
  const unkEmpty = $('#relay-unknown-empty');
  unkEmpty.classList.toggle('hidden', unknownRows.length > 0);
  if (!unknownRows.length) {
    unkEmpty.innerHTML = (q && unknownAll.length)
      ? '<strong>Aucun poste ne correspond</strong><span>Modifiez ou videz le champ de recherche.</span>'
      : '<strong>Aucun nouveau poste</strong><span>Un poste inconnu apparaît ici dès sa première présence au relais.</span>';
  }
  $('#relay-unknown-pager').classList.toggle('hidden', unk.pages <= 1);
  $('#relay-unknown-page').textContent = 'Page ' + unk.page + ' / ' + unk.pages;
  $('#relay-unknown-prev').disabled = unk.page <= 1;
  $('#relay-unknown-next').disabled = unk.page >= unk.pages;
  $('#relay-unknown').querySelectorAll('.relay-client-pick').forEach((s) => {
    s.onchange = () => { S.relay.picks[s.dataset.code] = Number(s.value) || ''; };
  });
  $('#relay-unknown').querySelectorAll('[data-relay-attach]').forEach((b) => {
    b.onclick = () => relayAttach(b.dataset.relayAttach);
  });

  const postsAll = R.posts || [];
  const postsFiltered = postsAll.filter((p) => relayPostMatches(p, q));
  const postView = pagerSlice(postsFiltered, R.pagePosts);
  R.pagePosts = postView.page;
  const postRows = postView.items.map((p) => {
    const lic = relayLicenceFor(p.code);
    const live = relayLive(p);
    const fresh = relayFresh(p);
    const offline = typeof p.ageMs !== 'number';
    const mode = offline
      ? '<span class="badge neutral">Hors ligne</span>'
      : p.interval === 5 ? '<span class="badge gold">Direct 5 s</span>' : '<span class="badge neutral">Standard 60 s</span>';
    const secs = offline ? '' : Math.max(0, Math.round(p.ageMs / 1000)) + ' s';
    const pres = offline ? '—' : (fresh
      ? `<span class="badge ok">vu</span> <span class="mini">${secs}</span>`
      : `<span class="badge neutral">vu</span> <span class="mini">${secs}</span>`);
    const delivery = p.pending ? '<span class="badge gold">clé en attente</span>' : '—';
    const ack = p.ack
      ? `<span class="badge ${p.ack.ok ? 'ok' : 'bad'}">${p.ack.ok ? 'acceptée' : 'refusée'}</span> <span class="mini">${esc(p.ack.message || '')}</span>`
      : '—';
    let why = '';
    if (offline) why = 'Poste hors ligne.';
    else if (!live) why = p.interval === 60
      ? 'Mode standard (60 s) : demandez au client d\'ouvrir « Être assisté » pour l\'activation à distance.'
      : 'Présence trop ancienne : actualisez, ou demandez au client d\'ouvrir « Être assisté ».';
    else if (!lic) why = 'Aucune licence active pour ce code — émettez-la dans Émission.';
    const sendTitle = why || ('Envoyer ' + lic.lid + ' (' + lic.name + ') au poste');
    const send = `<button class="primary" data-relay-send="${esc(p.code)}"${why ? ' disabled' : ''} title="${esc(sendTitle)}">Activer</button>`;
    const reset = `<button class="ghost" data-relay-reset="${esc(p.code)}" title="Effacer le secret d'installation enregistré côté relais">Réinitialiser le secret</button>`;
    return [
      `<span class="mono">${esc(p.code)}</span>`,
      p.app ? esc(p.app) + (p.version ? ' <span class="mini">v' + esc(p.version) + '</span>' : '') : '<span class="mini">—</span>',
      esc(p.platform || '—'),
      mode,
      pres,
      delivery,
      ack,
      `<div class="relay-actions">${send}${reset}</div>`
    ];
  });
  $('#relay-posts').innerHTML = table(['Code machine', 'Application', 'Système', 'Mode', 'Présence', 'Livraison', 'Accusé du poste', 'Actions'], postRows);
  const postsEmpty = $('#relay-posts-empty');
  postsEmpty.classList.toggle('hidden', postRows.length > 0);
  if (!postRows.length) {
    postsEmpty.innerHTML = (q && postsAll.length)
      ? '<strong>Aucun poste ne correspond</strong><span>Modifiez ou videz le champ de recherche.</span>'
      : '<strong>Aucun poste enregistré</strong><span>Les clients apparaissent ici dès qu\'ils ouvrent l\'application sous licence.</span>';
  }
  $('#relay-posts-pager').classList.toggle('hidden', postView.pages <= 1);
  $('#relay-posts-page').textContent = 'Page ' + postView.page + ' / ' + postView.pages;
  $('#relay-posts-prev').disabled = postView.page <= 1;
  $('#relay-posts-next').disabled = postView.page >= postView.pages;
  $('#relay-posts').querySelectorAll('[data-relay-send]').forEach((b) => {
    b.onclick = () => relaySend(b.dataset.relaySend);
  });
  $('#relay-posts').querySelectorAll('[data-relay-reset]').forEach((b) => {
    b.onclick = () => relayReset(b.dataset.relayReset);
  });
}

function relayEntryMatches(u, q) {
  if (!q) return true;
  const cadence = u.interval === 5 ? 'direct 5 s' : 'standard 60 s';
  return normText([u.code, u.app, u.version, u.platform, cadence].join(' ')).includes(q);
}

function relayPostMatches(p, q) {
  if (!q) return true;
  const mode = p.interval === 5 ? 'direct 5 s' : 'standard 60 s';
  return normText([p.code, p.app, p.version, p.platform, mode, p.ack && p.ack.message].join(' ')).includes(q);
}

async function relayAttach(code) {
  const sel = Array.from(document.querySelectorAll('#relay-unknown .relay-client-pick')).find((s) => s.dataset.code === code);
  const clientId = sel ? Number(sel.value) : 0;
  if (!clientId) return toast('Choisissez un client à rattacher.', 'bad');
  const c = S.clients.find((x) => x.id === clientId);
  if (!confirm('Rattacher le poste ' + code + ' à ' + (c ? c.name : 'ce client') + ' ?')) return;
  try {
    await window.sass.relay.attach({ code, clientId });
    delete S.relay.picks[code];
    S.devices = await window.sass.store.devices('');
    S.logs = await window.sass.store.logs(80);
    toast('Poste ' + code + ' rattaché' + (c ? ' à ' + c.name : ''));
    await refreshRelay(true);
  } catch (e) { toast(e.message, 'bad'); }
}

async function relaySend(code) {
  const lic = relayLicenceFor(code);
  if (!lic) return toast('Aucune licence active pour ce code — émettez-la dans Émission.', 'bad');
  if (!confirm('Envoyer la licence ' + lic.lid + ' (' + lic.name + ') au poste ' + code + ' ?\n\nLe poste la recevra à son prochain battement (≤ 5 s) et l\'activera automatiquement.')) return;
  try {
    await window.sass.relay.send({ code });
    toast('Licence envoyée au poste ' + code + ' — accusé en attente');
    await refreshRelay(true);
  } catch (e) { toast(e.message, 'bad'); }
}

async function relayReset(code) {
  if (!confirm('Effacer le secret d\'installation du poste ' + code + ' côté relais ?\n\nLe poste se réenregistrera à sa prochaine présence.')) return;
  try {
    await window.sass.relay.reset(code);
    delete S.relay.picks[code];
    toast('Secret du poste ' + code + ' réinitialisé');
    await refreshRelay(true);
  } catch (e) { toast(e.message, 'bad'); }
}

/* ---------- journal ---------- */

function fillLogTypes() {
  const sel = $('#log-type');
  if (sel.options.length > 1) return;
  Object.keys(LOG_LABELS).forEach((k) => {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = LOG_LABELS[k][0];
    sel.appendChild(o);
  });
}

async function refreshLogView() {
  fillLogTypes();
  S.logs = await window.sass.store.logs(Number($('#log-limit').value) || 80);
  renderLog();
}

function renderLog() {
  const q = normText(S.logQuery).trim();
  const list = S.logs.filter((r) => {
    if (S.logType && r.result !== S.logType) return false;
    if (!q) return true;
    return normText([r.result, logLabel(r.result).label, r.code, r.client_name, r.reason].join(' ')).includes(q);
  });
  const rows = list.map((r) => [
    `<span class="mono">${dt(r.ts)}</span>`,
    logBadge(r.result),
    esc(r.client_name || '—'),
    r.code ? `<span class="mono">${esc(r.code)}</span>` : '—',
    esc(r.reason || '')
  ]);
  $('#log-table').innerHTML = table(['Horodatage', 'Événement', 'Client', 'Code machine', 'Détail'], rows)
    || `<tbody><tr><td class="mini">${S.logs.length ? 'Aucun événement ne correspond au filtre.' : 'Journal vide : aucun événement enregistré pour le moment.'}</td></tr></tbody>`;
  $('#log-count').textContent = S.logs.length
    ? (list.length === S.logs.length ? S.logs.length + ' événement(s) affiché(s)' : list.length + ' événement(s) affiché(s) sur ' + S.logs.length)
    : '';
}

/* ---------- licence ---------- */

function renderLicence() {
  const st = S.status;
  const l = st.licence || {};
  const c = l.customer || {};
  const left = st.daysLeft;
  if (st.free) {
    $('#lic-details').innerHTML = `<div class="panel-head"><h3>Licence Console admin</h3><span class="badge ok">accès libre</span></div>
    <div class="kv">
      <b>Mode</b><span>Console administrateur — aucune activation requise</span>
      <b>Bénéficiaire</b><span>SassOmar Admin</span>
      <b>Formule</b><span>Admin — toutes les fonctions</span>
      <b>Limites</b><span>Aucune (clients, appareils et émissions illimités)</span>
      <b>Clé fabricant</b><span class="mono">${esc(st.vendorKey)}</span>
      <b>Emplacement</b><span>${esc(S.info && S.info.portable ? 'Application portable (dossier copiable)' : 'Installation classique')}</span>
    </div>`;
    $('#lic-bindings').innerHTML = '<tbody><tr><td class="mini">Aucune machine liée : la Console admin fonctionne sur tout PC où l\'exe est copié.</td></tr></tbody>';
    $('#lic-security').innerHTML = '<div class="kv">'
      + '<b>Émission des clés</b><span><span class="badge ok">incluse dans cette Console</span></span>'
      + '<b>Clé privée</b><span><span class="badge gold">scellée dans l\'exe à la compilation</span></span>'
      + '<b>Portée</b><span>Les clés SASSO1 signées ici ne sont valables que sur les SaaS compilés depuis le même clone</span>'
      + '</div>' + `<p class="mini mt10">Code machine de ce poste : <b class="mono">${esc(st.machineCode)}</b></p>`;
    $('#lic-actions').classList.add('hidden');
    $('#lic-replace').classList.add('hidden');
    $('#lic-free-note').classList.remove('hidden');
    return;
  }
  $('#lic-free-note').classList.add('hidden');
  $('#lic-actions').classList.remove('hidden');
  const stateBadge = !st.valid
    ? '<span class="badge bad">bloquée</span>'
    : st.trial
      ? `<span class="badge gold">évaluation${left !== null && left !== undefined ? ' · ' + left + ' j' : ''}</span>`
      : (left !== null && left !== undefined && left <= 30)
        ? `<span class="badge gold">expire dans ${left} j</span>`
        : '<span class="badge ok">valide</span>';
  const leftText = (left !== null && left !== undefined && !st.trial)
    ? ` <span class="mini">(${left >= 0 ? 'dans ' + left + ' jour(s)' : 'dépassée'})</span>` : '';
  $('#lic-details').innerHTML = `<div class="panel-head"><h3>Licence ${esc(l.lid || '')}</h3>${stateBadge}</div>
    <div class="kv">
      <b>Bénéficiaire</b><span>${esc(c.name || '—')}${c.phone ? ' · ' + esc(c.phone) : ''}</span>
      <b>Formule</b><span>${esc(l.plan || '—')} — ${l.slots || 0} machine(s) autorisée(s)</span>
      <b>Machines liées</b><span>${l.boundCount || 0} sur ${l.slots || 0} autorisée(s)</span>
      <b>Délivrée le</b><span>${esc(l.issued || '—')}</span>
      <b>Expire le</b><span>${esc(l.expires || '—')}${leftText}</span>
      <b>Fonctionnalités</b><span>${(l.features || []).map((f) => `<span class="badge gold">${esc(f)}</span>`).join(' ') || '—'}</span>
      <b>Clé fabricant</b><span class="mono">${esc(st.vendorKey)}</span>
      <b>Emplacement</b><span>${esc(S.info && S.info.portable ? 'Application portable (dossier copiable)' : 'Installation classique')}</span>
    </div>`;

  $('#lic-bindings').innerHTML = table(
    ['#', 'Code machine', 'Libellé', 'Attachée le', 'Statut'],
    (l.bindings || []).map((b, i) => [
      i + 1,
      `<span class="mono">${esc(b.machine)}</span>`,
      esc(b.label || ''),
      dt(b.at),
      b.machine === st.machineCode ? '<span class="badge ok">ce PC</span>' : b.machine === '*' ? '<span class="badge gold">toute machine</span>' : '<span class="badge neutral">autre</span>'
    ])
  ) || '<tbody><tr><td class="mini">Aucune machine listée dans cette licence.</td></tr></tbody>';

  const sec = [
    ['Signature de la licence', '<span class="badge ok">Ed25519 vérifiée</span>'],
    ['Scellement au PC', '<span class="badge ok">lié à ce matériel</span>'],
    ['Lecture matériel', st.degraded ? '<span class="badge bad">dégradée</span>' : '<span class="badge ok">normale</span>'],
    ['Contrôle', 'Au démarrage, toutes les 6 h et sur « Vérifier la licence »']
  ];
  $('#lic-security').innerHTML = '<div class="kv">' + sec.map(([k, v]) => `<b>${esc(k)}</b><span>${v}</span>`).join('') + '</div>'
    + `<p class="mini mt10">Code machine de ce poste : <b class="mono">${esc(st.machineCode)}</b></p>`;
}

/* ---------- réglages ---------- */

async function renderSettings() {
  const st = S.status;
  const l = st.licence || {};
  const info = S.info || {};
  const mode = { dev: 'Développement (non installée)', installe: 'Installée sur ce PC', portable: 'Portable (dossier copiable)', test: 'Dossier de test' }[info.releaseName] || info.releaseName || '—';
  $('#s-data-info').innerHTML = `
    <b>Dossier de données</b><span class="mono tiny">${esc(st.dataDir || '—')}</span>
    <b>Contenu</b><span>Clients, machines, journal et licence de la Console</span>
    <b>Sortie réseau</b><span>Aucune, sauf vers le relais d'activation à distance s'il est configuré</span>`;
  $('#s-about').innerHTML = `
    <b>Version</b><span>${esc(info.version || '—')}</span>
    <b>Exécution</b><span>${esc(mode)}</span>
    <b>Licence</b><span>${st.free ? 'Console admin — accès libre (aucune activation)' : esc(l.lid || '—') + ' · ' + esc(l.plan || '—') + (l.customer && l.customer.name ? ' · ' + esc(l.customer.name) : '')}</span>
    <b>Expiration</b><span>${esc(l.expires || '—')}</span>
    <b>Code machine</b><span class="mono">${esc(st.machineCode || '—')}</span>
    <b>Clé fabricant</b><span class="mono">${esc(st.vendorKey || '—')}</span>`;
  await paintRelaySettings();
}

async function paintRelaySettings() {
  try {
    const rs = await window.sass.relay.status();
    $('#s-relay-url').value = rs.url || '';
    $('#s-relay-token').value = '';
    $('#s-relay-token').placeholder = rs.hasToken
      ? 'Jeton enregistré (laisser vide pour le conserver)'
      : 'Coller ADMIN_TOKEN';
    $('#s-relay-state').textContent = rs.configured
      ? 'Configuré (' + (rs.source === 'reglages' ? 'réglages de cette Console' : 'identité personnelle de ce PC') + ') : ' + rs.url
      : "Non configuré : renseignez l'URL et le jeton (laisser vide = identité personnelle automatique).";
  } catch (e) {
    $('#s-relay-state').textContent = 'État du relais indisponible : ' + e.message;
  }
}

/* ---------- init ---------- */

async function boot() {
  try {
    S.info = await window.sass.app.info();
    S.status = await window.sass.licence.status();
    $('#boot').classList.add('hidden');
    if (!S.status.activated || !S.status.valid) {
      renderGate();
      if (S.status.activated && !S.status.valid) {
        $('#shell').classList.add('hidden');
      }
      return;
    }
    await enterShell();
  } catch (e) {
    $('#boot').textContent = 'Erreur au démarrage : ' + e.message;
  }
}

window.sass && window.sass.onLicenceChange((st) => {
  S.status = st;
  if (!st.valid) { renderGate(); toast('Licence vérifiée : accès bloqué', 'bad'); }
  else if ($('#shell').classList.contains('hidden')) { enterShell(); toast('Licence vérifiée : accès rétabli'); }
  else { paintChrome(); toast('Licence vérifiée : toujours valide'); }
});

window.sass && window.sass.factory.onProgress((p) => facLog(p.line, p.stream === 'err' ? 'err' : ''));
window.sass && window.sass.factory.onDone(onFactoryDone);

document.addEventListener('DOMContentLoaded', () => {
  $$('.tab').forEach((b) => (b.onclick = () => showView(b.dataset.view)));
  $('#btn-recheck').onclick = async () => {
    $('#btn-recheck').disabled = true;
    S.status = await window.sass.licence.refresh();
    $('#btn-recheck').disabled = false;
    if (!S.status.valid) { renderGate(); toast('Licence invalide', 'bad'); return; }
    paintChrome();
    renderLicence();
    toast('Contrôle effectué');
  };

  $('#btn-new-client').onclick = () => openClientForm(null);
  $('#btn-save-client').onclick = saveClient;
  $('#btn-cancel-client').onclick = closeClientForm;
  $('#client-form').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeClientForm(); }
    if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'BUTTON') { e.preventDefault(); saveClient(); }
  });
  $('#client-search').oninput = (e) => { S.clientQuery = e.target.value; renderClients(); };
  $('#btn-export-clients').onclick = () => exportCsv('clients');
  $('#btn-export-devices').onclick = () => exportCsv('devices');

  $('#btn-dash-client').onclick = () => { showView('clients'); openClientForm(null); };
  $('#btn-dash-issue').onclick = () => showView('keygen');
  $('#btn-dash-devices').onclick = () => showView('devices');
  $('#btn-dash-log').onclick = () => showView('log');
  $('#btn-dash-refresh').onclick = async () => {
    const ok = await refreshAll();
    if (!ok) return;
    paintChrome();
    await renderDash();
    toast('Tableau de bord actualisé');
  };

  const devFilter = $('#device-filter');
  devFilter.oninput = () => { S.deviceClient = null; S.deviceQuery = devFilter.value; syncDeviceClear(); showDeviceResults(); renderDevices(); };
  $('#btn-clear-device-filter').onclick = clearDeviceSearch;
  devFilter.onfocus = showDeviceResults;
  devFilter.onblur = () => setTimeout(hideDeviceResults, 120);
  devFilter.onkeydown = (e) => {
    if (e.key === 'Escape') { hideDeviceResults(); devFilter.blur(); return; }
    if (e.key === 'Enter') {
      const c = S.clients.filter((x) => clientMatches(x, devFilter.value))[0];
      if (c) { e.preventDefault(); pickDeviceClient(c.id); }
    }
  };
  $('#btn-clear-device-client').onclick = clearDeviceSearch;
  $('#btn-new-device').onclick = openDeviceForm;
  $('#btn-save-device').onclick = attachDevices;
  $('#btn-cancel-device').onclick = () => {
    S.devicePending = [];
    $('#device-form').classList.add('hidden');
    $('#device-mask').classList.add('hidden');
  };
  $('#btn-more-device').onclick = showMoreMask;
  $('#btn-close-mask').onclick = () => $('#device-mask').classList.add('hidden');
  $('#btn-add-pending').onclick = addPendingMachine;
  $('#d-code').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); addPendingMachine(); } };
  $('#d-label').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); addPendingMachine(); } };

  $('#btn-relay-refresh').onclick = async () => {
    $('#btn-relay-refresh').disabled = true;
    await refreshRelay();
    $('#btn-relay-refresh').disabled = false;
  };
  $('#relay-filter').oninput = (e) => {
    S.relay.query = e.target.value;
    S.relay.pageUnknown = 1;
    S.relay.pagePosts = 1;
    renderRelay();
  };
  $('#relay-unknown-prev').onclick = () => { S.relay.pageUnknown = Math.max(1, S.relay.pageUnknown - 1); renderRelay(); };
  $('#relay-unknown-next').onclick = () => { S.relay.pageUnknown += 1; renderRelay(); };
  $('#relay-posts-prev').onclick = () => { S.relay.pagePosts = Math.max(1, S.relay.pagePosts - 1); renderRelay(); };
  $('#relay-posts-next').onclick = () => { S.relay.pagePosts += 1; renderRelay(); };

  $('#btn-refresh-log').onclick = refreshLogView;
  $('#log-limit').onchange = refreshLogView;
  $('#log-search').oninput = (e) => { S.logQuery = e.target.value; renderLog(); };
  $('#log-type').onchange = (e) => { S.logType = e.target.value; renderLog(); };
  $('#btn-export-log').onclick = () => exportCsv('journal');

  $('#btn-copy-code').onclick = () => copy(S.status.machineCode);
  $('#btn-open-dir').onclick = () => window.sass.app.openDir();
  $('#btn-replace-key').onclick = () => {
    $('#lic-replace').classList.remove('hidden');
    $('#lic-replace-input').value = '';
    $('#lic-replace-input').focus();
  };
  $('#btn-lic-cancel').onclick = () => {
    $('#lic-replace').classList.add('hidden');
    $('#lic-replace-input').value = '';
  };
  $('#btn-lic-apply').onclick = async () => {
    const k = $('#lic-replace-input').value.trim();
    if (!k) { toast('Collez la nouvelle clé SASSO1', 'bad'); $('#lic-replace-input').focus(); return; }
    const ok = await doReplace(k);
    if (ok) {
      $('#lic-replace').classList.add('hidden');
      $('#lic-replace-input').value = '';
    }
  };
  $('#btn-deactivate').onclick = async () => {
    if (!confirm('Retirer la licence de cette Console ?\nElle sera verrouillée jusqu\'à la saisie d\'une nouvelle clé.')) return;
    await window.sass.licence.deactivate();
    location.reload();
  };

  $('#btn-save-relay').onclick = async () => {
    try {
      const rs = await window.sass.relay.configure({ url: $('#s-relay-url').value, token: $('#s-relay-token').value });
      toast('Relais enregistré : ' + rs.url);
      await paintRelaySettings();
    } catch (e) { toast(e.message, 'bad'); }
  };
  $('#btn-test-relay').onclick = async () => {
    const btn = $('#btn-test-relay');
    btn.disabled = true;
    try {
      const res = await window.sass.relay.state();
      if (!res.configured) toast('Relais non configuré', 'bad');
      else toast('Relais joignable — ' + (res.posts || []).length + ' poste(s) enregistré(s)');
      await paintRelaySettings();
    } catch (e) { toast(e.message, 'bad'); }
    btn.disabled = false;
  };
  $('#btn-clear-relay').onclick = async () => {
    if (!confirm("Oublier l'URL et le jeton enregistrés dans les réglages ?\nL'identité personnelle de ce PC (relais.json) redevient la configuration utilisée.")) return;
    try {
      const rs = await window.sass.relay.clearConfig();
      toast(rs.configured ? 'Réglages effacés — identité personnelle utilisée' : 'Réglages effacés — relais non configuré');
      await paintRelaySettings();
    } catch (e) { toast(e.message, 'bad'); }
  };

  $('#btn-backup').onclick = async () => {
    const btn = $('#btn-backup');
    btn.disabled = true;
    try {
      const res = await window.sass.store.backup();
      if (res && res.saved) toast('Sauvegarde enregistrée : ' + res.file);
    } catch (e) { toast(e.message, 'bad'); }
    btn.disabled = false;
  };
  $('#btn-reset').onclick = async () => {
    if (!confirm('Effacer définitivement tous les clients, leurs machines et le journal associé ?\nLa licence de cette Console et ses réglages sont conservés.')) return;
    for (const c of S.clients) await window.sass.store.deleteClient(c.id);
    S.clients = []; S.devices = []; S.logs = await window.sass.store.logs(80);
    S.stats = (await window.sass.store.stats()).stats;
    toast('Clients et appareils effacés');
    showView('dash');
  };

  /* usine */
  $('#btn-fac-pick').onclick = async () => {
    const dir = await window.sass.factory.pickInput();
    if (dir) {
      $('#fac-input').value = dir;
      if (!$('#fac-name').value) {
        const base = dir.split(/[\\/]/).pop();
        $('#fac-name').value = base.charAt(0).toUpperCase() + base.slice(1);
      }
    }
  };
  $('#btn-fac-root').onclick = async () => { await window.sass.factory.pickRoot(); renderFactory(); };
  $('#btn-fac-build').onclick = startBuild;
  $('#btn-fac-cancel').onclick = async () => { await window.sass.factory.cancel(); toast('Annulation demandée'); };
  $('#btn-fac-open').onclick = () => window.sass.factory.openDist(S.factory.dist);

  /* emission */
  $('#kg-filter').oninput = (e) => { S.keygen.query = e.target.value; S.keygen.page = 1; paintKeygenTable(); };
  $('#kg-prev').onclick = () => { S.keygen.page = Math.max(1, S.keygen.page - 1); paintKeygenTable(); };
  $('#kg-next').onclick = () => { S.keygen.page += 1; paintKeygenTable(); };
  const kgSearch = $('#kg-client-search');
  kgSearch.oninput = () => { S.keygen.clientId = null; showKgClientResults(); paintKgClientInfo(); paintKgMachines(); };
  kgSearch.onfocus = showKgClientResults;
  kgSearch.onblur = () => setTimeout(hideKgClientResults, 120);
  kgSearch.onkeydown = (e) => {
    if (e.key === 'Escape') { hideKgClientResults(); kgSearch.blur(); return; }
    if (e.key === 'Enter') {
      const c = S.clients.filter((x) => clientMatches(x, kgSearch.value))[0];
      if (c) { e.preventDefault(); pickKgClient(c.id); }
    }
  };
  $('#kg-machine').onchange = paintKgMachineCode;
  $('#btn-kg-devices').onclick = () => showView('devices');
  $('#btn-kg-create').onclick = createKey;
  $('#btn-kg-copy').onclick = () => copy(S.keygen.lastKey);
  $('#btn-kg-save').onclick = async () => {
    const res = await window.sass.keygen.saveKey({ key: S.keygen.lastKey, lid: S.keygen.lastLid });
    if (res.saved) toast('Clé enregistrée : ' + res.file);
  };
});

async function doReplace(key) {
  const res = await window.sass.licence.activate(key);
  if (!res.ok) { toast(res.message, 'bad'); return false; }
  S.status = res.status;
  toast('Nouvelle licence appliquée');
  paintChrome();
  renderLicence();
  return true;
}

async function exportCsv(kind) {
  const res = await window.sass.store.export(kind);
  if (res.saved) toast('Exporté : ' + res.file);
}

boot();
