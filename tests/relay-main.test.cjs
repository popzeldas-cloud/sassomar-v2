'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

// relais.json est lu dans SASSOMAR_VENDOR_DIR au chargement du module : dossier temporaire obligatoire.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sassomar-relais-test-'));
process.env.SASSOMAR_VENDOR_DIR = TMP;
const { makeRelay, verifyKeyForMachine } = require('../src/main/relay');
const lic = require('../src/shared/license');

const CONFIG_FILE = path.join(TMP, 'relais.json');
const TOKEN = 'jeton-admin-test-0123456789abcdef';
const CODE = 'MACH-0001-AAAA-BBBB';
const OTHER = 'MACH-0002-CCCC-DDDD';

function writeConfig(url, token) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify({ url, token }));
}
function clearConfig() {
  fs.rmSync(CONFIG_FILE, { force: true });
}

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
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: 'http://127.0.0.1:' + server.address().port, seen });
    });
  });
}

test.after(() => {
  delete process.env.SASSOMAR_RELAY_URL;
  for (const s of servers) { try { s.close(); } catch { /* deja ferme */ } }
  fs.rmSync(TMP, { recursive: true, force: true });
});

function readConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
}

const KEY_FILE = path.join(__dirname, '..', 'vendor', 'vendor-keys.json');
const privateKey = fs.existsSync(KEY_FILE)
  ? crypto.createPrivateKey(JSON.parse(fs.readFileSync(KEY_FILE, 'utf8')).privateKeyPem)
  : null;
const needsKeys = privateKey ? false : 'cles fabricant absentes (vendor/vendor-keys.json)';

function makeKey({ bindings = [{ machine: CODE, label: 'PC test', at: Date.now() }], expires = null } = {}) {
  return lic.signKey({
    v: 1, kid: 'TEST', lid: 'SO-TEST-0001',
    customer: { name: 'Client Test', phone: '', city: '' },
    plan: 'Pro', slots: 2, bindings,
    issued: Date.now() - 1000, expires, features: [], limits: {}, nonce: 'n1'
  }, privateKey);
}

function fakeKeygen(entry) {
  return { list: () => (entry ? [entry] : []) };
}

test('identite personnelle : generee au 1er lancement si aucun fichier, stable ensuite', async () => {
  const srv = await startServer((c) => {
    if (c.url.endsWith('/admin/enroll')) return { body: { ok: true } };
    return { body: { ok: true, posts: [{ code: CODE, ageMs: 1000, interval: 5 }] } };
  });
  clearConfig();
  process.env.SASSOMAR_RELAY_URL = srv.url;
  try {
    const relay = makeRelay({ keygen: fakeKeygen(null) });
    const st = relay.status();
    assert.equal(st.configured, true);
    assert.equal(st.source, 'fichier');
    assert.equal(st.url, srv.url);
    assert.equal(st.hasToken, false);
    assert.match(st.tenant, /^[a-f0-9]{32}$/);
    const cfg = readConfig();
    assert.deepEqual(cfg, { url: srv.url, tenant: st.tenant, token: cfg.token });
    assert.match(cfg.token, /^[a-f0-9]{64}$/);
    assert.equal(relay.tenant(), st.tenant);

    // 1er appel admin : enrolement de l'espace, puis requete prefixee /t/<tenant>
    const res = await relay.state();
    assert.equal(res.configured, true);
    assert.equal(res.tenant, st.tenant);
    assert.equal(res.posts.length, 1);
    assert.equal(srv.seen.length, 2);
    assert.equal(srv.seen[0].method, 'POST');
    assert.equal(srv.seen[0].url, '/t/' + st.tenant + '/admin/enroll');
    assert.deepEqual(srv.seen[0].body, { token: cfg.token });
    assert.equal(srv.seen[1].method, 'GET');
    assert.equal(srv.seen[1].url, '/t/' + st.tenant + '/admin/state');
    assert.equal(srv.seen[1].headers.authorization, 'Bearer ' + cfg.token);

    // 2e appel : pas de nouvel enrolement ; un redemarrage garde la meme identite
    await relay.state();
    assert.equal(srv.seen.length, 3);
    const again = makeRelay({ keygen: fakeKeygen(null) });
    assert.equal(again.status().tenant, st.tenant);
    await again.state();
    assert.equal(srv.seen.length, 5); // nouvelle instance : enrolement idempotent puis state
    assert.equal(srv.seen[3].url, '/t/' + st.tenant + '/admin/enroll');
    assert.equal(srv.seen[4].url, '/t/' + st.tenant + '/admin/state');
  } finally {
    delete process.env.SASSOMAR_RELAY_URL;
  }
});

