'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { app } = require('electron');
const lic = require('../shared/license');
const { readFactors, diffFactors } = require('../shared/machine');

const REVOKED_MSG = 'Cette licence a été révoquée par le fabricant. Contactez SassOmar pour obtenir une nouvelle licence.';
const OLD_TWIN_RE = /^[a-f0-9]{64}$/i;

function resolveDirs(manifest) {
  if (process.env.SASSOMAR_LICENCE_DIR) {
    const dir = path.resolve(process.env.SASSOMAR_LICENCE_DIR);
    fs.mkdirSync(dir, { recursive: true });
    return { dir, twin: path.join(dir, 'twin'), mode: 'test' };
  }
  const dataName = manifest.dataDir || 'SassOmarShell';
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (portableDir) {
    const dir = path.join(portableDir, dataName + '-Data');
    fs.mkdirSync(dir, { recursive: true });
    return { dir, twin: path.join(os.homedir(), '.' + dataName.toLowerCase()), mode: 'portable' };
  }
  const base = process.env.ProgramData || process.env.APPDATA || path.join(os.homedir(), '.local', 'share');
  const dev = !app.isPackaged;
  const dir = path.join(base, dev ? dataName + 'Dev' : dataName);
  fs.mkdirSync(dir, { recursive: true });
  const twinBase = process.env.APPDATA || os.homedir();
  return { dir, twin: path.join(twinBase, (dev ? dataName + 'Dev' : dataName) + 'Twin'), mode: dev ? 'dev' : 'installe' };
}

class LicenseManager {
  constructor(manifest) {
    this.manifest = manifest || {};
    const { dir, twin, mode } = resolveDirs(this.manifest);
    this.dir = dir;
    this.twin = twin;
    this.mode = mode;
    this.licFile = path.join(dir, 'licence.dat');
    this.revokedFile = path.join(dir, 'revoked.dat');
    this.stateFile = path.join(dir, 'state.json');
    this.twinFile = path.join(twin, 'marker');
    fs.mkdirSync(twin, { recursive: true });
    this.publicKey = this.loadPublicKey();
    this.factors = null;
    this.payload = null;
    this.revoked = [];
    this.state = this.readState();
    if (!this.state.relaySecret) {
      // Secret propre a l'installation, exige par le relais apres sa premiere presence.
      this.state.relaySecret = crypto.randomBytes(32).toString('hex');
      this.writeState();
    }
  }

  loadPublicKey() {
    try {
      const raw = require('../shared/vendor-public.json');
      return { pem: raw.publicKeyPem, kid: raw.kid };
    } catch {
      return null;
    }
  }

  readState() {
    try {
      return JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
    } catch {
      return { installId: crypto.randomBytes(12).toString('hex'), activations: 0 };
    }
  }

  writeState() {
    this.state.lastRun = Math.max(Date.now(), Number(this.state.lastRun) || 0);
    fs.writeFileSync(this.stateFile, JSON.stringify(this.state, null, 2));
  }

  async machine() {
    if (this.factors) return this.factors;
    const live = await readFactors();
    if (live) {
      this.factors = live;
      if (this.state.factors) {
        const cmp = diffFactors(this.state.factors, live);
        if (!cmp.criticalOk) {
          this.factors.identityBroken = 'guid-bios';
        } else if (live.code !== this.state.boundCode) {
          if (cmp.ok) {
            live.code = this.state.boundCode;
            this.state.machineDrift = cmp.changed;
            this.writeState();
          } else {
            this.factors.identityBroken = 'material';
            this.state.machineDrift = cmp.changed;
            this.writeState();
          }
        } else if (cmp.changed.length) {
          this.state.machineDrift = cmp.changed;
          this.writeState();
        }
      }
      return live;
    }
    if (this.state.cachedCode) {
      this.factors = { ...this.state.cachedCode, degraded: true };
      return this.factors;
    }
    return null;
  }

  readTwinFile() {
    let raw = '';
    try {
      raw = fs.readFileSync(this.twinFile, 'utf8').trim();
    } catch {
      return { tag: null, revoked: [] };
    }
    if (!raw) return { tag: null, revoked: [] };
    if (OLD_TWIN_RE.test(raw)) {
      // Ancien format (tag brut) : migre en JSON en conservant la liste revoked existante (aucune ici).
      const migrated = { tag: raw, revoked: [] };
      this.writeTwinFile(migrated);
      return migrated;
    }
    try {
      const data = JSON.parse(raw);
      return {
        tag: typeof data.tag === 'string' && data.tag ? data.tag : null,
        revoked: Array.isArray(data.revoked) ? data.revoked.filter((t) => typeof t === 'string' && t) : []
      };
    } catch {
      return { tag: null, revoked: [] };
    }
  }

  writeTwinFile(data) {
    const clean = {
      tag: data && data.tag ? String(data.tag) : null,
      revoked: [...new Set(((data && data.revoked) || []).filter((t) => typeof t === 'string' && t))]
    };
    if (!clean.tag && !clean.revoked.length) {
      if (fs.existsSync(this.twinFile)) fs.unlinkSync(this.twinFile);
      return;
    }
    fs.writeFileSync(this.twinFile, JSON.stringify(clean, null, 2));
  }

