'use strict';

// Relais SassOmar : un Worker + UN Durable Object central (id fixe "sassomar").
// Il transporte des clés SASSO1 déjà signées par la Console et l'état de présence.
// Il ne détient AUCUNE clé privée : même compromis, il ne peut pas fabriquer de licence.

const CODE_RE = /^[A-Z0-9-]{4,40}$/;
const SECRET_RE = /^[a-f0-9]{32,128}$/i;
const ID_RE = /^[a-f0-9]{16,64}$/;
const ORDER_PREFIX = 'SASSOR1';
const ORDER_LID_RE = /^SO-[A-Z0-9-]{4,}$/;
const B64U_RE = /^[A-Za-z0-9_-]+$/;
const TENANT_RE = /^\/t\/([a-f0-9]{16,40})(\/.*)$/;
const ENVELOPE_TTL = 60 * 1000;
const ACK_TTL = 60 * 1000;
const PRESENCE_TTL = 10 * 60 * 1000;
const FAST_FRESH_MS = 15 * 1000;
const MAX_BODY = 4096;
const MAX_ORDER = 2000;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });

function ctEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i += 1) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function sha256hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

const clip = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);

function decodeOrder(key) {
  if (typeof key !== 'string' || key.length > MAX_ORDER) return null;
  const parts = key.split('.');
  if (parts.length !== 3 || parts[0] !== ORDER_PREFIX || !B64U_RE.test(parts[1]) || !B64U_RE.test(parts[2])) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    const p = JSON.parse(new TextDecoder().decode(bytes));
    if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
    if (p.type !== 'revoke' || p.v !== 1) return null;
    if (typeof p.lid !== 'string' || !ORDER_LID_RE.test(p.lid)) return null;
    if (p.machine !== '*' && !(typeof p.machine === 'string' && CODE_RE.test(p.machine))) return null;
    if (!Number.isInteger(p.issuedAt) || p.issuedAt <= 0) return null;
    return p;
  } catch {
    return null;
  }
}

