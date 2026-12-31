'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { app } = require('electron');
const lic = require('../shared/license');
const { readFactors, diffFactors } = require('../shared/machine');

function resolveDirs() {
  if (process.env.SASSOMAR_LICENCE_DIR) {
    const dir = path.resolve(process.env.SASSOMAR_LICENCE_DIR);
    fs.mkdirSync(dir, { recursive: true });
    return { dir, twin: path.join(dir, 'twin'), mode: 'test' };
  }
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (portableDir) {
    const dir = path.join(portableDir, 'SassOmar-Data');
    fs.mkdirSync(dir, { recursive: true });
    return { dir, twin: path.join(os.homedir(), '.sassomar'), mode: 'portable' };
  }
  const base = process.env.ProgramData || process.env.APPDATA || path.join(os.homedir(), '.local', 'share');
  const dev = !app.isPackaged;
  const dir = path.join(base, dev ? 'SassOmarDev' : 'SassOmar');
  fs.mkdirSync(dir, { recursive: true });
  const twinBase = process.env.APPDATA || os.homedir();
  return { dir, twin: path.join(twinBase, dev ? 'SassOmarDevTwin' : 'SassOmarTwin'), mode: dev ? 'dev' : 'installe' };
}

class LicenseManager {
  constructor() {
    const { dir, twin, mode } = resolveDirs();
    this.dir = dir;
    this.twin = twin;
    this.mode = mode;
    this.licFile = path.join(dir, 'licence.dat');
    this.stateFile = path.join(dir, 'state.json');
    this.twinFile = path.join(twin, 'marker');
    fs.mkdirSync(twin, { recursive: true });
    this.publicKey = this.loadPublicKey();
    this.factors = null;
    this.payload = null;
    this.state = this.readState();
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
            // Identite legerement deplacee (disque, CPU...) : on garde le code lie a la licence.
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

  writeTwin(payload) {
    const tag = crypto.createHmac('sha256', payload.lid + this.factors.code)
      .update(this.state.installId + '|' + (payload.nonce || ''))
      .digest('hex');
    fs.writeFileSync(this.twinFile, tag);
  }

  checkTwin(payload) {
    try {
      const tag = fs.readFileSync(this.twinFile, 'utf8').trim();
      const expected = crypto.createHmac('sha256', payload.lid + this.factors.code)
        .update(this.state.installId + '|' + (payload.nonce || ''))
        .digest('hex');
      return tag === expected ? null : 'marqueur';
    } catch {
      return 'absent';
    }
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
    this.payload = { ...p, __key: key };
    fs.writeFileSync(this.licFile, lic.seal(this.payload, factors), 'utf8');
    this.state.factors = { code: factors.code };
    for (const k of ['guid', 'bios', 'board', 'cpu', 'disk']) this.state.factors[k] = factors[k];
    this.state.boundCode = factors.code;
    this.state.cachedCode = { code: factors.code };
    this.state.machineDrift = [];
    this.state.activations = (this.state.activations || 0) + 1;
    this.state.activatedAt = Date.now();
    this.writeState();
    this.writeTwin(p);
    return { ok: true, message: 'Licence activee pour ' + p.customer.name + ' (' + p.plan + ').' };
  }

  async load() {
    const factors = await this.machine();
    if (!factors) return { activated: false, error: 'machine' };
    if (!fs.existsSync(this.licFile)) return { activated: false };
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
    this.payload = opened.payload;
    return { activated: true };
  }

  async status() {
    const loaded = this.payload ? { activated: true } : await this.load();
    const factors = await this.machine();
    const base = {
      activated: Boolean(this.payload),
      loadError: loaded.error || null,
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

  // La Console admin est en acces libre : aucune licence ni activation ne la verrouille.
  async freeStatus() {
    const factors = await this.machine();
    return {
      activated: true,
      valid: true,
      free: true,
      trial: false,
      daysLeft: null,
      errors: [],
      warnings: [],
      loadError: null,
      foreign: false,
      machineCode: factors ? factors.code : '(illisible)',
      degraded: Boolean(factors && factors.degraded),
      dataDir: this.dir,
      vendorKey: this.publicKey ? this.publicKey.kid : 'ABSENTE',
      licence: {
        lid: 'CONSOLE-LIBRE',
        plan: 'Admin',
        customer: { name: 'SassOmar Admin' },
        slots: 0,
        boundCount: 0,
        bindings: [],
        issued: '—',
        expires: 'Illimitée',
        features: ['console', 'clients', 'appareils', 'usine', 'emission', 'relais'],
        limits: {}
      }
    };
  }

  deactivate() {
    if (fs.existsSync(this.licFile)) fs.unlinkSync(this.licFile);
    if (fs.existsSync(this.twinFile)) fs.unlinkSync(this.twinFile);
    this.payload = null;
    this.writeState();
    return { ok: true, message: 'Licence retiree de cette machine.' };
  }
}

module.exports = { LicenseManager };
