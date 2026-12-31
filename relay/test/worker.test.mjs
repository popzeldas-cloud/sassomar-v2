import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import worker, { Relay } from '../src/worker.js';

const TOKEN = 'admin-token-0123456789abcdef0123456789';
const S1 = 'a'.repeat(64);
const S2 = 'b'.repeat(64);
const CODE = 'AAAA-BBBB-CCCC-DDDD';
const KEY = 'SASSO1.eyJ2IjoxfQ.c2ln';
const DELIVERY = '0123456789abcdef0123456789abcdef';

// Ordre de revocation signe factice (le relais ne verifie pas la signature : il transporte l'opaque).
const b64u = (s) => Buffer.from(s, 'utf8').toString('base64url');
const order = (p) => 'SASSOR1.' + b64u(JSON.stringify({
  type: 'revoke', v: 1, kid: 'SOM-B249', issuedAt: 1760000000000, ...p
})) + '.c2ln';

// Horloge virtuelle : le Worker lit Date.now(), on decale le temps sans attendre.
const realNow = Date.now;
let offset = 0;
Date.now = () => realNow() + offset;
const advance = (ms) => { offset += ms; };
after(() => { Date.now = realNow; });

const sha = (s) => createHash('sha256').update(s).digest('hex');

function setup(shared) {
  const store = shared || new Map();
  let ready = Promise.resolve();
  const ctx = {
    storage: {
      get: async (k) => store.get(k),
      list: async ({ prefix } = {}) => new Map([...store].filter(([k]) => !prefix || k.startsWith(prefix))),
      put: async (k, v) => { store.set(k, v); },
      delete: async (k) => { store.delete(k); }
    },
    blockConcurrencyWhile: (fn) => { ready = Promise.resolve(fn()); }
  };
  const env = {
    ADMIN_TOKEN: TOKEN,
    RELAY: { idFromName: (name) => name, get: () => ({ fetch: (r) => ready.then(() => relay.fetch(r)) }) }
  };
  const relay = new Relay(ctx, env);
  const call = async (method, path, { body, headers } = {}) => {
    await ready;
    const res = await worker.fetch(new Request('https://relais.test' + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
    }), env);
    let data = null;
    try { data = await res.json(); } catch { /* corps non JSON */ }
    return { status: res.status, body: data };
  };
  const beat = (code, secret, interval = 5, ip = '10.0.0.1') => call('POST', '/presence', {
    body: { code, app: 'Facturo', version: '1.0.0', platform: 'win32', interval },
    headers: { 'x-post-secret': secret, 'cf-connecting-ip': ip }
  });
  const admin = (method, path, body, auth = 'Bearer ' + TOKEN) => call(method, path, {
    body, headers: auth === null ? {} : { authorization: auth }
  });
  return { call, beat, admin, store };
}

test('presence : secret absent ou invalide refuse', async () => {
  const { call } = setup();
  const body = { code: CODE, interval: 5 };
  assert.equal((await call('POST', '/presence', { body })).status, 403);
  assert.equal((await call('POST', '/presence', { body, headers: { 'x-post-secret': 'xyz' } })).status, 403);
});

test('presence : premiere presence enregistre le secret durablement, un autre secret est refuse', async () => {
  const { beat, store } = setup();
  const first = await beat(CODE, S1);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, { ok: true, pending: false, revokes: [] });
  assert.equal(store.get('secret:' + CODE), sha(S1));
  assert.equal(store.has('secret:' + CODE.toLowerCase()), false);
  assert.equal((await beat(CODE, S2)).status, 403);
  advance(2000);
  assert.equal((await beat(CODE, S1)).status, 200);
});

test('presence : anti-rebond de 1,8 s par code', async () => {
  const { beat } = setup();
  assert.equal((await beat(CODE, S1)).status, 200);
  advance(500);
  const again = await beat(CODE, S1);
  assert.equal(again.status, 429);
  assert.equal(again.body.error, 'trop frequent');
  advance(1500);
  assert.equal((await beat(CODE, S1)).status, 200);
});

