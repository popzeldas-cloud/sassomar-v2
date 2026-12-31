'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Relay, resolveBase, resolveTenant, isEnabled, RELAY_URL, RELAY_TENANT } = require('../shell/src/main/relay');

const CODE = 'MACH-0001-AAAA-BBBB';
const SECRET = 'a'.repeat(64);
const DELIVERY = '0123456789abcdef0123456789abcdef';
const KEY = 'SASSO1.eyJ2IjoxfQ.c2ln';

const servers = [];
function startServer(handler) {
  return new Promise((resolve) => {
    const seen = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        let body = null;
        try { body = raw ? JSON.parse(raw) : null; } catch { /* ignore */ }
        const call = { method: req.method, url: req.url, headers: req.headers, body };
        seen.push(call);
        const out = handler(call) || {};
        res.writeHead(out.status || 200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(out.body === undefined ? { ok: true } : out.body));
      });
    });
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve({ server, url: 'http://127.0.0.1:' + server.address().port, seen }));
  });
}

test.after(() => {
  delete process.env.SASSOMAR_RELAY_URL;
  delete process.env.SASSOMAR_RELAY_TENANT;
  for (const s of servers) { try { s.close(); } catch { /* deja ferme */ } }
});

function makeRelay(url, opts = {}) {
  process.env.SASSOMAR_RELAY_URL = url;
  delete process.env.SASSOMAR_RELAY_TENANT;
  return new Relay({
    code: CODE, secret: SECRET, app: 'Facturo', version: '1.0.0', platform: 'win32',
    isPackaged: false, onEnvelope: async () => {}, onNotice: () => {}, ...opts
  });
}

test('URL : surcharge de test ignoree en exe, http refuse en exe', () => {
  process.env.SASSOMAR_RELAY_URL = 'http://127.0.0.1:8787';
  assert.equal(resolveBase(true), RELAY_URL);
  assert.equal(isEnabled(true, CODE), /^https:\/\//.test(RELAY_URL) && !RELAY_URL.includes('REMPLACER'));
  assert.equal(resolveBase(false), 'http://127.0.0.1:8787');
  assert.equal(isEnabled(false, CODE), true);
});

test('URL : code ou secret invalide desactive le relais', () => {
  process.env.SASSOMAR_RELAY_URL = 'http://127.0.0.1:8787';
  assert.equal(isEnabled(false, 'abc'), false);
  assert.equal(isEnabled(false, ''), false);
  assert.equal(isEnabled(false, 'ABCD-EFGH'), true);
  const bad = makeRelay('http://127.0.0.1:8787', { secret: 'trop-court' });
  assert.equal(bad.enabled, false);
  const missing = makeRelay('http://127.0.0.1:8787', { code: '' });
  assert.equal(missing.enabled, false);
});

test('presence 5 s : secret en en-tete, pas de /inbox sans pending, bandeau attente', async () => {
  const srv = await startServer((c) => (c.url === '/presence' ? { body: { ok: true, pending: false } } : { body: { ok: true } }));
  const notices = [];
  const relay = makeRelay(srv.url, { onNotice: (t) => notices.push(t) });
  relay.mode = 'fast';
  await relay.beat();
  relay.stop();
  assert.equal(srv.seen.length, 1);
  assert.equal(srv.seen[0].method, 'POST');
  assert.equal(srv.seen[0].url, '/presence');
  assert.equal(srv.seen[0].headers['x-post-secret'], SECRET);
  assert.deepEqual(srv.seen[0].body, {
    code: CODE, app: 'Facturo', version: '1.0.0', platform: 'win32', interval: 5
  });
  assert.equal(notices.length, 1);
  assert.match(notices[0], /Activation à distance en attente/);
});

test('mode 60 s : cadence annoncee a 60', async () => {
  const srv = await startServer((c) => (c.url === '/presence' ? { body: { ok: true, pending: false } } : { body: { ok: true } }));
  const relay = makeRelay(srv.url);
  relay.mode = 'slow';
  await relay.beat();
  relay.stop();
  assert.equal(srv.seen[0].body.interval, 60);
  assert.equal(srv.seen.some((c) => c.url.startsWith('/inbox')), false);
});

test('pending : /inbox est appele une fois et l enveloppe remonte', async () => {
  const srv = await startServer((c) => {
    if (c.url === '/presence') return { body: { ok: true, pending: true } };
    if (c.url.startsWith('/inbox')) return { body: { ok: true, envelope: { deliveryId: DELIVERY, key: KEY } } };
    return { body: { ok: true } };
  });
  const got = [];
  const relay = makeRelay(srv.url, { onEnvelope: async (env) => { got.push(env); } });
  relay.mode = 'fast';
  await relay.beat();
  relay.stop();
  assert.deepEqual(got, [{ deliveryId: DELIVERY, key: KEY }]);
  const inbox = srv.seen.find((c) => c.url.startsWith('/inbox'));
  assert.equal(inbox.method, 'GET');
  assert.equal(inbox.url, '/inbox?code=' + CODE);
  assert.equal(inbox.headers['x-post-secret'], SECRET);
});

test('403 du relais : message de reinitialisation, pas de /inbox', async () => {
  const srv = await startServer(() => ({ status: 403, body: { ok: false, error: 'poste non reconnu' } }));
  const notices = [];
  const relay = makeRelay(srv.url, { onNotice: (t) => notices.push(t) });
  relay.mode = 'fast';
  await relay.beat();
  relay.stop();
  assert.equal(srv.seen.length, 1);
  assert.match(notices[0], /réinitialiser ce poste/);
});

test('ack : contenu, secret, et nouvelle tentative apres un echec', async () => {
  let fails = 1;
  const srv = await startServer((c) => {
    if (c.url !== '/ack') return { body: { ok: true } };
    if (fails > 0) { fails -= 1; return { status: 500, body: { ok: false } }; }
    return { body: { ok: true } };
  });
  const relay = makeRelay(srv.url);
  const ack = { code: CODE, deliveryId: DELIVERY, lid: 'SO-TEST-0001', ok: true, message: 'Licence activee' };
  const ok = await relay.sendAck(ack);
  assert.equal(ok, true);
  const posts = srv.seen.filter((c) => c.url === '/ack');
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1].body, ack);
  assert.equal(posts[1].headers['x-post-secret'], SECRET);
});