test('identite personnelle : fichier existant sans tenant migre (meme URL, meme jeton)', async () => {
  const srv = await startServer((c) => {
    if (c.headers.authorization !== 'Bearer ' + TOKEN) return { status: 401, body: { ok: false } };
    return { body: { ok: true, posts: [] } };
  });
  writeConfig(srv.url, TOKEN);
  const relay = makeRelay({ keygen: fakeKeygen(null) });
  const st = relay.status();
  assert.match(st.tenant, /^[a-f0-9]{32}$/);
  assert.deepEqual(readConfig(), { url: srv.url, tenant: st.tenant, token: TOKEN });
  await relay.state();
  assert.equal(srv.seen[0].url, '/t/' + st.tenant + '/admin/enroll');
  assert.equal(srv.seen[1].url, '/t/' + st.tenant + '/admin/state');
});

test('identite personnelle : enrolement refuse (409) = message clair', async () => {
  const srv = await startServer((c) => (c.url.endsWith('/admin/enroll')
    ? { status: 409, body: { ok: false, error: 'deja inscrit' } }
    : { body: { ok: true, posts: [] } }));
  writeConfig(srv.url, TOKEN);
  const relay = makeRelay({ keygen: fakeKeygen(null) });
  await assert.rejects(() => relay.state(), /identité refusée/);
});

test('state : jeton admin en en-tete, reponse relayee', async () => {
  const posts = [{ code: CODE, ageMs: 1200, interval: 5, pending: false, ack: null }];
  const srv = await startServer((c) => {
    if (c.headers.authorization !== 'Bearer ' + TOKEN) return { status: 401, body: { ok: false } };
    return { body: { ok: true, posts } };
  });
  writeConfig(srv.url + '/', TOKEN);
  const relay = makeRelay({ keygen: fakeKeygen(null) });
  const res = await relay.state();
  assert.equal(res.configured, true);
  assert.deepEqual(res.posts, posts);
  const stateCall = srv.seen.find((c) => c.url.endsWith('/admin/state'));
  assert.equal(stateCall.method, 'GET');
  assert.equal(stateCall.url, '/t/' + res.tenant + '/admin/state');
  assert.equal(stateCall.headers.authorization, 'Bearer ' + TOKEN);
});

test('mauvais jeton : refuse par le relais', async () => {
  const srv = await startServer((c) => (c.headers.authorization === 'Bearer ' + TOKEN
    ? { body: { ok: true, posts: [] } }
    : { status: 401, body: { ok: false, error: 'refuse' } }));
  writeConfig(srv.url, 'mauvais-jeton');
  const relay = makeRelay({ keygen: fakeKeygen(null) });
  await assert.rejects(() => relay.state(), /Jeton admin refusé/);
  await assert.rejects(() => relay.reset(CODE), /Jeton admin refusé/);
  writeConfig(srv.url, TOKEN);
  await assert.rejects(() => relay.send({ code: CODE }), /Aucune licence active/);
});

