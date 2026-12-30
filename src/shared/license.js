'use strict';
const crypto = require('node:crypto');

const KEY_PREFIX = 'SASSO1';
const ORDER_PREFIX = 'SASSOR1';
const ORDER_LID_RE = /^SO-[A-Z0-9-]{4,}$/;
const ORDER_MACHINE_RE = /^([A-Z0-9]{4}-){3}[A-Z0-9]{4}$/;
const APP_SALT = 'sassomar.local.v1.7f21a9c4';
const DAY = 86400000;
const PLANS = { Standard: 1, Pro: 2, Business: 3, Entreprise: 4 };

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value === undefined ? null : value);
}

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const unb64u = (str) => Buffer.from(str, 'base64url');

function newLicenceId() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (const group of [4, 4, 4]) {
    for (let i = 0; i < group; i += 1) out += abc[crypto.randomInt(abc.length)];
    out += '-';
  }
  return 'SO-' + out.slice(0, -1);
}

function signWith(prefix, payload, privateKey) {
  const body = canonical(payload);
  const sig = crypto.sign(null, Buffer.from(body), privateKey);
  return `${prefix}.${b64u(Buffer.from(body, 'utf8'))}.${b64u(sig)}`;
}

function signKey(payload, privateKey) {
  return signWith(KEY_PREFIX, payload, privateKey);
}

function signOrder(payload, privateKey) {
  return signWith(ORDER_PREFIX, payload, privateKey);
}

function splitKey(key, prefix = KEY_PREFIX) {
  const parts = String(key || '').trim().replace(/\s+/g, '').split('.');
  if (parts.length !== 3 || parts[0] !== prefix) return null;
  try {
    return { payload: JSON.parse(unb64u(parts[1]).toString('utf8')), sig: unb64u(parts[2]) };
  } catch {
    return null;
  }
}

function verifyOrder(key, publicKey) {
  const parsed = splitKey(key, ORDER_PREFIX);
  if (!parsed) return { ok: false, reason: 'format', message: 'Ordre illisible : il doit commencer par SASSOR1.' };
  if (!publicKey) return { ok: false, reason: 'publickey', message: 'Clé publique du fabricant absente.' };
  let valid = false;
  try {
    valid = crypto.verify(null, Buffer.from(canonical(parsed.payload)), publicKey, parsed.sig);
  } catch {
    return { ok: false, reason: 'signature', message: 'Signature illisible : ordre corrompu.' };
  }
  if (!valid) return { ok: false, reason: 'signature', message: 'Signature invalide : ordre non émis par SassOmar.' };
  const p = parsed.payload;
  if (!p || typeof p !== 'object') return { ok: false, reason: 'payload', message: 'Ordre vide.' };
  const errors = [];
  if (p.type !== 'revoke') errors.push("Type d'ordre inconnu.");
  if (p.v !== 1) errors.push("Version d'ordre non supportée.");
  if (typeof p.lid !== 'string' || !ORDER_LID_RE.test(p.lid)) errors.push('Identifiant de licence invalide.');
  if (p.machine !== '*' && !(typeof p.machine === 'string' && ORDER_MACHINE_RE.test(p.machine))) errors.push('Machine invalide dans l\'ordre.');
  if (!Number.isInteger(p.issuedAt) || p.issuedAt <= 0) errors.push("Date d'émission de l'ordre manquante.");
  if (errors.length) return { ok: false, reason: 'payload', message: errors.join(' ') };
  return { ok: true, payload: p };
}

function orderId(order) {
  return order.lid + '@' + order.machine;
}

// Cle du marqueur miroir pour la liste revoquee : ancree sur APP_SALT + guid/bios,
// volontairement independante de installId (effacer le dossier de donnees ne l'efface pas).
function twinRevokeKey(factors) {
  const material = [normalizeId(factors && factors.guid), normalizeId(factors && factors.bios), APP_SALT].join('|');
  return crypto.hkdfSync('sha256', Buffer.from(material), Buffer.from(APP_SALT), Buffer.from('sassomar-twin-revoke'), 32);
}

function twinRevokeTag(factors, lid) {
  return crypto.createHmac('sha256', Buffer.from(twinRevokeKey(factors))).update(String(lid || '').toUpperCase()).digest('hex');
}

function verifyKey(key, publicKey) {
  const parsed = splitKey(key);
  if (!parsed) return { ok: false, reason: 'format', message: 'Clé illisible : elle doit commencer par SASSO1.' };
  if (!publicKey) return { ok: false, reason: 'publickey', message: 'Clé publique du fabricant absente.' };
  let valid = false;
  try {
    valid = crypto.verify(null, Buffer.from(canonical(parsed.payload)), publicKey, parsed.sig);
  } catch (e) {
    return { ok: false, reason: 'signature', message: 'Signature illisible : clé corrompue.' };
  }
  if (!valid) return { ok: false, reason: 'signature', message: 'Signature invalide : clé modifiée ou non émise par SassOmar.' };
  const problems = checkPayload(parsed.payload);
  if (problems.length) return { ok: false, reason: 'payload', message: problems.join(' ') };
  return { ok: true, payload: parsed.payload };
}