test('presence : code, cadence ou corps invalides refuses', async () => {
  const { call, beat } = setup();
  assert.equal((await beat('abc', S1)).status, 400);
  assert.equal((await beat(CODE, S1, 10)).status, 400);
  assert.equal((await call('POST', '/presence', { body: { code: CODE, interval: 5, x: 'z'.repeat(5000) }, headers: { 'x-post-secret': S1 } })).status, 400);
  assert.equal((await call('POST', '/presence', { body: '[]', headers: { 'x-post-secret': S1 } })).status, 400);
  assert.equal((await call('GET', '/presence')).status, 404);
  assert.equal((await call('GET', '/inconnu')).status, 404);
});

test('presence : 300 requetes par minute et par IP', async () => {
  const { call } = setup();
  const b = (i) => call('POST', '/presence', {
    body: { code: 'CODE-' + String(i).padStart(4, '0'), interval: 5 },
    headers: { 'x-post-secret': S1, 'cf-connecting-ip': '10.1.1.1' }
  });
  for (let i = 0; i < 300; i += 1) {
    assert.equal((await b(i)).status, 200);
  }
  assert.equal((await b(300)).status, 429);
  const other = await call('POST', '/presence', {
    body: { code: CODE, interval: 5 },
    headers: { 'x-post-secret': S1, 'cf-connecting-ip': '10.1.1.2' }
  });
  assert.equal(other.status, 200);
});

test('admin : jeton absent ou errone refuse, bon jeton accepte', async () => {
  const { admin } = setup();
  assert.equal((await admin('GET', '/admin/state', undefined, null)).status, 401);
  assert.equal((await admin('GET', '/admin/state', undefined, 'Bearer mauvais-jeton')).status, 401);
  const ok = await admin('GET', '/admin/state');
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { ok: true, posts: [], revokes: [] });
});

test('admin : 60 requetes par minute', async () => {
  const { admin } = setup();
  for (let i = 0; i < 60; i += 1) {
    assert.equal((await admin('GET', '/admin/state')).status, 200);
  }
  assert.equal((await admin('GET', '/admin/state')).status, 429);
  advance(60000);
  assert.equal((await admin('GET', '/admin/state')).status, 200);
});

test('send : refuse en mode 60 s, sur presence trop ancienne ou code inconnu', async () => {
  const { admin, beat } = setup();
  const send = (code) => admin('POST', '/admin/send', { code, key: KEY, deliveryId: DELIVERY });
  assert.equal((await send(CODE)).status, 409);

  await beat(CODE, S1, 60);
  assert.equal((await send(CODE)).status, 409);
  advance(2000);
  await beat(CODE, S1, 5);
  advance(15000);
  assert.equal((await send(CODE)).status, 409);
  advance(2000);
  assert.equal((await beat(CODE, S1, 5)).status, 200);
  assert.equal((await send(CODE.toLowerCase())).status, 200);
});

test('send : champs invalides refuses', async () => {
  const { admin, beat } = setup();
  await beat(CODE, S1);
  const base = { code: CODE, key: KEY, deliveryId: DELIVERY };
  assert.equal((await admin('POST', '/admin/send', { ...base, key: 'PAS_SASSO' })).status, 400);
  assert.equal((await admin('POST', '/admin/send', { ...base, deliveryId: 'court' })).status, 400);
  assert.equal((await admin('POST', '/admin/send', { ...base, code: '!!' })).status, 400);
});

test('enveloppe : pending dans /presence, /inbox la livre une seule fois', async () => {
  const { call, admin, beat } = setup();
  await beat(CODE, S1);
  assert.equal((await admin('POST', '/admin/send', { code: CODE, key: KEY, deliveryId: DELIVERY })).status, 200);
  advance(2000);
  const p = await beat(CODE, S1);
  assert.deepEqual(p.body, { ok: true, pending: true, revokes: [] });

  assert.equal((await call('GET', '/inbox?code=' + CODE, { headers: { 'x-post-secret': S2 } })).status, 403);
  assert.equal((await call('GET', '/inbox?code=' + CODE)).status, 403);
  const box = await call('GET', '/inbox?code=' + CODE.toLowerCase(), { headers: { 'x-post-secret': S1 } });
  assert.equal(box.status, 200);
  assert.deepEqual(box.body, { ok: true, envelope: { deliveryId: DELIVERY, key: KEY } });
  const second = await call('GET', '/inbox?code=' + CODE, { headers: { 'x-post-secret': S1 } });
  assert.deepEqual(second.body, { ok: true, envelope: null });

  advance(2000);
  const p2 = await beat(CODE, S1);
  assert.deepEqual(p2.body, { ok: true, pending: false, revokes: [] });
});

