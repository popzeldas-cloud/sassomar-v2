'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const lic = require('../shared/license');

// relais.json = { url, tenant, token } : identite personnelle du fabricant, generee une seule
// fois sur ce PC (vendor/ en developpement, %ProgramData%\SassOmarVendor\ pour la Console compilee).
// Chaque Console a son propre espace sur le relais partage : personne n'a besoin d'un compte Cloudflare.
const { dir } = require('../shared/vendor');
const CONFIG_FILE = path.join(dir, 'relais.json');
const DEFAULT_URL = 'https://sassomar-relais.sassomar.workers.dev';
const TENANT_RE = /^[a-f0-9]{16,40}$/;

function validUrl(url) {
  return /^https:\/\/[^\s]+$/i.test(url) || /^http:\/\/127\.0\.0\.1(:\d+)?$/i.test(url);
}

function defaultUrl() {
  const packaged = Boolean(process.resourcesPath && !process.defaultApp);
  const raw = (!packaged && process.env.SASSOMAR_RELAY_URL) || DEFAULT_URL;
  return String(raw).replace(/\/+$/, '');
}

function config() {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    const url = String(raw.url || '').replace(/\/+$/, '');
    const token = String(raw.token || '');
    const tenant = String(raw.tenant || '').trim().toLowerCase();
    if (!/^https?:\/\//i.test(url) || !token) return null;
    return { url, tenant: TENANT_RE.test(tenant) ? tenant : '', token };
  } catch {
    return null;
  }
}

function writeConfig(cfg) {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
}

// Identite personnelle : tenant + jeton admin generes ici si absents. Un ancien fichier
// { url, token } sans tenant est conserve (meme URL, meme jeton) et recoit son tenant.
function identity() {
  const cur = config();
  if (cur && cur.tenant) return cur;
  const next = cur
    ? { url: cur.url, tenant: crypto.randomBytes(16).toString('hex'), token: cur.token }
    : { url: defaultUrl(), tenant: crypto.randomBytes(16).toString('hex'), token: crypto.randomBytes(32).toString('hex') };
  writeConfig(next);
  return next;
}

function publicKeyPem() {
  try {
    return require('../shared/vendor-public.json').publicKeyPem;
  } catch {
    return null;
  }
}

// La cle qui part doit etre une SASSO1 valide, non expiree, et contenir CE code machine.
function verifyKeyForMachine(key, code) {
  const pem = publicKeyPem();
  if (!pem) return { ok: false, error: 'Clé publique du fabricant absente.' };
  const res = lic.verifyKey(String(key || ''), pem);
  if (!res.ok) return { ok: false, error: 'Clé émise invalide : ' + res.message };
  const p = res.payload;
  if (p.expires && Date.now() > p.expires) return { ok: false, error: 'Licence expirée le ' + lic.frDate(p.expires) + '.' };
  const up = String(code || '').trim().toUpperCase();
  const found = (p.bindings || []).some((b) => b && b.machine !== '*' && String(b.machine).toUpperCase() === up);
  if (!found) return { ok: false, error: "Cette machine n'est pas dans la clé émise → réémettre via Émission." };
  return { ok: true, payload: p };
}

function tenantPath(c) {
  return c.tenant ? '/t/' + c.tenant : '';
}

async function request(cfg, method, route, body) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(cfg.url + tenantPath(cfg) + route, {
      method,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + cfg.token },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal
    });
    let data = null;
    try { data = await res.json(); } catch { /* corps vide */ }
    return { ok: res.ok, status: res.status, body: data };
  } catch {
    return { ok: false, status: 0, body: null };
  } finally {
    clearTimeout(t);
  }
}

function relayError(res) {
  if (res.status === 401) return new Error('Jeton admin refusé par le relais.');
  if (res.status === 0) return new Error('Relais injoignable.');
  if (res.status === 429) return new Error('Relais : trop de requêtes, réessayez dans une minute.');
  return new Error('Relais : erreur ' + res.status + '.');
}