function checkPayload(p) {
  const errors = [];
  if (!p || typeof p !== 'object') return ['Contenu vide.'];
  if (p.v !== 1) errors.push('Version de licence non supportée.');
  if (!p.lid || !/^SO-[A-Z0-9-]{4,}$/.test(p.lid)) errors.push('Identifiant de licence manquant.');
  if (!p.customer || !p.customer.name) errors.push('Nom du client manquant.');
  if (!PLANS[p.plan]) errors.push('Formule inconnue.');
  if (!Number.isInteger(p.slots) || p.slots < 1 || p.slots > 16) errors.push('Nombre de machines invalide.');
  if (!Array.isArray(p.bindings) || !p.bindings.length) errors.push('Aucune machine attachée à cette clé.');
  if (!Number.isInteger(p.issued)) errors.push("Date d'émission manquante.");
  if (p.expires !== null && !Number.isInteger(p.expires)) errors.push("Date d'expiration invalide.");
  return errors;
}

function machineSecret(factors) {
  // Seuls ces deux ancrages scellent le fichier : un disque ou un CPU change ne doit pas casser
  // une licence, alors qu'une réinstallation de Windows (nouveau MachineGuid) doit la casser.
  const material = [normalizeId(factors.guid), normalizeId(factors.bios), APP_SALT].join('|');
  return crypto.hkdfSync('sha256', Buffer.from(material), Buffer.from(APP_SALT), Buffer.from('sassomar-machine-binding'), 32);
}

function normalizeId(value) {
  return String(value || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
}

function seal(payload, factors) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(machineSecret(factors)), iv);
  const plain = Buffer.concat([Buffer.from(canonical(payload), 'utf8'), Buffer.from(crypto.randomBytes(24).toString('hex'), 'utf8')]);
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  return b64u(Buffer.concat([iv, cipher.getAuthTag(), enc]));
}

function unseal(sealed, factors) {
  try {
    const raw = unb64u(sealed);
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const enc = raw.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(machineSecret(factors)), iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    const json = JSON.parse(plain.slice(0, plain.lastIndexOf('}') + 1));
    return { ok: true, payload: json, nonce: plain.slice(plain.lastIndexOf('}') + 1) };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

function bindingForMachine(payload, code) {
  const list = payload.bindings || [];
  const up = String(code).toUpperCase();
  return list.find((b) => String(b.machine).toUpperCase() === up) || list.find((b) => b.machine === '*') || null;
}

function effectiveNow(payload, state) {
  const now = Date.now();
  const last = Number(state && state.lastRun) || 0;
  return now + DAY < last ? last : now;
}

function evaluate({ payload, factors, state }) {
  const now = effectiveNow(payload, state);
  const binding = bindingForMachine(payload, factors.code);
  const errors = [];
  const warnings = [];
  const trial = (payload.bindings || []).some((b) => b.machine === '*');
  if (!binding) {
    errors.push('Cette machine ne fait pas partie de la licence. Code machine : ' + factors.code);
  }
  if (payload.expires && now > payload.expires) {
    errors.push('Licence expirée le ' + frDate(payload.expires) + '.');
  }
  if (state && Array.isArray(state.machineDrift) && state.machineDrift.length) {
    warnings.push('Un composant matériel a changé (' + state.machineDrift.join(', ') + '). Licence encore valable.');
  }
  if (state && state.lastRun && Date.now() + 12 * 3600000 < state.lastRun) {
    warnings.push("L'heure du PC a été reculée : vérifiez l'horloge système.");
  }
  return {
    valid: errors.length === 0,
    errors,
    warnings,
    trial,
    now,
    daysLeft: payload.expires ? Math.ceil((payload.expires - now) / DAY) : null,
    bindingAt: binding ? binding.at : null,
    machineLabel: binding ? binding.label : null,
    slots: payload.slots,
    boundCount: (payload.bindings || []).filter((b) => b.machine !== '*').length
  };
}

function frDate(ts) {
  return ts ? new Date(ts).toLocaleDateString('fr-FR') : '';
}

function defaultsFor(plan) {
  return { slots: PLANS[plan] || 1, limits: { clients: plan === 'Standard' ? 200 : plan === 'Pro' ? 2000 : -1 } };
}

module.exports = {
  PLANS,
  canonical, b64u, unb64u, newLicenceId,
  signKey, verifyKey, signOrder, verifyOrder, orderId,
  seal, unseal, bindingForMachine, evaluate, frDate,
  twinRevokeKey, twinRevokeTag,
  defaultsFor
};