  twinTagFor(payload) {
    return crypto.createHmac('sha256', payload.lid + this.factors.code)
      .update(this.state.installId + '|' + (payload.nonce || ''))
      .digest('hex');
  }

  writeTwin(payload) {
    // Toute ecriture du miroir conserve la liste revoked existante.
    const twin = this.readTwinFile();
    twin.tag = this.twinTagFor(payload);
    this.writeTwinFile(twin);
  }

  clearTwinTag() {
    const twin = this.readTwinFile();
    if (!twin.tag) return;
    twin.tag = null;
    this.writeTwinFile(twin);
  }

  checkTwin(payload) {
    const twin = this.readTwinFile();
    if (!twin.tag) return 'absent';
    return twin.tag === this.twinTagFor(payload) ? null : 'marqueur';
  }

  stableFactors(factors) {
    const f = factors && factors.guid && factors.bios ? factors : (this.state.factors || factors || {});
    return { guid: f.guid || '', bios: f.bios || '' };
  }

  loadRevoked(factors) {
    let entries = [];
    if (fs.existsSync(this.revokedFile)) {
      try {
        const opened = lic.unseal(fs.readFileSync(this.revokedFile, 'utf8').trim(), factors);
        if (opened.ok && opened.payload && Array.isArray(opened.payload.revoked)) entries = opened.payload.revoked;
      } catch { entries = []; }
    }
    this.revoked = entries;
    return entries;
  }

  saveRevoked(factors) {
    fs.writeFileSync(this.revokedFile, lic.seal({ revoked: this.revoked }, factors), 'utf8');
  }

  isRevokedLid(lid, factors) {
    const up = String(lid || '').toUpperCase();
    if (!up) return false;
    const entries = this.loadRevoked(factors);
    if (entries.some((r) => String(r.lid || '').toUpperCase() === up)) return true;
    const tag = lic.twinRevokeTag(this.stableFactors(factors), up);
    return this.readTwinFile().revoked.includes(tag);
  }

  dropActiveLicence() {
    if (fs.existsSync(this.licFile)) fs.unlinkSync(this.licFile);
    this.clearTwinTag();
    this.payload = null;
    this.state.revoked = true;
    this.writeState();
  }

  async processRevoke(item) {
    const factors = await this.machine();
    if (!factors) return { ok: false, reason: 'machine' };
    const verified = lic.verifyOrder(item && item.key, this.publicKey && this.publicKey.pem);
    if (!verified.ok) return { ok: false, reason: verified.reason };
    const order = verified.payload;
    const code = String(factors.code || this.state.boundCode || '').toUpperCase();
    if (order.machine !== '*' && String(order.machine).toUpperCase() !== code) {
      return { ok: false, reason: 'machine' };
    }
    const id = lic.orderId(order);
    const tf = this.stableFactors(factors);
    const tag = lic.twinRevokeTag(tf, order.lid);
    const entries = this.loadRevoked(factors);
    const twin = this.readTwinFile();
    const known = entries.some((r) => r.id === id)
      || entries.some((r) => String(r.lid).toUpperCase() === String(order.lid).toUpperCase())
      || twin.revoked.includes(tag);
    let applied = false;
    if (!known) {
      this.revoked = [...entries, {
        id, lid: order.lid, machine: order.machine, issuedAt: order.issuedAt, at: Date.now()
      }];
      this.saveRevoked(factors);
      applied = true;
    } else if (!entries.some((r) => r.id === id)) {
      this.revoked = [...entries, {
        id, lid: order.lid, machine: order.machine, issuedAt: order.issuedAt, at: Date.now()
      }];
      this.saveRevoked(factors);
    }
    if (!twin.revoked.includes(tag)) {
      twin.revoked = [...twin.revoked, tag];
      this.writeTwinFile(twin);
    }
    let activeRevoked = false;
    if (this.payload && String(this.payload.lid).toUpperCase() === String(order.lid).toUpperCase()) {
      this.dropActiveLicence();
      activeRevoked = true;
    }
    return { ok: true, id, lid: order.lid, machine: order.machine, applied, activeRevoked, needsAck: !item.acked };
  }

