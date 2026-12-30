'use strict';
const fs = require('node:fs');
const path = require('node:path');

let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, phone TEXT DEFAULT '', city TEXT DEFAULT '',
  plan TEXT DEFAULT 'Standard', note TEXT DEFAULT '',
  status TEXT DEFAULT 'actif', created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL, code TEXT NOT NULL, label TEXT DEFAULT '',
  platform TEXT DEFAULT 'Windows', status TEXT DEFAULT 'autorise',
  first_seen INTEGER NOT NULL, last_seen INTEGER DEFAULT 0,
  UNIQUE(client_id, code)
);
CREATE TABLE IF NOT EXISTS access_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL, client_id INTEGER, code TEXT DEFAULT '',
  result TEXT NOT NULL, reason TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS presence (
  code TEXT PRIMARY KEY,
  app TEXT DEFAULT '', version TEXT DEFAULT '', platform TEXT DEFAULT '',
  interval INTEGER DEFAULT 0,
  first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_devices_client ON devices(client_id);
CREATE INDEX IF NOT EXISTS idx_log_ts ON access_log(ts DESC);
`;

const seed = (file) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  return db;
};

class Store {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'sassomar.db');
    this.jsonMode = !DatabaseSync;
    if (this.jsonMode) {
      this.jsonFile = path.join(dir, 'sassomar.json');
      this.data = fs.existsSync(this.jsonFile)
        ? JSON.parse(fs.readFileSync(this.jsonFile, 'utf8'))
        : { clients: [], devices: [], presence: [], log: [], nextClient: 1, nextDevice: 1, nextLog: 1 };
      return;
    }
    this.db = seed(this.file);
  }

  saveJson() {
    fs.writeFileSync(this.jsonFile, JSON.stringify(this.data));
  }

  // ---- clients ----
  listClients(query = '') {
    const q = String(query || '').trim().toLowerCase();
    const rows = this.db
      ? this.db.prepare('SELECT * FROM clients ORDER BY created DESC').all()
      : this.data.clients.slice().sort((a, b) => b.created - a.created);
    if (!q) return rows;
    return rows.filter((r) => [r.name, r.phone, r.city, r.plan, r.note].join(' ').toLowerCase().includes(q));
  }

  clientCount() {
    return this.db
      ? this.db.prepare('SELECT COUNT(*) AS n FROM clients').get().n
      : this.data.clients.length;
  }

  saveClient(input) {
    const now = Date.now();
    const fields = {
      name: String(input.name || '').trim().slice(0, 80),
      phone: String(input.phone || '').trim().slice(0, 30),
      city: String(input.city || '').trim().slice(0, 60),
      plan: ['Standard', 'Pro', 'Business', 'Entreprise'].includes(input.plan) ? input.plan : 'Standard',
      note: String(input.note || '').trim().slice(0, 400),
      status: input.status === 'suspendu' ? 'suspendu' : 'actif'
    };
    if (!fields.name) throw new Error('Le nom du client est obligatoire.');
    if (input.id) {
      if (this.db) {
        this.db.prepare('UPDATE clients SET name=?, phone=?, city=?, plan=?, note=?, status=? WHERE id=?').run(
          fields.name, fields.phone, fields.city, fields.plan, fields.note, fields.status, Number(input.id)
        );
      } else {
        const c = this.data.clients.find((x) => x.id === Number(input.id));
        Object.assign(c, fields);
        this.saveJson();
      }
      return this.client(Number(input.id));
    }
    if (this.db) {
      const info = this.db
        .prepare('INSERT INTO clients(name,phone,city,plan,note,status,created) VALUES (?,?,?,?,?,?,?)')
        .run(fields.name, fields.phone, fields.city, fields.plan, fields.note, fields.status, now);
      return this.client(Number(info.lastInsertRowid));
    }
    const row = { id: this.data.nextClient++, ...fields, created: now };
    this.data.clients.push(row);
    this.saveJson();
    return row;
  }

  client(id) {
    return this.db
      ? this.db.prepare('SELECT * FROM clients WHERE id=?').get(Number(id))
      : this.data.clients.find((c) => c.id === Number(id));
  }

  deleteClient(id) {
    const num = Number(id);
    if (this.db) {
      this.db.prepare('DELETE FROM devices WHERE client_id=?').run(num);
      this.db.prepare('DELETE FROM access_log WHERE client_id=?').run(num);
      this.db.prepare('DELETE FROM clients WHERE id=?').run(num);
    } else {
      this.data.clients = this.data.clients.filter((c) => c.id !== num);
      this.data.devices = this.data.devices.filter((d) => d.client_id !== num);
      this.data.log = this.data.log.filter((l) => l.client_id !== num);
      this.saveJson();
    }
    return true;
  }

  // ---- devices ----
  listDevices(clientId) {
    if (clientId) {
      return this.db
        ? this.db.prepare('SELECT * FROM devices WHERE client_id=? ORDER BY first_seen DESC').all(Number(clientId))
        : this.data.devices.filter((d) => d.client_id === Number(clientId)).sort((a, b) => b.first_seen - a.first_seen);
    }
    const rows = this.db
      ? this.db.prepare('SELECT d.*, c.name AS client_name FROM devices d LEFT JOIN clients c ON c.id=d.client_id ORDER BY d.first_seen DESC').all()
      : this.data.devices.map((d) => ({ ...d, client_name: (this.client(d.client_id) || {}).name || '' }));
    return rows;
  }

  addDevice(input) {
    const now = Date.now();
    const code = String(input.code || '').trim().toUpperCase().slice(0, 40);
    if (!input.clientId) throw new Error('Choisissez un client.');
    if (!/^[A-Z0-9-]{4,}$/.test(code)) throw new Error("Code machine invalide (ex : ABCD-EFGH-IJKL-MNOP).");
    if (this.db) {
      const exists = this.db.prepare('SELECT id FROM devices WHERE client_id=? AND code=?').get(Number(input.clientId), code);
      if (exists) {
        this.db.prepare('UPDATE devices SET last_seen=?, label=?, platform=? WHERE id=?').run(
          now, String(input.label || '').slice(0, 60), String(input.platform || 'Windows').slice(0, 30), exists.id
        );
        return this.db.prepare('SELECT * FROM devices WHERE id=?').get(exists.id);
      }
      const info = this.db
        .prepare('INSERT INTO devices(client_id,code,label,platform,status,first_seen,last_seen) VALUES (?,?,?,?,?,?,?)')
        .run(Number(input.clientId), code, String(input.label || '').slice(0, 60), String(input.platform || 'Windows').slice(0, 30), 'autorise', now, now);
      return this.db.prepare('SELECT * FROM devices WHERE id=?').get(Number(info.lastInsertRowid));
    }
    const found = this.data.devices.find((d) => d.client_id === Number(input.clientId) && d.code === code);
    if (found) {
      found.last_seen = now;
      this.saveJson();
      return found;
    }
    const row = {
      id: this.data.nextDevice++, client_id: Number(input.clientId), code,
      label: String(input.label || '').slice(0, 60), platform: String(input.platform || 'Windows'),
      status: 'autorise', first_seen: now, last_seen: now
    };
    this.data.devices.push(row);
    this.saveJson();
    return row;
  }

  updateDevice(input) {
    const id = Number(input.id);
    const code = String(input.code || '').trim().toUpperCase().slice(0, 40);
    if (!/^[A-Z0-9-]{4,}$/.test(code)) throw new Error("Code machine invalide (ex : ABCD-EFGH-IJKL-MNOP).");
    const label = String(input.label || '').trim().slice(0, 60);
    const platform = String(input.platform || 'Windows').slice(0, 30);
    if (this.db) {
      const cur = this.db.prepare('SELECT * FROM devices WHERE id=?').get(id);
      if (!cur) throw new Error('Machine introuvable.');
      const dup = this.db.prepare('SELECT id FROM devices WHERE client_id=? AND code=? AND id<>?').get(cur.client_id, code, id);
      if (dup) throw new Error('Ce code machine est déjà rattaché à ce client.');
      this.db.prepare('UPDATE devices SET code=?, label=?, platform=? WHERE id=?').run(code, label, platform, id);
      this.logAccess({ clientId: cur.client_id, code, result: 'modifie', reason: 'appareil modifie' });
      return this.db.prepare('SELECT * FROM devices WHERE id=?').get(id);
    }
    const d = this.data.devices.find((x) => x.id === id);
    if (!d) throw new Error('Machine introuvable.');
    if (this.data.devices.some((x) => x.id !== id && x.client_id === d.client_id && x.code === code)) {
      throw new Error('Ce code machine est déjà rattaché à ce client.');
    }
    d.code = code;
    d.label = label;
    d.platform = platform;
    this.saveJson();
    this.logAccess({ clientId: d.client_id, code, result: 'modifie', reason: 'appareil modifie' });
    return d;
  }

  setDeviceStatus(id, status, clientId, code) {
    const safe = status === 'bloque' ? 'bloque' : 'autorise';
    if (this.db) this.db.prepare('UPDATE devices SET status=? WHERE id=?').run(safe, Number(id));
    else {
      const d = this.data.devices.find((x) => x.id === Number(id));
      if (d) d.status = safe;
      this.saveJson();
    }
    this.logAccess({ clientId, code: code || '', result: safe === 'bloque' ? 'bloque' : 'autorise', reason: 'action operateeur' });
    return { ok: true, status: safe };
  }

  deleteDevice(id, clientId, code) {
    if (this.db) this.db.prepare('DELETE FROM devices WHERE id=?').run(Number(id));
    else {
      this.data.devices = this.data.devices.filter((d) => d.id !== Number(id));
      this.saveJson();
    }
    this.logAccess({ clientId, code: code || '', result: 'supprime', reason: 'machine retiree' });
    return { ok: true };
  }

  // ---- log ----
  logAccess(entry) {
    if (this.db) {
      this.db.prepare('INSERT INTO access_log(ts,client_id,code,result,reason) VALUES (?,?,?,?,?)').run(
        Date.now(), entry.clientId ? Number(entry.clientId) : null, String(entry.code || '').slice(0, 40),
        String(entry.result || 'acces').slice(0, 30), String(entry.reason || '').slice(0, 200)
      );
      this.db.prepare('DELETE FROM access_log WHERE id <= (SELECT MAX(id) - 5000 FROM access_log)').run();
    } else {
      this.data.log.push({
        id: this.data.nextLog++, ts: Date.now(), client_id: entry.clientId || null,
        code: String(entry.code || '').slice(0, 40), result: entry.result || 'acces', reason: entry.reason || ''
      });
      if (this.data.log.length > 5000) this.data.log.splice(0, this.data.log.length - 5000);
      this.saveJson();
    }
  }

  logs(limit = 80) {
    const n = Math.min(Number(limit) || 80, 1000);
    return this.db
      ? this.db.prepare('SELECT l.*, c.name AS client_name FROM access_log l LEFT JOIN clients c ON c.id=l.client_id ORDER BY l.ts DESC LIMIT ?').all(n)
      : this.data.log.slice().sort((a, b) => b.ts - a.ts).slice(0, n);
  }

  stats() {
    const clients = this.clientCount();
    const devices = this.db
      ? this.db.prepare('SELECT COUNT(*) AS n FROM devices').get().n
      : this.data.devices.length;
    const blocked = this.db
      ? this.db.prepare("SELECT COUNT(*) AS n FROM devices WHERE status='bloque'").get().n
      : this.data.devices.filter((d) => d.status === 'bloque').length;
    const week = Date.now() - 7 * 86400000;
    const recent = this.db
      ? this.db.prepare('SELECT COUNT(*) AS n FROM access_log WHERE ts>=?').get(week).n
      : this.data.log.filter((l) => l.ts >= week).length;
    const perPlan = {};
    for (const c of this.listClients()) perPlan[c.plan] = (perPlan[c.plan] || 0) + 1;
    return { clients, devices, blocked, recent, perPlan };
  }

  backup(dest) {
    const target = String(dest || '');
    if (!target) throw new Error('Destination de sauvegarde manquante.');
    if (this.jsonMode) {
      this.saveJson();
      fs.copyFileSync(this.jsonFile, target);
    } else {
      try {
        this.db.exec("VACUUM INTO '" + target.replace(/'/g, "''") + "'");
      } catch {
        fs.copyFileSync(this.file, target);
      }
    }
    return { file: target };
  }

  csv(kind) {
    const esc = (v) => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"';
    const rows = [['Type', 'Colonnes']];
    if (kind === 'journal') {
      rows[0] = ['Horodatage', 'Evenement', 'Machine', 'Client', 'Detail'];
      for (const r of this.logs(1000)) {
        rows.push([new Date(r.ts).toLocaleString('fr-FR'), r.result, r.code, r.client_name || '', r.reason]);
      }
      return '\ufeff' + rows.map((r) => r.map(esc).join(';')).join('\r\n');
    }
    if (kind === 'clients') {
      rows[0] = ['Nom', 'Telephone', 'Ville', 'Formule', 'Statut', 'Machines', 'Cree le', 'Note'];
      for (const c of this.listClients()) {
        const devs = this.listDevices(c.id);
        rows.push([c.name, c.phone, c.city, c.plan, c.status, devs.length, new Date(c.created).toLocaleString('fr-FR'), c.note]);
      }
    } else {
      rows[0] = ['Client', 'Code machine', 'Libelle', 'Systeme', 'Statut', 'Premiere fois', 'Derniere fois'];
      for (const d of this.listDevices()) {
        const c = this.client(d.client_id) || {};
        rows.push([c.name || '', d.code, d.label, d.platform, d.status, new Date(d.first_seen).toLocaleString('fr-FR'), d.last_seen ? new Date(d.last_seen).toLocaleString('fr-FR') : '']);
      }
    }
    return '' + rows.map((r) => r.map(esc).join(';')).join('\r\n');
  }

  /* ---------- presence : postes vus par le relais (table dediee, jamais dans devices) ---------- */
  presenceSync(posts) {
    const now = Date.now();
    const keep = now - 5 * 60 * 1000;
    const rows = (posts || []).filter((p) => p && p.code && p.ageMs !== null && p.ageMs !== undefined);
    if (this.db) {
      const get = this.db.prepare('SELECT first_seen FROM presence WHERE code=?');
      const up = this.db.prepare(
        'INSERT INTO presence(code,app,version,platform,interval,first_seen,last_seen) VALUES (?,?,?,?,?,?,?) ' +
        'ON CONFLICT(code) DO UPDATE SET app=excluded.app, version=excluded.version, platform=excluded.platform, interval=excluded.interval, last_seen=excluded.last_seen'
      );
      for (const p of rows) {
        const last = now - Number(p.ageMs);
        const cur = get.get(p.code);
        up.run(p.code, p.app || '', p.version || '', p.platform || '', Number(p.interval) || 0, cur ? cur.first_seen : last, last);
      }
      this.db.prepare('DELETE FROM presence WHERE last_seen < ?').run(keep);
      return;
    }
    this.data.presence = this.data.presence || [];
    for (const p of rows) {
      const last = now - Number(p.ageMs);
      const cur = this.data.presence.find((x) => x.code === p.code);
      if (cur) {
        cur.app = p.app || ''; cur.version = p.version || ''; cur.platform = p.platform || '';
        cur.interval = Number(p.interval) || 0; cur.last_seen = last;
      } else {
        this.data.presence.push({
          code: p.code, app: p.app || '', version: p.version || '', platform: p.platform || '',
          interval: Number(p.interval) || 0, first_seen: last, last_seen: last
        });
      }
    }
    this.data.presence = this.data.presence.filter((x) => x.last_seen >= keep);
    this.saveJson();
  }

  presenceUnknown() {
    const known = new Set((this.listDevices() || []).map((d) => String(d.code || '').toUpperCase()));
    const rows = this.db
      ? this.db.prepare('SELECT * FROM presence ORDER BY last_seen DESC').all()
      : (this.data.presence || []).slice().sort((a, b) => b.last_seen - a.last_seen);
    return rows.filter((r) => !known.has(String(r.code).toUpperCase()));
  }

  presenceRemove(code) {
    const up = String(code || '').trim().toUpperCase();
    if (this.db) this.db.prepare('DELETE FROM presence WHERE code=?').run(up);
    else {
      this.data.presence = (this.data.presence || []).filter((x) => x.code !== up);
      this.saveJson();
    }
    return true;
  }

  getSetting(key, fallback = '') {
    if (this.db) {
      const row = this.db.prepare('SELECT value FROM settings WHERE key=?').get(key);
      return row ? row.value : fallback;
    }
    return (this.data.settings || {})[key] ?? fallback;
  }

  setSetting(key, value) {
    if (this.db) {
      this.db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
    } else {
      this.data.settings = this.data.settings || {};
      this.data.settings[key] = String(value);
      this.saveJson();
    }
    return true;
  }

  close() {
    if (this.db) {
      try { this.db.close(); } catch { /* deja fermee */ }
      this.db = null;
    }
  }
}

module.exports = { Store };