test('coupure reseau : relais injoignable', async () => {
  const dead = await startServer(() => ({ body: {} }));
  await new Promise((r) => dead.server.close(r));
  writeConfig(dead.url, TOKEN);
  const relay = makeRelay({ keygen: fakeKeygen(null) });
  await assert.rejects(() => relay.state(), /Relais injoignable/);
  const key = privateKey ? makeKey() : null;
  if (key) {
    const kg = fakeKeygen({ lid: 'SO-TEST-0001', name: 'Client Test', revoked: false, expiresAt: null, machines: [CODE], lastKey: key });
    await assert.rejects(() => makeRelay({ keygen: kg }).send({ code: CODE }), /Relais injoignable/);
  }
});

test('limite du relais : 429 signale clairement', async () => {
  const srv = await startServer(() => ({ status: 429, body: { ok: false, error: 'limite' } }));
  writeConfig(srv.url, TOKEN);
  const relay = makeRelay({ keygen: fakeKeygen(null) });
  await assert.rejects(() => relay.state(), /trop de requêtes/);
});

test('send : licence absente, revoquee, expiree ou sans cle', { skip: needsKeys }, async () => {
  const srv = await startServer(() => ({ body: { ok: true } }));
  writeConfig(srv.url, TOKEN);
  const future = Date.now() + 86400000;
  const past = Date.now() - 1000;
  const base = { lid: 'SO-TEST-0001', name: 'Client Test', revoked: false, expiresAt: future, machines: [CODE] };

  const run = (entry, code = CODE) => makeRelay({ keygen: fakeKeygen(entry) }).send({ code });

  await assert.rejects(() => run(null), /Aucune licence active/);
  await assert.rejects(() => run({ ...base, revoked: true, lastKey: makeKey() }), /Aucune licence active/);
  await assert.rejects(() => run({ ...base, expiresAt: past, lastKey: makeKey() }), /Aucune licence active/);
  await assert.rejects(() => run({ ...base, machines: [OTHER], lastKey: makeKey() }), /Aucune licence active/);
  await assert.rejects(() => run({ ...base, lastKey: null }), /Aucune clé émise/);
  assert.equal(srv.seen.length, 0);
});