test('coupure reseau : le battement echoue sans exception', async () => {
  const dead = await startServer(() => ({ body: {} }));
  await new Promise((r) => dead.server.close(r));
  const relay = makeRelay(dead.url);
  relay.mode = 'fast';
  await relay.beat();
  relay.stop();
  assert.equal(relay.mode, 'off');
});

test('espace personnel : tenant du relay-config prefixe /presence et /inbox', async () => {
  const TENANT = 'cd'.repeat(16);
  const srv = await startServer((c) => (c.url.endsWith('/presence')
    ? { body: { ok: true, pending: true } }
    : { body: { ok: true, envelope: null } }));
  process.env.SASSOMAR_RELAY_URL = srv.url;
  process.env.SASSOMAR_RELAY_TENANT = TENANT;
  const relay = new Relay({ code: CODE, secret: SECRET, app: 'Facturo', version: '1.0.0', platform: 'win32', isPackaged: false });
  delete process.env.SASSOMAR_RELAY_TENANT;
  assert.equal(relay.tenant, TENANT);
  relay.mode = 'fast';
  await relay.beat();
  relay.stop();
  assert.equal(srv.seen[0].url, '/t/' + TENANT + '/presence');
  assert.equal(srv.seen[1].url, '/t/' + TENANT + '/inbox?code=' + CODE);
  assert.equal(RELAY_TENANT, ''); // le relay-config du depot n'a pas de tenant : compilation legacy
});

test('espace personnel : tenant invalide ignore (relais global)', () => {
  process.env.SASSOMAR_RELAY_TENANT = 'pas-un-tenant';
  assert.equal(resolveTenant(false), '');
  process.env.SASSOMAR_RELAY_TENANT = 'AB'.repeat(16);
  assert.equal(resolveTenant(false), 'ab'.repeat(16));
  delete process.env.SASSOMAR_RELAY_TENANT;
});

test('arret : plus aucun battement apres stop', async () => {
  const srv = await startServer((c) => (c.url === '/presence' ? { body: { ok: true, pending: false } } : { body: { ok: true } }));
  const relay = makeRelay(srv.url);
  relay.setMode('fast');
  await new Promise((r) => setTimeout(r, 150));
  const afterFirst = srv.seen.length;
  assert.equal(afterFirst, 1);
  relay.stop();
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(srv.seen.length, afterFirst);
});
