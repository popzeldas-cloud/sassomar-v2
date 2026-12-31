'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const lic = require('./license');

const MACHINE_RE = /^([A-Z0-9]{4}-){3}[A-Z0-9]{4}$/;

// Developpement (npm start, CLI) : vendor/ du depot. Exe compile : dossier inscriptible par PC,
// amorce avec la cle scellee dans l'exe (resources/vendor-keys.json, copiee a la compilation).
function resolveVendorDir() {
  if (process.env.SASSOMAR_VENDOR_DIR) return path.resolve(process.env.SASSOMAR_VENDOR_DIR);
  if (process.resourcesPath && !process.defaultApp) {
    const base = process.env.ProgramData || process.env.APPDATA || os.homedir();
    const target = path.join(base, 'SassOmarVendor');
    fs.mkdirSync(target, { recursive: true });
    for (const name of ['vendor-keys.json', 'relais.json']) {
      const seed = path.join(process.resourcesPath, name);
      const dest = path.join(target, name);
      if (!fs.existsSync(dest) && fs.existsSync(seed)) fs.copyFileSync(seed, dest);
    }
    return target;
  }
  return path.join(__dirname, '..', '..', 'vendor');
}
const dir = resolveVendorDir();
const KEYS_FILE = path.join(dir, 'vendor-keys.json');
const DB_FILE = path.join(dir, 'licences.json');

function ensureDir() {
  fs.mkdirSync(dir, { recursive: true });
}

function loadKeys() {
  ensureDir();
  if (!fs.existsSync(KEYS_FILE)) {
    throw new Error("Aucune cle fabricant. Lancez d'abord : npm run keys:init");
  }
  const raw = JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8'));
  return {
    privateKey: crypto.createPrivateKey(raw.privateKeyPem),
    publicKey: crypto.createPublicKey(raw.publicKeyPem),
    kid: raw.kid,
    publicKeyPem: raw.publicKeyPem
  };
}

function loadDb() {
  ensureDir();
  if (!fs.existsSync(DB_FILE)) return { licences: [] };
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}