test('send : cle d une autre machine refusee avant tout envoi', { skip: needsKeys }, async () => {
  const srv = await startServer(() => ({ body: { ok: true } }));
  writeConfig(srv.url, TOKEN);
  const otherKey = makeKey({ bindings: [{ machine: OTHER, label: 'Autre PC', at: Date.now() }] });
  const kg = fakeKeygen({ lid: 'SO-TEST-0001', name: 'Client Test', revoked: false, expiresAt: null, machines: [CODE], lastKey: otherKey });
  await assert.rejects(() => makeRelay({ keygen: kg }).send({ code: CODE }), /n'est pas dans la clé émise/);
  assert.equal(srv.seen.length, 0);
});

test('send : cle expiree refusee avant tout envoi', { skip: needsKeys }, async () => {
  const srv = await startServer(() => ({ body: { ok: true } }));
  writeConfig(srv.url, TOKEN);
  const expiredKey = makeKey({ expires: Date.now() - 5000 });
  const kg = fakeKeygen({ lid: 'SO-TEST-0001', name: 'Client Test', revoked: false, expiresAt: null, machines: [CODE], lastKey: expiredKey });
  await assert.rejects(() => makeRelay({ keygen: kg }).send({ code: CODE }), /expirée/);
  assert.equal(srv.seen.length, 0);
});

test('send : cle valide envoyee au relais avec code, cle et deliveryId', { skip: needsKeys }, async () => {
  const srv = await startServer((c) => {
    if (c.method === 'POST' && c.url.endsWith('/admin/enroll')) return { body: { ok: true } };
    if (c.method === 'POST' && c.url.endsWith('/admin/send')) return { body: { ok: true } };
    return { status: 404, body: { ok: false } };
  });
  writeConfig(srv.url, TOKEN);
  const key = makeKey();
  const kg = fakeKeygen({ lid: 'SO-TEST-0001', name: 'Client Test', revoked: false, expiresAt: null, machines: [CODE], lastKey: key });
  const res = await makeRelay({ keygen: kg }).send({ code: CODE.toLowerCase() });
  assert.equal(res.lid, 'SO-TEST-0001');
  assert.equal(res.code, CODE);
  assert.match(res.deliveryId, /^[a-f0-9]{32}$/);
  const sendCall = srv.seen.find((c) => c.url.endsWith('/admin/send'));
  assert.equal(srv.seen.length, 2); // enrolement + envoi
  assert.match(sendCall.url, /^\/t\/[a-f0-9]{32}\/admin\/send$/);
  assert.equal(sendCall.headers.authorization, 'Bearer ' + TOKEN);
  assert.equal(sendCall.body.code, CODE);
  assert.equal(sendCall.body.key, key);
  assert.equal(sendCall.body.deliveryId, res.deliveryId);
});

test('send : poste en mode 60 s ou trop ancien = 409 explicite', async () => {
  const srv = await startServer((c) => {
    if (c.url.endsWith('/admin/enroll')) return { body: { ok: true } };
    return { status: 409, body: { ok: false, error: 'poste non joignable en direct' } };
  });
  writeConfig(srv.url, TOKEN);
  const key = privateKey ? makeKey() : 'SASSO1.eyJ2IjoxfQ.c2ln';
  const kg = fakeKeygen({ lid: 'SO-TEST-0001', name: 'Client Test', revoked: false, expiresAt: null, machines: [CODE], lastKey: key });
  if (!privateKey) return;
  await assert.rejects(() => makeRelay({ keygen: kg }).send({ code: CODE }), /Poste non joignable en direct/);
});

test('revoke : ordre depose sur /admin/revoke, state expose les ordres', async () => {
  const order = 'SASSOR1.eyJ0eXBlIjoicmV2b2tlIn0.c2ln';
  const revokes = [{ id: 'SO-TEST-0001@' + CODE, machine: CODE, lid: 'SO-TEST-0001', issuedAt: 1, ackedAt: null, ackedBy: {} }];
  const srv = await startServer((c) => (c.headers.authorization === 'Bearer ' + TOKEN
    ? { body: { ok: true, id: revokes[0].id, posts: [], revokes } }
    : { status: 401, body: { ok: false } }));
  writeConfig(srv.url, TOKEN);
  const relay = makeRelay({ keygen: fakeKeygen(null) });
  const res = await relay.revoke({ code: CODE.toLowerCase(), key: order });
  assert.equal(res.ok, true);
  assert.equal(res.id, revokes[0].id);
  const post = srv.seen.find((c) => c.url.endsWith('/admin/revoke'));
  assert.equal(post.method, 'POST');
  assert.equal(post.headers.authorization, 'Bearer ' + TOKEN);
  assert.deepEqual(post.body, { code: CODE, key: order });
  const st = await relay.state();
  assert.deepEqual(st.revokes, revokes);
});

test('reset : envoie le code et remonte les erreurs', async () => {
  const srv = await startServer((c) => {
    if (c.headers.authorization !== 'Bearer ' + TOKEN) return { status: 401, body: { ok: false } };
    return { body: { ok: true } };
  });
  writeConfig(srv.url, TOKEN);
  const relay = makeRelay({ keygen: fakeKeygen(null) });
  assert.deepEqual(await relay.reset(CODE.toLowerCase()), { ok: true });
  assert.equal(srv.seen[0].url.endsWith('/admin/enroll'), true);
  const resetCall = srv.seen.find((c) => c.url.endsWith('/admin/reset'));
  assert.equal(resetCall.method, 'POST');
  assert.deepEqual(resetCall.body, { code: CODE });
  writeConfig(srv.url, 'mauvais');
  await assert.rejects(() => relay.reset(CODE), /Jeton admin refusé/);
});

function fakeStore() {
  const m = new Map();
  return {
    getSetting: (k, f = '') => (m.has(k) ? m.get(k) : f),
    setSetting: (k, v) => { m.set(k, String(v)); return true; }
  };
}

test('reglages Console : prioritaires sur vendor/relais.json', async () => {
  const token2 = 'jeton-reglages-0123456789abcdef';
  const store = fakeStore();
  const srv = await startServer((c) => (c.headers.authorization === 'Bearer ' + token2
    ? { body: { ok: true, posts: [{ code: CODE, ageMs: 1000, interval: 5 }] } }
    : { status: 401, body: { ok: false } }));
  const relay = makeRelay({ keygen: fakeKeygen(null), store });
  assert.deepEqual(relay.configure({ url: srv.url + '/', token: token2 }), { configured: true, url: srv.url, source: 'reglages', tenant: '', hasToken: true });
  assert.equal(store.getSetting('relay_token'), token2);
  atomic: {
    writeConfig('http://127.0.0.1:1', 'jeton-fichier-0123456789abcdef');
    const res = await relay.state();
    assert.equal(res.posts.length, 1);
    assert.equal(srv.seen[0].url, '/admin/state');
    assert.equal(srv.seen[0].headers.authorization, 'Bearer ' + token2);
    assert.deepEqual(relay.status(), { configured: true, url: srv.url, source: 'reglages', tenant: '', hasToken: true });
  }
  const after = relay.clearConfig();
  assert.equal(after.source, 'fichier');
  assert.equal(after.hasToken, false);
  assert.match(after.tenant, /^[a-f0-9]{32}$/);
  await assert.rejects(() => relay.state(), /Relais injoignable/);
});

test('reglages Console : validation URL et jeton, jeton vide conserve l existant', () => {
  const store = fakeStore();
  const relay = makeRelay({ keygen: fakeKeygen(null), store });
  assert.throws(() => relay.configure({ url: 'http://exemple.com', token: 'x'.repeat(32) }), /URL invalide/);
  assert.throws(() => relay.configure({ url: 'ftp://x', token: 'x'.repeat(32) }), /URL invalide/);
  assert.throws(() => relay.configure({ url: 'https://relais.exemple.workers.dev', token: '' }), /Jeton admin/);
  assert.throws(() => relay.configure({ url: 'https://relais.exemple.workers.dev', token: 'court' }), /Jeton admin/);
  const ok = relay.configure({ url: 'https://relais.exemple.workers.dev/', token: 'a'.repeat(32) });
  assert.deepEqual(ok, { configured: true, url: 'https://relais.exemple.workers.dev', source: 'reglages', tenant: '', hasToken: true });
  const keep = relay.configure({ url: 'http://127.0.0.1:8787', token: '' });
  assert.equal(keep.url, 'http://127.0.0.1:8787');
  assert.equal(store.getSetting('relay_token'), 'a'.repeat(32));
  assert.throws(() => makeRelay({ keygen: fakeKeygen(null) }).configure({ url: 'https://x.y', token: 'a'.repeat(32) }), /indisponibles/);
});

test('verifyKeyForMachine : cle invalide, autre machine, expiree, valide', { skip: needsKeys }, () => {
  assert.equal(verifyKeyForMachine('SASSO1.abc.def', CODE).ok, false);
  assert.equal(verifyKeyForMachine('pas une cle', CODE).ok, false);

  const other = makeKey({ bindings: [{ machine: OTHER, label: '', at: Date.now() }] });
  assert.match(verifyKeyForMachine(other, CODE).error, /n'est pas dans la clé émise/);

  const expired = makeKey({ expires: Date.now() - 1 });
  assert.match(verifyKeyForMachine(expired, CODE).error, /expirée/);

  const good = makeKey();
  assert.equal(verifyKeyForMachine(good, CODE.toLowerCase()).ok, true);
  assert.match(verifyKeyForMachine(good, OTHER).error, /n'est pas dans la clé émise/);
});