async function readJson(request) {
  try {
    const text = await request.text();
    if (!text || text.length > MAX_BODY) return null;
    const body = JSON.parse(text);
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

export class Relay {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.secrets = new Map(); // code -> sha256(secret), durabilisé sous "secret:<code>"
    this.presence = new Map(); // code -> { app, version, platform, interval, lastSeen, beatAt }
    this.envelopes = new Map(); // code -> { deliveryId, key, at }
    this.acks = new Map(); // code -> { deliveryId, lid, ok, message, at }
    // Ordres de revocation : machine (ou '*') -> [{ id, lid, machine, issuedAt, key, ackedAt, ackedBy }]
    // Durables sous "revoke:<machine>", jamais purges par un ack (tombstones).
    this.revokes = new Map();
    this.adminHash = null; // sha256 du jeton admin d'un espace locataire (/t/<tenant>/...) ; le global lit env.ADMIN_TOKEN
    this.ipWindow = new Map(); // ip -> { start, count }
    this.adminWindow = { start: 0, count: 0 };
    ctx.blockConcurrencyWhile(async () => {
      const admin = await ctx.storage.get('admin:hash');
      if (admin) this.adminHash = String(admin);
      const stored = await ctx.storage.list({ prefix: 'secret:' });
      for (const [k, v] of stored) this.secrets.set(k.slice('secret:'.length), String(v));
      const orders = await ctx.storage.list({ prefix: 'revoke:' });
      for (const [k, v] of orders) {
        try {
          const list = JSON.parse(v);
          if (Array.isArray(list)) this.revokes.set(k.slice('revoke:'.length), list);
        } catch { /* entree illisible ignoree */ }
      }
    });
  }

  async saveRevokes(machine) {
    const list = this.revokes.get(machine);
    if (!list || !list.length) {
      this.revokes.delete(machine);
      await this.ctx.storage.delete('revoke:' + machine);
      return;
    }
    await this.ctx.storage.put('revoke:' + machine, JSON.stringify(list));
  }

  // 200 : ordres cibles non acquittes + tous les '*' (acked = ack de CE code).
  // 403 / etat : ordres cibles y compris deja acquittes + tous les '*'.
  revokesFor(code, includeAcked) {
    const out = [];
    for (const [machine, list] of this.revokes) {
      if (machine !== '*' && machine !== code) continue;
      const wild = machine === '*';
      for (const o of list) {
        const acked = wild ? Boolean(o.ackedBy && o.ackedBy[code]) : o.ackedAt !== null && o.ackedAt !== undefined;
        if (!includeAcked && !wild && acked) continue;
        out.push({ id: o.id, lid: o.lid, key: o.key, acked });
      }
    }
    return out;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const method = request.method;
    const ip = request.headers.get('CF-Connecting-IP') || '0.0.0.0';
    const m = TENANT_RE.exec(url.pathname);
    const tenant = m ? m[1] : '';
    const path = m ? m[2] : url.pathname;
    try {
      if (url.pathname.startsWith('/t/') && !tenant) return json({ ok: false, error: 'introuvable' }, 404);
      if (method === 'POST' && path === '/admin/enroll') return await this.enroll(request, tenant);
      if (method === 'POST' && path === '/presence') return await this.onPresence(request, ip);
      if (method === 'GET' && path === '/inbox') return await this.onInbox(request, url);
      if (method === 'POST' && path === '/ack') return await this.onAck(request);
      if (method === 'GET' && path === '/admin/state') return await this.admin(request, tenant, () => this.state());
      if (method === 'POST' && path === '/admin/send') return await this.admin(request, tenant, () => this.send(request));
      if (method === 'POST' && path === '/admin/revoke') return await this.admin(request, tenant, () => this.adminRevoke(request));
      if (method === 'POST' && path === '/admin/reset') return await this.admin(request, tenant, () => this.reset(request));
      return json({ ok: false, error: 'introuvable' }, 404);
    } catch {
      return json({ ok: false, error: 'erreur interne' }, 500);
    }
  }

  /* ---------- contrôles d'accès ---------- */

  allowIp(ip, max) {
    const now = Date.now();
    const win = this.ipWindow.get(ip);
    if (!win || now - win.start >= 60000) {
      this.ipWindow.set(ip, { start: now, count: 1 });
      if (this.ipWindow.size > 5000) this.ipWindow.clear();
      return true;
    }
    win.count += 1;
    return win.count <= max;
  }

  async checkPost(request, code) {
    const secret = request.headers.get('X-Post-Secret') || '';
    if (!SECRET_RE.test(secret)) return { ok: false, status: 403, known: false };
    const hash = await sha256hex(secret.toLowerCase());
    const known = this.secrets.get(code);
    if (!known) return { ok: false, status: 403, known: false, hash };
    return { ok: ctEqual(known, hash), status: 403, hash };
  }

  allowAdmin() {
    const now = Date.now();
    if (now - this.adminWindow.start >= 60000) this.adminWindow = { start: now, count: 0 };
    this.adminWindow.count += 1;
    return this.adminWindow.count <= 60;
  }

  async admin(request, tenant, fn) {
    if (!this.allowAdmin()) return json({ ok: false, error: 'limite' }, 429);
    const header = request.headers.get('Authorization') || '';
    const given = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (tenant) {
      if (!this.adminHash) return json({ ok: false, error: 'non inscrit' }, 401);
      const hash = await sha256hex(given);
      if (!ctEqual(hash, this.adminHash)) return json({ ok: false, error: 'refuse' }, 401);
    } else {
      const expected = this.env.ADMIN_TOKEN;
      if (!expected) return json({ ok: false, error: 'relais non configure' }, 503);
      if (!ctEqual(given, expected)) return json({ ok: false, error: 'refuse' }, 401);
    }
    return fn();
  }

  // Espace personnel : le premier jeton presente inscrit son empreinte dans le Durable Object.
  // Ensuite seul ce jeton passe ; un autre jeton est refuse (409) sans rien ecraser.
  async enroll(request, tenant) {
    if (!tenant) return json({ ok: false, error: 'introuvable' }, 404);
    if (!this.allowAdmin()) return json({ ok: false, error: 'limite' }, 429);
    const body = await readJson(request);
    const token = body && typeof body.token === 'string' ? body.token.trim() : '';
    if (token.length < 16 || token.length > 200) return json({ ok: false, error: 'requete invalide' }, 400);
    const hash = await sha256hex(token);
    if (this.adminHash) {
      if (ctEqual(hash, this.adminHash)) return json({ ok: true });
      return json({ ok: false, error: 'deja inscrit' }, 409);
    }
    this.adminHash = hash;
    await this.ctx.storage.put('admin:hash', hash);
    return json({ ok: true });
  }

  /* ---------- routes publiques (poste client) ---------- */

  async onPresence(request, ip) {
    if (!this.allowIp(ip, 300)) return json({ ok: false, error: 'limite' }, 429);
    const body = await readJson(request);
    if (!body) return json({ ok: false, error: 'requete invalide' }, 400);
    const code = String(body.code || '').trim().toUpperCase();
    const interval = body.interval === 60 ? 60 : body.interval === 5 ? 5 : 0;
    if (!CODE_RE.test(code) || !interval) return json({ ok: false, error: 'requete invalide' }, 400);
    const secret = request.headers.get('X-Post-Secret') || '';
    // Un 403 porte quand meme les ordres de revocation signes (la confiance vient de la signature) :
    // un poste au secret desaligne applique sa revocation sans attendre /admin/reset.
    if (!SECRET_RE.test(secret)) {
      return json({ ok: false, error: 'poste non reconnu', revokes: this.revokesFor(code, true) }, 403);
    }
    const hash = await sha256hex(secret.toLowerCase());
    const known = this.secrets.get(code);
    if (!known) {
      // Première présence : enregistrement durable du secret (jamais purgé, seul /admin/reset l'efface).
      this.secrets.set(code, hash);
      await this.ctx.storage.put('secret:' + code, hash);
    } else if (!ctEqual(known, hash)) {
      return json({ ok: false, error: 'poste non reconnu', revokes: this.revokesFor(code, true) }, 403);
    }
    const now = Date.now();
    const prev = this.presence.get(code);
    if (prev && now - prev.beatAt < 1800) return json({ ok: false, error: 'trop frequent' }, 429);
    this.presence.set(code, {
      app: clip(body.app, 60), version: clip(body.version, 40), platform: clip(body.platform, 20),
      interval, lastSeen: now, beatAt: now
    });
    let pending = false;
    const env = this.envelopes.get(code);
    if (env) {
      if (now - env.at <= ENVELOPE_TTL) pending = true;
      else this.envelopes.delete(code);
    }
    return json({ ok: true, pending, revokes: this.revokesFor(code, false) });
  }

  async onInbox(request, url) {
    const code = String(url.searchParams.get('code') || '').trim().toUpperCase();
    if (!CODE_RE.test(code)) return json({ ok: false, error: 'requete invalide' }, 400);
    const check = await this.checkPost(request, code);
    if (!check.ok) return json({ ok: false, error: 'poste non reconnu' }, 403);
    const now = Date.now();
    const env = this.envelopes.get(code);
    if (!env || now - env.at > ENVELOPE_TTL) {
      this.envelopes.delete(code);
      return json({ ok: true, envelope: null });
    }
    this.envelopes.delete(code); // livraison au plus une fois
    return json({ ok: true, envelope: { deliveryId: env.deliveryId, key: env.key } });
  }

  async onAck(request) {
    const body = await readJson(request);
    if (!body) return json({ ok: false, error: 'requete invalide' }, 400);
    const code = String(body.code || '').trim().toUpperCase();
    if (!CODE_RE.test(code)) return json({ ok: false, error: 'requete invalide' }, 400);
    const check = await this.checkPost(request, code);
    if (!check.ok) return json({ ok: false, error: 'poste non reconnu' }, 403);
    if (body.kind === 'revoke') return await this.ackRevoke(code, body);
    this.acks.set(code, {
      deliveryId: clip(body.deliveryId, 64), lid: clip(body.lid, 40), ok: Boolean(body.ok),
      message: clip(body.message, 300), at: Date.now()
    });
    return json({ ok: true });
  }

  async ackRevoke(code, body) {
    const id = clip(body.id, 120);
    if (!id) return json({ ok: false, error: 'requete invalide' }, 400);
    let machine = null;
    let row = null;
    const own = this.revokes.get(code) || [];
    row = own.find((o) => o.id === id) || null;
    if (row) machine = code;
    else {
      const wild = this.revokes.get('*') || [];
      row = wild.find((o) => o.id === id) || null;
      if (row) machine = '*';
    }
    if (!row) return json({ ok: true }); // ordre inconnu : rien a confirmer
    if (body.ok) {
      const now = Date.now();
      if (machine === '*') {
        // Ack strictement par code : la diffusion aux autres postes continue.
        row.ackedBy = row.ackedBy || {};
        row.ackedBy[code] = now;
      } else {
        row.ackedAt = now;
      }
      await this.saveRevokes(machine);
    }
    return json({ ok: true });
  }

  /* ---------- routes admin ---------- */

  state() {
    const now = Date.now();
    const codes = new Set([...this.presence.keys(), ...this.secrets.keys()]);
    const posts = [];
    for (const code of codes) {
      const p = this.presence.get(code);
      const env = this.envelopes.get(code);
      const ack = this.acks.get(code);
      const envLive = env && now - env.at <= ENVELOPE_TTL;
      const ackLive = ack && now - ack.at <= ACK_TTL;
      if (env && !envLive) this.envelopes.delete(code);
      if (ack && !ackLive) this.acks.delete(code);
      const live = p && now - p.lastSeen <= PRESENCE_TTL;
      if (p && !live) this.presence.delete(code);
      posts.push({
        code,
        app: live ? p.app : '',
        version: live ? p.version : '',
        platform: live ? p.platform : '',
        interval: live ? p.interval : 0,
        ageMs: live ? now - p.lastSeen : null,
        registered: true,
        pending: Boolean(envLive),
        ack: ackLive ? { deliveryId: ack.deliveryId, lid: ack.lid, ok: ack.ok, message: ack.message, at: ack.at } : null
      });
    }
    const revokes = [];
    for (const list of this.revokes.values()) {
      for (const o of list) {
        revokes.push({
          id: o.id, machine: o.machine, lid: o.lid, issuedAt: o.issuedAt,
          ackedAt: o.ackedAt === undefined ? null : o.ackedAt,
          ackedBy: { ...(o.ackedBy || {}) }
        });
      }
    }
    return json({ ok: true, posts, revokes });
  }

  async send(request) {
    const body = await readJson(request);
    if (!body) return json({ ok: false, error: 'requete invalide' }, 400);
    const code = String(body.code || '').trim().toUpperCase();
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    const deliveryId = String(body.deliveryId || '').trim().toLowerCase();
    if (!CODE_RE.test(code) || !ID_RE.test(deliveryId) || !key.startsWith('SASSO1.') || key.length > 4000) {
      return json({ ok: false, error: 'requete invalide' }, 400);
    }
    const p = this.presence.get(code);
    const now = Date.now();
    if (!p || p.interval !== 5 || now - p.lastSeen >= FAST_FRESH_MS) {
      return json({ ok: false, error: 'poste non joignable en direct' }, 409);
    }
    this.envelopes.set(code, { deliveryId, key, at: now });
    return json({ ok: true });
  }

  async adminRevoke(request) {
    const body = await readJson(request);
    if (!body) return json({ ok: false, error: 'requete invalide' }, 400);
    const code = String(body.code || '').trim().toUpperCase();
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    if ((code !== '*' && !CODE_RE.test(code)) || !key.startsWith(ORDER_PREFIX + '.') || key.length > MAX_ORDER) {
      return json({ ok: false, error: 'requete invalide' }, 400);
    }
    const order = decodeOrder(key);
    if (!order || order.machine !== code) return json({ ok: false, error: 'ordre invalide' }, 400);
    const id = order.lid + '@' + order.machine;
    const list = this.revokes.get(code) || [];
    if (!list.some((o) => o.id === id)) {
      list.push({ id, lid: order.lid, machine: order.machine, issuedAt: order.issuedAt, key, ackedAt: null, ackedBy: {} });
      this.revokes.set(code, list);
      await this.saveRevokes(code);
    }
    return json({ ok: true, id });
  }

  async reset(request) {
    const body = await readJson(request);
    if (!body) return json({ ok: false, error: 'requete invalide' }, 400);
    const code = String(body.code || '').trim().toUpperCase();
    if (!CODE_RE.test(code)) return json({ ok: false, error: 'requete invalide' }, 400);
    this.secrets.delete(code);
    await this.ctx.storage.delete('secret:' + code);
    this.presence.delete(code);
    this.envelopes.delete(code);
    this.acks.delete(code);
    // Les ordres de revocation sont conserves (tombstones) et remis en attente pour ce code.
    const own = this.revokes.get(code);
    if (own) {
      for (const o of own) o.ackedAt = null;
      await this.saveRevokes(code);
    }
    const wild = this.revokes.get('*');
    if (wild) {
      let changed = false;
      for (const o of wild) {
        if (o.ackedBy && Object.prototype.hasOwnProperty.call(o.ackedBy, code)) {
          delete o.ackedBy[code];
          changed = true;
        }
      }
      if (changed) await this.saveRevokes('*');
    }
    return json({ ok: true });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/t/')) {
      const m = TENANT_RE.exec(url.pathname);
      if (!m) return json({ ok: false, error: 'introuvable' }, 404);
      return env.RELAY.get(env.RELAY.idFromName('tenant:' + m[1])).fetch(request);
    }
    // Espace global historique (clients compiles avant les espaces personnels).
    const id = env.RELAY.idFromName('sassomar');
    return env.RELAY.get(id).fetch(request);
  }
};