test('enveloppe : expire apres 60 s et le relais ne la garde plus', async () => {
  const { call, admin, beat } = setup();
  await beat(CODE, S1);
  assert.equal((await admin('POST', '/admin/send', { code: CODE, key: KEY, deliveryId: DELIVERY })).status, 200);
  advance(61000);
  const box = await call('GET', '/inbox?code=' + CODE, { headers: { 'x-post-secret': S1 } });
  assert.deepEqual(box.body, { ok: true, envelope: null });
  const st = await admin('GET', '/admin/state');
  const post = st.body.posts.find((x) => x.code === CODE);
  assert.equal(post.pending, false);
});

test('ack : exige le secret, revient dans /admin/state et expire apres 60 s', async () => {
  const { call, admin, beat } = setup();
  await beat(CODE, S1);
  const ack = { code: CODE, deliveryId: DELIVERY, lid: 'SAS-2026-0001', ok: true, message: 'Licence activee' };
  assert.equal((await call('POST', '/ack', { body: ack, headers: { 'x-post-secret': S2 } })).status, 403);
  assert.equal((await call('POST', '/ack', { body: ack, headers: { 'x-post-secret': S1 } })).status, 200);

  let st = await admin('GET', '/admin/state');
  let post = st.body.posts.find((x) => x.code === CODE);
  assert.equal(post.ack.ok, true);
  assert.equal(post.ack.lid, 'SAS-2026-0001');
  assert.equal(post.ack.deliveryId, DELIVERY);
  assert.equal(post.ack.message, 'Licence activee');

  advance(61000);
  st = await admin('GET', '/admin/state');
  post = st.body.posts.find((x) => x.code === CODE);
  assert.equal(post.ack, null);
});

test('state : poste hors ligne = enregistre sans age ni cadence', async () => {
  const { admin, beat } = setup();
  await beat(CODE, S1);
  advance(10 * 60 * 1000 + 1000);
  const st = await admin('GET', '/admin/state');
  const post = st.body.posts.find((x) => x.code === CODE);
  assert.equal(post.registered, true);
  assert.equal(post.ageMs, null);
  assert.equal(post.interval, 0);
  assert.equal(post.app, '');
});

test('reset : efface le secret, la presence et l ack ; un nouveau secret est accepte', async () => {
  const { call, admin, beat } = setup();
  await beat(CODE, S1);
  await admin('POST', '/admin/send', { code: CODE, key: KEY, deliveryId: DELIVERY });
  await call('POST', '/ack', { body: { code: CODE, deliveryId: DELIVERY, lid: 'L1', ok: false, message: 'echec' }, headers: { 'x-post-secret': S1 } });
  assert.equal((await admin('POST', '/admin/reset', { code: CODE })).status, 200);
  assert.equal((await beat(CODE, S1)).status, 200); // le poste se reenregistre a sa prochaine presence
  advance(2000);
  assert.equal((await beat(CODE, S1)).status, 200);
  assert.equal((await admin('POST', '/admin/reset', { code: CODE })).status, 200);
  advance(2000);
  assert.equal((await beat(CODE, S2)).status, 200);
  advance(2000);
  assert.equal((await beat(CODE, S1)).status, 403);
  const st = await admin('GET', '/admin/state');
  const post = st.body.posts.find((x) => x.code === CODE);
  assert.equal(post.ack, null);
  assert.equal(post.pending, false);
});

