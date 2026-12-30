'use strict';
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const S = { status: null, info: null };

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

function renderGate() {
  const st = S.status;
  const info = S.info || {};
  $('#gate').classList.remove('hidden');
  $('#boot').classList.add('hidden');
  $('#brand-name').textContent = info.product || 'Application';
  $('#brand-mark').textContent = info.mark || 'A';
  $('#gate-version').textContent = 'Version ' + (info.version || '?')
    + ' — exécution ' + (info.releaseName || '?')
    + (info.portable ? ' (sans installation)' : '');
  document.title = (info.product || 'Application') + ' — Activation';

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
  if (st.revoked && !st.valid) {
    $('#gate-kicker').textContent = 'Licence révoquée';
    body += `<div class="alert bad">${esc(st.loadError || 'Cette licence a été révoquée par le fabricant. Contactez SassOmar pour obtenir une nouvelle licence.')}</div>`;
    body += `<div class="lock"><div class="icon">⛔</div><h2>Application verrouillée</h2>
      <p class="muted">Cette licence a été révoquée par le fabricant. Vos données sont conservées : envoyez votre code machine à SassOmar pour recevoir une nouvelle licence.</p></div>`;
  } else if (st.activated && !st.valid) {
    $('#gate-kicker').textContent = st.trial ? "Licence d'évaluation terminée" : 'Licence non valable sur ce poste';
    body += alerts.map((m) => `<div class="alert ${st.errors.includes(m) ? 'bad' : 'warn'}">${esc(m)}</div>`).join('');
    body += `<div class="lock"><div class="icon">🔒</div><h2>Accès suspendu</h2>
      <p class="muted">Envoyez votre code machine à votre revendeur pour recevoir une nouvelle clé.</p></div>`;
  } else if (st.loadError && !st.activated) {
    $('#gate-kicker').textContent = 'Licence non reconnue sur ce poste';
    body += `<div class="alert bad">${esc(st.loadError)}</div>`;
    if (st.foreign || st.hardware) body += `<div class="lock"><div class="icon">⛔</div><h2>Application verrouillée</h2>
      <p class="muted">Cette copie n'a pas de licence valide pour ce poste.</p></div>`;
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
    toast('Licence activée — ouverture…');
    await window.sass.app.enter();
  } catch (e) {
    toast(e.message, 'bad');
    btn.disabled = false;
    btn.textContent = 'Activer la licence';
  }
}

async function boot() {
  try {
    S.status = await window.sass.licence.status();
    S.info = await window.sass.app.info();
  } catch (e) {
    $('#boot').textContent = 'Erreur : ' + e.message;
    return;
  }
  if (S.status.valid) {
    await window.sass.app.enter();
    return;
  }
  renderGate();
}

window.sass.onLicenceChange((s) => {
  S.status = s;
  if (!s.valid) renderGate();
});

if (window.sass.relay) {
  window.sass.relay.onNotice((text) => {
    const el = document.getElementById('relay-note');
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('hidden', !text);
  });
}

boot();