  async activate(rawKey) {
    const factors = await this.machine();
    if (!factors) {
      return { ok: false, message: "Impossible de lire l'identite de la machine (PowerShell bloque). Reessayez ou contactez le support." };
    }
    if (!this.publicKey) {
      return { ok: false, message: "Cle publique du fabricant absente : reinstallez l'application." };
    }
    const key = String(rawKey || '').trim();
    const verified = lic.verifyKey(key, this.publicKey.pem);
    if (!verified.ok) return { ok: false, message: verified.message };
    const p = verified.payload;
    const binding = lic.bindingForMachine(p, factors.code);
    if (!binding) {
      return {
        ok: false,
        message: "Cette machine n'est pas sur la licence. Code machine : " + factors.code,
        machineCode: factors.code
      };
    }
    if (p.expires && Date.now() > p.expires) {
      return { ok: false, message: 'Cette licence a expire le ' + lic.frDate(p.expires) + '.' };
    }
    // Refus hors ligne d'une licence revoquee : stockage scelle + marqueur miroir (sans reseau).
    if (this.isRevokedLid(p.lid, factors)) {
      return { ok: false, revoked: true, message: REVOKED_MSG };
    }
    this.payload = { ...p, __key: key };
    fs.writeFileSync(this.licFile, lic.seal(this.payload, factors), 'utf8');
    this.state.factors = { code: factors.code };
    for (const k of ['guid', 'bios', 'board', 'cpu', 'disk']) this.state.factors[k] = factors[k];
    this.state.boundCode = factors.code;
    this.state.cachedCode = { code: factors.code };
    this.state.machineDrift = [];
    this.state.revoked = false;
    this.state.activations = (this.state.activations || 0) + 1;
    this.state.activatedAt = Date.now();
    this.writeState();
    this.writeTwin(p);
    return { ok: true, message: 'Licence activee pour ' + p.customer.name + ' (' + p.plan + ').' };
  }

  async load() {
    const factors = await this.machine();
    if (!factors) return { activated: false, error: 'machine' };
    if (!fs.existsSync(this.licFile)) {
      if (this.state.revoked) return { activated: false, revoked: true, error: REVOKED_MSG };
      return { activated: false };
    }
    const sealed = fs.readFileSync(this.licFile, 'utf8').trim();
    const opened = lic.unseal(sealed, factors);
    if (!opened.ok) {
      const reinstall = factors.identityBroken === 'guid-bios';
      return {
        activated: false,
        foreign: true,
        error: reinstall
          ? 'Windows a ete reinstalle sur ce PC : la licence est attachee a l\'installation precedente. Renvoyez votre code machine au fabricant.'
          : 'Licence appartenant a un autre PC : le dossier a ete copie ici sans cle valide.',
        machineCode: factors.code
      };
    }
    if (!this.publicKey) return { activated: false, error: 'Cle publique absente.' };
    if (factors.identityBroken === 'material') {
      return {
        activated: false,
        hardware: true,
        error: 'Le materiel de ce PC a trop change depuis l\'activation. Renvoyez votre code machine au fabricant pour recevoir une nouvelle cle.',
        machineCode: this.state.boundCode || factors.code
      };
    }
    const check = lic.verifyKey(opened.payload.__key, this.publicKey.pem);
    if (!check.ok) return { activated: false, error: check.message, machineCode: factors.code };
    const { __key, ...stored } = opened.payload;
    if (lic.canonical(check.payload) !== lic.canonical(stored)) {
      return { activated: false, error: 'Contenu de licence altere.', machineCode: factors.code };
    }
    if (this.isRevokedLid(stored.lid, factors)) {
      // Licence restauree depuis une sauvegarde apres revocation : on la retire (donnees intactes).
      this.payload = { ...opened.payload };
      this.dropActiveLicence();
      return { activated: false, revoked: true, error: REVOKED_MSG, machineCode: factors.code };
    }
    this.payload = opened.payload;
    return { activated: true };
  }

  async status() {
    const loaded = this.payload ? { activated: true } : await this.load();
    const factors = await this.machine();
    const base = {
      activated: Boolean(this.payload),
      loadError: loaded.error || null,
      revoked: Boolean(loaded.revoked || (this.state.revoked && !this.payload)),
      foreign: Boolean(loaded.foreign),
      machineCode: factors ? factors.code : '(illisible)',
      degraded: Boolean(factors && factors.degraded),
      dataDir: this.dir,
      vendorKey: this.publicKey ? this.publicKey.kid : 'ABSENTE'
    };
    if (!this.payload) return { ...base, activated: false, valid: false };
    const evalRes = lic.evaluate({ payload: this.payload, factors: this.factors, state: this.state });
    const twinIssue = this.checkTwin(this.payload);
    if (twinIssue === 'marqueur') evalRes.warnings.push('Le marqueur de licence ne correspond plus : possible copie du dossier.');
    const p = this.payload;
    return {
      ...base,
      valid: evalRes.valid,
      errors: evalRes.errors,
      warnings: evalRes.warnings,
      trial: evalRes.trial,
      daysLeft: evalRes.daysLeft,
      licence: {
        lid: p.lid,
        plan: p.plan,
        customer: p.customer,
        slots: p.slots,
        boundCount: (p.bindings || []).length,
        bindings: p.bindings,
        issued: lic.frDate(p.issued),
        expires: p.expires ? lic.frDate(p.expires) : 'Duree illimitee',
        features: p.features || [],
        limits: p.limits || {}
      }
    };
  }

  deactivate() {
    // La liste revoked du miroir survit a la desactivation : seul le tag de licence est retire.
    this.dropActiveLicence();
    return { ok: true, message: 'Licence retiree de cette machine.' };
  }
}

module.exports = { LicenseManager, REVOKED_MSG };