test('durabilite : le secret survit au redemarrage du Durable Object', async () => {
  const shared = new Map();
  const first = setup(shared);
  assert.equal((await first.beat(CODE, S1)).status, 200);
  assert.equal(shared.get('secret:' + CODE), sha(S1));

  const second = setup(shared);
  assert.equal((await second.beat(CODE, S2)).status, 403);
  advance(2000);
  assert.equal((await second.beat(CODE, S1)).status, 200);
});

test('revocation : 403 porte les ordres signes (meme acquittes), 200 seulement les non acquittes, reset les conserve', async () => {
  const { call, admin, beat } = setup();
  const LID = 'SO-AAAA-BBBB-CCCC';
  const key = order({ lid: LID, machine: CODE });
  const id = LID + '@' + CODE;
  const ip = '10.2.0.1';

  // depot : jeton exige, prefixe d'ordre exige, machine de l'ordre = code declare
  assert.equal((await admin('POST', '/admin/revoke', { code: CODE, key }, null)).status, 401);
  assert.equal((await admin('POST', '/admin/revoke', { code: CODE, key: KEY })).status, 400);
  assert.equal((await admin('POST', '/admin/revoke', { code: CODE, key: order({ lid: LID, machine: 'ZZZZ-ZZZZ-ZZZZ-ZZZZ' }) })).status, 400);
  const put = await admin('POST', '/admin/revoke', { code: CODE.toLowerCase(), key });
  assert.equal(put.status, 200);
  assert.equal(put.body.id, id);
  assert.equal((await admin('POST', '/admin/revoke', { code: CODE, key })).body.id, id); // idempotent

  // code jamais vu + secret invalide : 403 qui porte quand meme l'ordre signe
  const refused = await call('POST', '/presence', {
    body: { code: CODE, app: 'Facturo', version: '1.0.0', platform: 'win32', interval: 60 },
    headers: { 'x-post-secret': 'xyz', 'cf-connecting-ip': ip }
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, 'poste non reconnu');
  assert.deepEqual(refused.body.revokes, [{ id, lid: LID, key, acked: false }]);

  // poste legitime : 200 avec l'ordre non acquitte
  const first = await beat(CODE, S1, 60, ip);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.revokes, [{ id, lid: LID, key, acked: false }]);

  // ack : refuse avec un autre secret, accepte avec le bon
  const ack = { code: CODE, kind: 'revoke', id, ok: true, message: 'revoquee' };
  assert.equal((await call('POST', '/ack', { body: ack, headers: { 'x-post-secret': S2 } })).status, 403);
  assert.equal((await call('POST', '/ack', { body: ack, headers: { 'x-post-secret': S1 } })).status, 200);
  let st = await admin('GET', '/admin/state');
  let row = st.body.revokes.find((r) => r.id === id);
  assert.equal(row.machine, CODE);
  assert.equal(row.lid, LID);
  assert.equal(typeof row.ackedAt, 'number');

  // 200 : plus rien en attente pour ce code
  advance(2000);
  const quiet = await beat(CODE, S1, 60, ip);
  assert.deepEqual(quiet.body.revokes, []);

  // 403 (secret different) : l'ordre deja acquitte est bien renvoye
  const mis = await beat(CODE, S2, 60, ip);
  assert.equal(mis.status, 403);
  assert.deepEqual(mis.body.revokes, [{ id, lid: LID, key, acked: true }]);

  // reset : ordre conserve, remis en attente ; le poste se reenregistre et re-ack
  advance(2000);
  assert.equal((await admin('POST', '/admin/reset', { code: CODE })).status, 200);
  const again = await beat(CODE, S2, 60, ip);
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.revokes, [{ id, lid: LID, key, acked: false }]);
  assert.equal((await call('POST', '/ack', { body: ack, headers: { 'x-post-secret': S2 } })).status, 200);
  st = await admin('GET', '/admin/state');
  assert.equal(typeof st.body.revokes.find((r) => r.id === id).ackedAt, 'number');
});