function makeRelay({ keygen, store }) {
  // Reglages de la Console (table settings) prioritaires sur l'identite personnelle (relais.json).
  const storedConfig = () => {
    if (!store) return null;
    const url = String(store.getSetting('relay_url', '') || '').replace(/\/+$/, '');
    const token = String(store.getSetting('relay_token', '') || '');
    if (!/^https?:\/\//i.test(url) || !token) return null;
    return { url, token };
  };
  const resolveConfig = () => {
    const own = storedConfig();
    if (own) return { ...own, tenant: '', source: 'reglages' };
    let file = null;
    try { file = identity(); } catch { return null; }
    return file ? { ...file, source: 'fichier' } : null;
  };

  const status = () => {
    const c = resolveConfig();
    const storedToken = Boolean(store && store.getSetting('relay_token', ''));
    return {
      configured: Boolean(c), url: c ? c.url : '', source: c ? c.source : '',
      tenant: c ? c.tenant || '' : '', hasToken: storedToken
    };
  };

  // Inscription de l'espace personnel au premier appel (idempotente : 200 si deja inscrit
  // avec ce jeton, 409 si l'identifiant appartient a un autre jeton).
  const enrolled = new Set();
  const ensureEnrolled = async (c) => {
    if (!c.tenant) return;
    const key = c.url + '|' + c.tenant + '|' + c.token;
    if (enrolled.has(key)) return;
    const res = await request(c, 'POST', '/admin/enroll', { token: c.token });
    if (res.status === 409) throw new Error('Relais : identité refusée (identifiant déjà inscrit avec un autre jeton).');
    if (!res.ok) throw relayError(res);
    enrolled.add(key);
  };
  const call = async (c, method, route, body) => {
    await ensureEnrolled(c);
    return request(c, method, route, body);
  };

  const configure = ({ url, token }) => {
    if (!store) throw new Error('Réglages indisponibles.');
    const cleanUrl = String(url || '').trim().replace(/\/+$/, '');
    if (!validUrl(cleanUrl)) {
      throw new Error('URL invalide : https:// obligatoire (http://127.0.0.1 accepté pour un test local).');
    }
    const existing = String(store.getSetting('relay_token', '') || '');
    const cleanToken = String(token || '').trim() || existing;
    if (cleanToken.length < 16) throw new Error('Jeton admin manquant ou trop court (16 caractères minimum).');
    store.setSetting('relay_url', cleanUrl);
    store.setSetting('relay_token', cleanToken);
    return status();
  };

  const clearConfig = () => {
    if (!store) throw new Error('Réglages indisponibles.');
    store.setSetting('relay_url', '');
    store.setSetting('relay_token', '');
    return status();
  };

  const state = async () => {
    const c = resolveConfig();
    if (!c) return { configured: false, url: '', tenant: '', posts: [], revokes: [] };
    const res = await call(c, 'GET', '/admin/state');
    if (!res.ok || !res.body || !res.body.ok) throw relayError(res);
    return {
      configured: true,
      url: c.url,
      tenant: c.tenant || '',
      posts: res.body.posts || [],
      revokes: Array.isArray(res.body.revokes) ? res.body.revokes : []
    };
  };

  const revoke = async ({ code, key }) => {
    const c = resolveConfig();
    if (!c) throw new Error('Relais non configuré (Réglages ou vendor/relais.json).');
    const res = await call(c, 'POST', '/admin/revoke', {
      code: String(code || '').trim().toUpperCase(),
      key: String(key || '').trim()
    });
    if (!res.ok) throw relayError(res);
    return { ok: true, id: res.body && res.body.id ? res.body.id : '' };
  };

  const send = async ({ code }) => {
    const c = resolveConfig();
    if (!c) throw new Error('Relais non configuré (Réglages ou vendor/relais.json).');
    const up = String(code || '').trim().toUpperCase();
    const now = Date.now();
    const list = keygen.list();
    const pick = list.find((l) => !l.revoked
      && !(l.expiresAt && Number(l.expiresAt) <= now)
      && (l.machines || []).some((m) => String(m).toUpperCase() === up));
    if (!pick) throw new Error('Aucune licence active pour cette machine.');
    if (!pick.lastKey) throw new Error('Aucune clé émise pour cette licence.');
    const check = verifyKeyForMachine(pick.lastKey, up);
    if (!check.ok) throw new Error(check.error);
    const deliveryId = crypto.randomBytes(16).toString('hex');
    const res = await call(c, 'POST', '/admin/send', { code: up, key: pick.lastKey, deliveryId });
    if (res.status === 409) {
      throw new Error('Poste non joignable en direct (60 s ou trop ancien) — demandez au client d’ouvrir « Être assisté ».');
    }
    if (!res.ok) throw relayError(res);
    return { deliveryId, lid: pick.lid, code: up };
  };

  const reset = async (code) => {
    const c = resolveConfig();
    if (!c) throw new Error('Relais non configuré (Réglages ou vendor/relais.json).');
    const res = await call(c, 'POST', '/admin/reset', { code: String(code || '').trim().toUpperCase() });
    if (!res.ok) throw relayError(res);
    return { ok: true };
  };

  // Tenant transmis a l'Usine pour que les applications compilees ici pointent vers cet espace.
  const tenant = () => {
    const c = resolveConfig();
    return c && c.tenant ? c.tenant : '';
  };

  return { status, configure, clearConfig, state, send, revoke, reset, tenant };
}

module.exports = { makeRelay, verifyKeyForMachine, config };