function saveDb(db) {
  ensureDir();
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function addMonths(ts, months) {
  const d = new Date(ts);
  d.setMonth(d.getMonth() + Number(months));
  return d.getTime();
}

function find(db, lid) {
  const row = db.licences.find((l) => l.lid.toUpperCase() === String(lid).toUpperCase());
  if (!row) throw new Error('Licence introuvable : ' + lid);
  return row;
}

function normalizeMachine(code) {
  const up = String(code || '').trim().toUpperCase();
  if (up === '*') return '*';
  if (!MACHINE_RE.test(up)) {
    throw new Error('Code machine invalide. Format attendu : ABCD-EFGH-IJKL-MNOP (ou * pour une evaluation).');
  }
  return up;
}

function toPayload(row) {
  return {
    v: 1,
    kid: row.kid,
    lid: row.lid,
    customer: row.customer,
    plan: row.plan,
    slots: row.slots,
    bindings: row.bindings,
    issued: row.issued,
    expires: row.expires,
    features: row.features,
    limits: row.limits,
    nonce: row.nonce
  };
}

function create({ name, phone, city, plan, slots, months, features, note, clientRef }) {
  const keys = loadKeys();
  const db = loadDb();
  if (!lic.PLANS[plan]) throw new Error('Formule inconnue : ' + plan + ' (Standard, Pro, Business, Entreprise)');
  const max = lic.PLANS[plan];
  const n = slots ? Number(slots) : max;
  if (!Number.isInteger(n) || n < 1 || n > 16) throw new Error('Nombre de machines invalide (1 a 16).');
  const defaults = lic.defaultsFor(plan);
  const row = {
    lid: lic.newLicenceId(),
    kid: keys.kid,
    customer: {
      name: String(name || '').trim().slice(0, 80),
      phone: String(phone || '').trim().slice(0, 30),
      city: String(city || '').trim().slice(0, 60),
      ref: String(clientRef || '').trim().slice(0, 40)
    },
    plan,
    slots: n,
    bindings: [],
    issued: Date.now(),
    expires: months ? addMonths(Date.now(), months) : null,
    features: String(features || '').split(',').map((f) => f.trim()).filter(Boolean),
    limits: defaults.limits,
    nonce: crypto.randomBytes(12).toString('hex'),
    note: String(note || '').trim().slice(0, 300),
    revoked: false,
    history: []
  };
  if (!row.customer.name) throw new Error('Le nom du client est obligatoire.');
  db.licences.push(row);
  saveDb(db);
  return row;
}

function bind(lid, machine, label) {
  const db = loadDb();
  const row = find(db, lid);
  assertNotRevoked(row);
  const code = normalizeMachine(machine);
  if (row.bindings.some((b) => b.machine === code)) throw new Error('Cette machine est deja attachee.');
  const real = row.bindings.filter((b) => b.machine !== '*').length;
  if (code !== '*' && real >= row.slots) {
    throw new Error('Les ' + row.slots + ' machines de cette licence sont deja utilisees. Detachez-en une ou augmentez les slots.');
  }
  row.bindings.push({ machine: code, label: String(label || '').trim().slice(0, 60), at: Date.now() });
  row.nonce = crypto.randomBytes(12).toString('hex');
  const key = issue(row);
  saveDb(db);
  return { row, key };
}

function unbind(lid, machine) {
  const db = loadDb();
  const row = find(db, lid);
  const code = String(machine || '').trim().toUpperCase();
  const before = row.bindings.length;
  row.bindings = row.bindings.filter((b) => b.machine !== code);
  if (row.bindings.length === before) throw new Error('Machine non trouvee sur cette licence.');
  row.nonce = crypto.randomBytes(12).toString('hex');
  const key = issue(row);
  saveDb(db);
  return { row, key };
}

function assertNotRevoked(row) {
  if (row.revoked) throw new Error('Cette licence est revoquee : creez-en une nouvelle.');
}

function issue(row) {
  assertNotRevoked(row);
  const keys = loadKeys();
  const key = lic.signKey(toPayload(row), keys.privateKey);
  row.history.unshift({ at: Date.now(), key, bindings: row.bindings.map((b) => b.machine) });
  row.history = row.history.slice(0, 12);
  return key;
}

function setSlots(lid, slots) {
  const db = loadDb();
  const row = find(db, lid);
  const n = Number(slots);
  if (!Number.isInteger(n) || n < 1 || n > 16) throw new Error('Nombre de machines invalide.');
  const used = row.bindings.filter((b) => b.machine !== '*').length;
  if (n < used) throw new Error('Impossible : ' + used + ' machines sont deja attachees.');
  row.slots = n;
  row.nonce = crypto.randomBytes(12).toString('hex');
  const key = issue(row);
  saveDb(db);
  return { row, key };
}

function remove(lid) {
  const db = loadDb();
  const row = find(db, lid);
  db.licences = db.licences.filter((l) => l.lid !== row.lid);
  saveDb(db);
  return row;
}

function signRevokesFor(row) {
  const keys = loadKeys();
  const issuedAt = Date.now();
  const machines = [];
  for (const b of row.bindings || []) {
    const m = String(b.machine || '').toUpperCase();
    if (m && !machines.includes(m)) machines.push(m);
  }
  return machines.map((machine) => {
    const payload = { type: 'revoke', v: 1, kid: keys.kid, lid: row.lid, machine, issuedAt };
    return { id: lic.orderId(payload), machine, issuedAt, key: lic.signOrder(payload, keys.privateKey) };
  });
}

function revoke(lid) {
  const db = loadDb();
  const row = find(db, lid);
  let changed = false;
  if (!row.revoked) {
    row.revoked = true;
    row.nonce = crypto.randomBytes(12).toString('hex');
    changed = true;
  }
  if (!Array.isArray(row.revokes) || !row.revokes.length) {
    // Un ordre signe par machine liee ; conserve sur la ligne pour renvoyer sans re-signer.
    const orders = signRevokesFor(row);
    if (orders.length) { row.revokes = orders; changed = true; }
  }
  if (changed) saveDb(db);
  return {
    row,
    orders: row.revokes || [],
    note: "Licence marquee revoquee dans votre registre : elle ne peut plus etre re-emise ni rattachee a une machine."
  };
}

function summary(row) {
  return {
    lid: row.lid,
    name: row.customer.name,
    phone: row.customer.phone,
    plan: row.plan,
    slots: row.slots,
    used: row.bindings.filter((b) => b.machine !== '*').length,
    machines: row.bindings.map((b) => b.machine),
    issued: new Date(row.issued).toLocaleDateString('fr-FR'),
    expires: row.expires ? new Date(row.expires).toLocaleDateString('fr-FR') : 'illimitée',
    expiresAt: row.expires || null,
    revoked: Boolean(row.revoked),
    revokes: (row.revokes || []).map((r) => ({ id: r.id, machine: r.machine, issuedAt: r.issuedAt })),
    trial: row.bindings.some((b) => b.machine === '*'),
    note: row.note || '',
    lastKey: row.history && row.history[0] ? row.history[0].key : null
  };
}

module.exports = {
  dir,
  loadKeys, loadDb, saveDb, create, bind, unbind, issue, setSlots, revoke, signRevokesFor, remove, summary
};