test('revocation : les ordres survivent au redemarrage du Durable Object', async () => {
  const shared = new Map();
  const first = setup(shared);
  const LID = 'SO-DURA-BILT-0001';
  const key = order({ lid: LID, machine: CODE });
  assert.equal((await first.admin('POST', '/admin/revoke', { code: CODE, key })).status, 200);

  const second = setup(shared);
  const p = await second.beat(CODE, S1, 60);
  assert.equal(p.status, 200);
  assert.deepEqual(p.body.revokes, [{ id: LID + '@' + CODE, lid: LID, key, acked: false }]);
});

test('revocation * : ack par code seulement, la diffusion continue pour les autres postes', async () => {
  const { call, admin, beat } = setup();
  const CODE2 = 'EEEE-FFFF-GGGG-HHHH';
  const LID = 'SO-WILD-CARD-0001';
  const key = order({ lid: LID, machine: '*' });
  const id = LID + '@*';
  const ip = '10.3.0.1';

  assert.equal((await admin('POST', '/admin/revoke', { code: CODE, key })).status, 400); // '*' uniquement sous code '*'
  assert.equal((await admin('POST', '/admin/revoke', { code: '*', key })).status, 200);

  // un poste inconnu au secret invalide recoit aussi l'ordre '*'
  const anon = await call('POST', '/presence', {
    body: { code: 'IIII-JJJJ-KKKK-LLLL', interval: 60 },
    headers: { 'x-post-secret': 'xyz', 'cf-connecting-ip': ip }
  });
  assert.equal(anon.status, 403);
  assert.deepEqual(anon.body.revokes, [{ id, lid: LID, key, acked: false }]);

  // poste A : ordre acked:false, il applique et acke
  const a = await beat(CODE, S1, 60, ip);
  assert.deepEqual(a.body.revokes, [{ id, lid: LID, key, acked: false }]);
  const ackA = { code: CODE, kind: 'revoke', id, ok: true, message: 'revoquee' };
  assert.equal((await call('POST', '/ack', { body: ackA, headers: { 'x-post-secret': S1 } })).status, 200);
  let st = await admin('GET', '/admin/state');
  let row = st.body.revokes.find((r) => r.id === id);
  assert.equal(row.machine, '*');
  assert.equal(row.ackedAt, null);
  assert.deepEqual(Object.keys(row.ackedBy), [CODE]);

  // poste B : toujours servi avec acked:false malgre l'ack de A
  const b = await beat(CODE2, S2, 60, ip);
  assert.equal(b.status, 200);
  assert.deepEqual(b.body.revokes, [{ id, lid: LID, key, acked: false }]);
  assert.equal((await call('POST', '/ack', { body: { ...ackA, code: CODE2 }, headers: { 'x-post-secret': S2 } })).status, 200);
  st = await admin('GET', '/admin/state');
  row = st.body.revokes.find((r) => r.id === id);
  assert.deepEqual(Object.keys(row.ackedBy).sort(), [CODE, CODE2].sort());

  // A revoit l'ordre (tombstone) avec acked:true : jamais retire
  advance(2000);
  const a2 = await beat(CODE, S1, 60, ip);
  assert.deepEqual(a2.body.revokes, [{ id, lid: LID, key, acked: true }]);

  // reset du poste B : seul son ack est oublie, la diffusion continue
  assert.equal((await admin('POST', '/admin/reset', { code: CODE2 })).status, 200);
  st = await admin('GET', '/admin/state');
  row = st.body.revokes.find((r) => r.id === id);
  assert.deepEqual(Object.keys(row.ackedBy), [CODE]);
  advance(2000);
  const b2 = await beat(CODE2, S2, 60, ip);
  assert.equal(b2.status, 200);
  assert.deepEqual(b2.body.revokes, [{ id, lid: LID, key, acked: false }]);
});

/* ---------- espaces personnels (/t/<tenant>/...) ---------- */

const TA = 'a1'.repeat(16);
const TB = 'b2'.repeat(16);
const TOKEN_A = 'jeton-personnel-a-0123456789abcdef';
const TOKEN_B = 'jeton-personnel-b-0123456789abcdef';

