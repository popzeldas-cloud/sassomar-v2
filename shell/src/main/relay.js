'use strict';

// URL publique du relais SassOmar et espace personnel (tenant) : fichier a cote (relay-config.json),
// recopie par l'Usine qui y ajoute le tenant de la Console qui compile.
const TENANT_RE = /^[a-f0-9]{16,40}$/;
function configured() {
  try {
    const raw = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, 'relay-config.json'), 'utf8'));
    const url = String(raw.url || '').trim().replace(/\/+$/, '');
    const t = String(raw.tenant || '').trim().toLowerCase();
    return { url, tenant: TENANT_RE.test(t) ? t : '' };
  } catch {
    return { url: '', tenant: '' };
  }
}
const CFG = configured();
const RELAY_URL = CFG.url || 'https://sassomar-relais.sassomar.workers.dev';
const RELAY_TENANT = CFG.tenant;

function resolveTenant(isPackaged) {
  if (!isPackaged && process.env.SASSOMAR_RELAY_TENANT) {
    const t = String(process.env.SASSOMAR_RELAY_TENANT).trim().toLowerCase();
    return TENANT_RE.test(t) ? t : '';
  }
  return RELAY_TENANT;
}

const FAST_MS = 5000;
const SLOW_MS = 60000;

const sleep = (ms) => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  if (t.unref) t.unref();
});

function resolveBase(isPackaged) {
  // En exe embarquee, seule la constante HTTPS compte : la surcharge de test est ignoree.
  if (!isPackaged && process.env.SASSOMAR_RELAY_URL) {
    return String(process.env.SASSOMAR_RELAY_URL).replace(/\/+$/, '');
  }
  return RELAY_URL.replace(/\/+$/, '');
}

function isEnabled(isPackaged, code) {
  const base = resolveBase(isPackaged);
  const urlOk = isPackaged ? /^https:\/\//i.test(base) : /^https?:\/\//i.test(base);
  return urlOk && !base.includes('REMPLACER') && /^[A-Z0-9-]{4,40}$/i.test(String(code || ''));
}

class Relay {
  constructor({ code, secret, app, version, platform, isPackaged, onEnvelope, onNotice, onRevokes }) {
    this.code = String(code || '').toUpperCase();
    this.secret = String(secret || '');
    this.app = app || '';
    this.version = version || '';
    this.platform = platform || '';
    this.isPackaged = Boolean(isPackaged);
    this.base = resolveBase(this.isPackaged);
    this.tenant = resolveTenant(this.isPackaged);
    this.enabled = isEnabled(this.isPackaged, this.code) && /^[a-f0-9]{32,128}$/i.test(this.secret);
    this.onEnvelope = onEnvelope || (async () => {});
    this.onNotice = onNotice || (() => {});
    this.onRevokes = onRevokes || (async () => {});
    this.mode = 'off'; // 'fast' (5 s) | 'slow' (60 s) | 'off'
    this.timer = null;
    this.stopped = false;
    this.lastNotice = '';
  }

  setMode(mode) {
    if (!this.enabled || this.stopped) mode = 'off';
    if (mode === this.mode) return;
    this.mode = mode;
    this.arm(true);
  }

  arm(immediate) {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.stopped || !this.enabled || this.mode === 'off') return;
    const wait = immediate ? 0 : (this.mode === 'fast' ? FAST_MS : SLOW_MS);
    this.timer = setTimeout(() => { this.timer = null; this.beat(); }, wait);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    this.stopped = true;
    this.mode = 'off';
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }

  notice(kind, text) {
    if (kind === this.lastNotice) return;
    this.lastNotice = kind;
    this.onNotice(text);
  }

  async request(method, route, body) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    if (t.unref) t.unref();
    try {
      const res = await fetch(this.base + (this.tenant ? '/t/' + this.tenant : '') + route, {
        method,
        headers: { 'content-type': 'application/json', 'x-post-secret': this.secret },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal
      });
      let data = null;
      try { data = await res.json(); } catch { /* corps vide ou non JSON */ }
      return { ok: res.ok, status: res.status, body: data };
    } catch {
      return { ok: false, status: 0, body: null };
    } finally {
      clearTimeout(t);
    }
  }

  async beat() {
    if (this.stopped || this.mode === 'off' || !this.enabled) return;
    const interval = this.mode === 'fast' ? 5 : 60;
    const res = await this.request('POST', '/presence', {
      code: this.code, app: this.app, version: this.version, platform: this.platform, interval
    });
    // Les ordres de revocation signes sont portes par la reponse, y compris en 403 :
    // ils sont verifies par leur signature, pas par le relais.
    const revokes = res.body && Array.isArray(res.body.revokes) ? res.body.revokes : [];
    if (revokes.length) {
      try { await this.onRevokes(revokes); } catch { /* un ordre invalide ne bloque pas le battement */ }
    }
    if (res.status === 403) {
      this.notice('reset', 'Poste non reconnu par le relais : contactez le fabricant pour réinitialiser ce poste.');
    } else if (res.ok && res.body && res.body.ok) {
      this.notice('waiting', 'Activation à distance en attente — gardez cette fenêtre ouverte.');
      if (res.body.pending) await this.pull();
    }
    this.arm(false);
  }

  async pull() {
    const res = await this.request('GET', '/inbox?code=' + encodeURIComponent(this.code));
    const env = res.ok && res.body ? res.body.envelope : null;
    if (!env || !env.deliveryId || !env.key) return;
    await this.onEnvelope({ deliveryId: env.deliveryId, key: env.key });
  }

  async sendAck(ack) {
    // 1 tentative immediate + 3 reprises (1 s, 3 s, 9 s).
    for (const wait of [0, 1000, 3000, 9000]) {
      if (wait) await sleep(wait);
      const res = await this.request('POST', '/ack', ack);
      if (res.ok) return true;
    }
    return false;
  }
}

module.exports = { Relay, resolveBase, resolveTenant, isEnabled, RELAY_URL, RELAY_TENANT };