function makeDo(store, env) {
  let ready = Promise.resolve();
  const ctx = {
    storage: {
      get: async (k) => store.get(k),
      list: async ({ prefix } = {}) => new Map([...store].filter(([k]) => !prefix || k.startsWith(prefix))),
      put: async (k, v) => { store.set(k, v); },
      delete: async (k) => { store.delete(k); }
    },
    blockConcurrencyWhile: (fn) => { ready = Promise.resolve(fn()); }
  };
  const relay = new Relay(ctx, env);
  return { relay, ready, store };
}

function setupMulti() {
  const dos = new Map();
  const env = {
    ADMIN_TOKEN: TOKEN,
    RELAY: {
      idFromName: (name) => name,
      get: (name) => ({
        fetch: (r) => {
          if (!dos.has(name)) dos.set(name, makeDo(new Map(), env));
          const entry = dos.get(name);
          return entry.ready.then(() => entry.relay.fetch(r));
        }
      })
    }
  };
  const call = async (method, path, { body, headers } = {}) => {
    const res = await worker.fetch(new Request('https://relais.test' + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
    }), env);
    let data = null;
    try { data = await res.json(); } catch { /* corps non JSON */ }
    return { status: res.status, body: data };
  };
  const enroll = (tenant, token) => call('POST', '/t/' + tenant + '/admin/enroll', { body: { token } });
  const adminOf = (tenant, token, method, path, body) => call(method, '/t/' + tenant + path, {
    body, headers: { authorization: 'Bearer ' + token }
  });
  const beatOf = (tenant, code, secret, interval = 5, ip = '10.8.0.1') => call('POST', '/t/' + tenant + '/presence', {
    body: { code, app: 'Facturo', version: '1.0.0', platform: 'win32', interval },
    headers: { 'x-post-secret': secret, 'cf-connecting-ip': ip }
  });
  return { call, enroll, adminOf, beatOf, dos };
}

test('espaces : inscription du jeton admin, refus avant inscription ou avec un autre jeton', async () => {
  const { call, enroll, adminOf } = setupMulti();
  const before = await adminOf(TA, TOKEN_A, 'GET', '/admin/state');
  assert.equal(before.status, 401);
  assert.equal(before.body.error, 'non inscrit');

  assert.deepEqual(await enroll(TA, TOKEN_A), { status: 200, body: { ok: true } });
  assert.deepEqual(await enroll(TA, TOKEN_A), { status: 200, body: { ok: true } });
  assert.equal((await enroll(TA, TOKEN_B)).status, 409);
  assert.equal((await enroll(TA, 'court')).status, 400);

  assert.equal((await adminOf(TA, TOKEN_A, 'GET', '/admin/state')).status, 200);
  assert.equal((await adminOf(TA, TOKEN_B, 'GET', '/admin/state')).status, 401);
  assert.equal((await adminOf(TA, TOKEN, 'GET', '/admin/state')).status, 401);

  // le jeton d'un espace n'ouvre pas le relais global, et ADMIN_TOKEN n'ouvre pas un espace
  assert.equal((await call('GET', '/admin/state', { headers: { authorization: 'Bearer ' + TOKEN } })).status, 200);
  assert.equal((await call('GET', '/admin/state', { headers: { authorization: 'Bearer ' + TOKEN_A } })).status, 401);
  assert.equal((await call('POST', '/admin/enroll', { body: { token: TOKEN_A } })).status, 404);
  assert.equal((await call('GET', '/t/XYZ/admin/state')).status, 404);
});

test('espaces : postes, enveloppes et revocations isoles par locataire', async () => {
  const { call, enroll, adminOf, beatOf } = setupMulti();
  await enroll(TA, TOKEN_A);
  await enroll(TB, TOKEN_B);
  const ip = '10.8.1.1';

  const pa = await beatOf(TA, CODE, S1, 5, ip);
  assert.deepEqual(pa.body, { ok: true, pending: false, revokes: [] });
  // le meme code dans B a son propre secret, independant de celui enregistre dans A
  assert.equal((await beatOf(TA, CODE, S2, 5, '10.8.1.4')).status, 403);
  assert.equal((await beatOf(TB, CODE, S2, 5, '10.8.1.2')).status, 200);
  assert.equal((await beatOf(TB, CODE, S1, 5, '10.8.1.2')).status, 403);
  const GCODE = 'GGGG-1111-2222-3333';
  assert.equal((await call('POST', '/presence', {
    body: { code: GCODE, interval: 5 },
    headers: { 'x-post-secret': S2, 'cf-connecting-ip': '10.8.1.3' }
  })).status, 200);

  let sa = await adminOf(TA, TOKEN_A, 'GET', '/admin/state');
  let sb = await adminOf(TB, TOKEN_B, 'GET', '/admin/state');
  const sg = await call('GET', '/admin/state', { headers: { authorization: 'Bearer ' + TOKEN } });
  assert.deepEqual(sa.body.posts.map((p) => p.code), [CODE]);
  assert.deepEqual(sb.body.posts.map((p) => p.code), [CODE]);
  assert.deepEqual(sg.body.posts.map((p) => p.code), [GCODE]);

  // envoi : chaque Console ne voit que son enveloppe
  assert.equal((await adminOf(TA, TOKEN_A, 'POST', '/admin/send', { code: CODE, key: KEY, deliveryId: DELIVERY })).status, 200);
  advance(2000);
  const pendA = await beatOf(TA, CODE, S1);
  assert.equal(pendA.body.pending, true);
  const pendB = await beatOf(TB, CODE, S2, 5, '10.8.1.2');
  assert.equal(pendB.body.pending, false);
  const boxA = await call('GET', '/t/' + TA + '/inbox?code=' + CODE, { headers: { 'x-post-secret': S1 } });
  assert.deepEqual(boxA.body.envelope, { deliveryId: DELIVERY, key: KEY });
  const boxB = await call('GET', '/t/' + TB + '/inbox?code=' + CODE, { headers: { 'x-post-secret': S2 } });
  assert.deepEqual(boxB.body, { ok: true, envelope: null });

  // revocation : l'ordre depose dans A n'apparait que chez A
  const LID = 'SO-TENANT-A-0001';
  const key = order({ lid: LID, machine: CODE });
  assert.equal((await adminOf(TA, TOKEN_A, 'POST', '/admin/revoke', { code: CODE, key })).status, 200);
  assert.equal((await adminOf(TB, TOKEN_A, 'POST', '/admin/revoke', { code: CODE, key })).status, 401);
  advance(2000);
  const revA = await beatOf(TA, CODE, S1);
  assert.deepEqual(revA.body.revokes, [{ id: LID + '@' + CODE, lid: LID, key, acked: false }]);
  const revB = await beatOf(TB, CODE, S2, 5, '10.8.1.2');
  assert.deepEqual(revB.body.revokes, []);
  sa = await adminOf(TA, TOKEN_A, 'GET', '/admin/state');
  sb = await adminOf(TB, TOKEN_B, 'GET', '/admin/state');
  assert.deepEqual(sa.body.revokes.map((r) => r.id), [LID + '@' + CODE]);
  assert.deepEqual(sb.body.revokes, []);
});

test('espaces : l inscription survit au redemarrage du Durable Object', async () => {
  const { enroll, dos } = setupMulti();
  assert.equal((await enroll(TA, TOKEN_A)).status, 200);
  const store = dos.get('tenant:' + TA).store;
  assert.ok(store.has('admin:hash'));

  const again = makeDo(store, { ADMIN_TOKEN: TOKEN });
  await again.ready;
  const state = (token) => again.relay.fetch(new Request('https://relais.test/t/' + TA + '/admin/state', {
    headers: { authorization: 'Bearer ' + token }
  }));
  assert.equal((await state(TOKEN_A)).status, 200);
  assert.equal((await state(TOKEN_B)).status, 401);
  const clash = await again.relay.fetch(new Request('https://relais.test/t/' + TA + '/admin/enroll', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: TOKEN_B })
  }));
  assert.equal(clash.status, 409);
});
