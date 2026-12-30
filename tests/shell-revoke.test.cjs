'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

process.env.SASSOMAR_LICENCE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sassomar-revoke-boot-'));
const lic = require('../shell/src/shared/license');
const { LicenseManager } = require('../shell/src/main/license-manager');
const { Relay } = require('../shell/src/main/relay');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PEM = publicKey.export({ type: 'spki', format: 'pem' });
const CODE = 'MACH-0001-AAAA-BBBB';
const LID = 'SO-REVO-TEST-0001';
const FACTORS = { code: CODE, guid: 'GUID-TEST-1', bios: 'BIOS-TEST-1', board: 'B1', cpu: 'C1', disk: 'D1', host: 'PC', user: 'u' };

const TMPROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'sassomar-revoke-test-'));
function freshDir(name) {
  const dir = path.join(TMPROOT, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function makeLM(dir) {
  process.env.SASSOMAR_LICENCE_DIR = dir;
  const lm = new LicenseManager({ dataDir: 'SassOmarTest', name: 'Test' });
  lm.factors = { ...FACTORS };
  lm.publicKey = { pem: PEM, kid: 'TEST' };
  return lm;
}

function licenceKey(machine, lid = LID, nonce = 'n1') {
  return lic.signKey({
    v: 1, kid: 'TEST', lid,
    customer: { name: 'Client Test', phone: '', city: '' },
    plan: 'Standard', slots: 1, bindings: [{ machine, label: 'PC test', at: Date.now() }],
    issued: Date.now() - 1000, expires: null, features: [], limits: {}, nonce
  }, privateKey);
}

function revokeOrder(lid, machine) {
  return { type: 'revoke', v: 1, kid: 'TEST', lid, machine, issuedAt: Date.now() };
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
    server.listen(0, '127.0.0.1', () => resolve({ server, url: 'http://127.0.0.1:' + server.address().port, seen }));
  });
}

test.after(() => {
  delete process.env.SASSOMAR_RELAY_URL;
  delete process.env.SASSOMAR_LICENCE_DIR;
  for (const s of servers) { try { s.close(); } catch { /* deja ferme */ } }
  fs.rmSync(TMPROOT, { recursive: true, force: true });
});

test('revocation : ordre recu en 403 applique, licence retiree, ack renvoye sans reapplication', async () => {
  const dir = freshDir('t1');
  const lm = makeLM(dir);
  assert.equal((await lm.activate(licenceKey(CODE))).ok, true);

  const order = revokeOrder(LID, CODE);
  const okey = lic.signOrder(order, privateKey);
  const id = lic.orderId(order);
  const srv = await startServer((c) => {
    if (c.url === '/presence') {
      return { status: 403, body: { ok: false, error: 'poste non reconnu', revokes: [{ id, lid: LID, key: okey, acked: false }] } };
    }
    return { body: { ok: true } };
  });
  process.env.SASSOMAR_RELAY_URL = srv.url;
  const results = [];
  const relay = new Relay({
    code: CODE, secret: 'a'.repeat(64), app: 'Test', version: '1', platform: 'win32', isPackaged: false,
    onRevokes: async (items) => {
      for (const it of items) {
        const res = await lm.processRevoke(it);
        results.push(res);
        if (res.ok && res.needsAck) {
          await relay.sendAck({ code: relay.code, kind: 'revoke', id: res.id, ok: true, message: 'revoquee' });
        }
      }
    }
  });
  relay.mode = 'fast';
  await relay.beat();

  // applique malgre le 403 : licence retiree, lid scelle, ack envoye
  assert.equal(fs.existsSync(lm.licFile), false);
  const entries = lm.loadRevoked(lm.factors);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, id);
  const acks = () => srv.seen.filter((c) => c.url === '/ack');
  assert.equal(acks().length, 1);
  assert.equal(acks()[0].body.kind, 'revoke');
  assert.equal(acks()[0].body.id, id);
  assert.equal(acks()[0].headers['x-post-secret'], 'a'.repeat(64));
  const st = await lm.status();
  assert.equal(st.valid, false);
  assert.equal(st.revoked, true);
  assert.match(st.loadError, /révoquée/);

  // deuxieme battement : le relais renvoie acked:false -> ack renvoye, PAS de reapplication
  await relay.beat();
  relay.stop();
  assert.equal(results.length, 2);
  assert.equal(results[0].applied, true);
  assert.equal(results[0].activeRevoked, true);
  assert.equal(results[1].applied, false);
  assert.equal(results[1].activeRevoked, false);
  assert.equal(results[1].needsAck, true);
  assert.equal(acks().length, 2);
  assert.equal(lm.loadRevoked(lm.factors).length, 1);
  assert.equal(JSON.parse(fs.readFileSync(lm.twinFile, 'utf8')).revoked.length, 1);
});

test('miroir : la liste revoked survit a activation, desactivation et migration de l ancien format', async () => {
  const dir = freshDir('t2');
  const lm = makeLM(dir);
  assert.equal((await lm.activate(licenceKey(CODE, LID, 'n1'))).ok, true);
  let twin = lm.readTwinFile();
  assert.ok(twin.tag);
  assert.equal(twin.revoked.length, 0);

  // revelation d'un autre lid (binding '*') : la licence active reste en place
  const other1 = revokeOrder('SO-AUTR-LIDX-0001', '*');
  const r1 = await lm.processRevoke({ key: lic.signOrder(other1, privateKey), acked: false });
  assert.equal(r1.ok, true);
  assert.equal(r1.applied, true);
  assert.equal(r1.activeRevoked, false);
  const tag1 = lic.twinRevokeTag(lm.factors, other1.lid);

  // activation d'une cle : la liste revoked est conservee
  assert.equal((await lm.activate(licenceKey(CODE, 'SO-REVO-TEST-0002', 'n2'))).ok, true);
  twin = lm.readTwinFile();
  assert.ok(twin.tag);
  assert.deepEqual(twin.revoked, [tag1]);

  // desactivation : tag de licence retire, liste revoked conservee
  lm.deactivate();
  twin = lm.readTwinFile();
  assert.equal(twin.tag, null);
  assert.deepEqual(twin.revoked, [tag1]);
  assert.equal(fs.existsSync(lm.twinFile), true);

  // migration de l'ancien format (tag brut) : reecrit en JSON, tag conserve
  const oldTag = 'ab'.repeat(32);
  fs.writeFileSync(lm.twinFile, oldTag);
  twin = lm.readTwinFile();
  assert.equal(twin.tag, oldTag);
  assert.deepEqual(twin.revoked, []);
  assert.equal(JSON.parse(fs.readFileSync(lm.twinFile, 'utf8')).tag, oldTag);

  // apres migration : revocation puis activation conservent la nouvelle liste
  const other2 = revokeOrder('SO-AUTR-LIDX-0002', '*');
  const r2 = await lm.processRevoke({ key: lic.signOrder(other2, privateKey), acked: true });
  assert.equal(r2.applied, true);
  assert.equal(r2.needsAck, false);
  const tag2 = lic.twinRevokeTag(lm.factors, other2.lid);
  assert.equal((await lm.activate(licenceKey(CODE, 'SO-REVO-TEST-0003', 'n3'))).ok, true);
  twin = lm.readTwinFile();
  assert.ok(twin.tag);
  assert.deepEqual(twin.revoked, [tag2]);
});

test('revocation : effacer le dossier de donnees ne fait pas disparaitre la liste miroir', async () => {
  const dir = freshDir('t3');
  const lm = makeLM(dir);
  const key = licenceKey(CODE, 'SO-REVO-TEST-0009', 'n1');
  assert.equal((await lm.activate(key)).ok, true);
  const order = revokeOrder('SO-REVO-TEST-0009', CODE);
  const res = await lm.processRevoke({ key: lic.signOrder(order, privateKey), acked: true });
  assert.equal(res.ok, true);
  assert.equal(res.activeRevoked, true);
  assert.equal(fs.existsSync(lm.licFile), false);

  // effacement complet du dossier de donnees (le miroir, hors dossier, reste)
  for (const f of ['state.json', 'revoked.dat', 'licence.dat']) fs.rmSync(path.join(dir, f), { force: true });

  // nouveau poste : nouvel installId, aucun revoked.dat
  const lm2 = makeLM(dir);
  assert.notEqual(lm2.state.installId, lm.state.installId);
  const act = await lm2.activate(key);
  assert.equal(act.ok, false);
  assert.equal(act.revoked, true);
  assert.match(act.message, /révoquée/);
  assert.equal(fs.existsSync(lm2.licFile), false);

  // une nouvelle licence (nouveau lid) reste acceptee hors ligne
  const fresh = licenceKey(CODE, 'SO-NOUV-LICE-0001', 'n9');
  assert.equal((await lm2.activate(fresh)).ok, true);
});

test('ordre : signature, type, lid et code machine verifies avant toute action', async () => {
  const dir = freshDir('t4');
  const lm = makeLM(dir);
  assert.equal((await lm.activate(licenceKey(CODE))).ok, true);

  assert.equal((await lm.processRevoke({ key: 'SASSO1.abc.def', acked: false })).ok, false);
  assert.equal((await lm.processRevoke({ key: lic.signKey({ v: 1, lid: LID }, privateKey), acked: false })).ok, false);
  // mauvaise signature (autre cle)
  const { privateKey: stranger } = crypto.generateKeyPairSync('ed25519');
  const order = revokeOrder(LID, CODE);
  assert.equal((await lm.processRevoke({ key: lic.signOrder(order, stranger), acked: false })).ok, false);
  // autre machine
  assert.equal((await lm.processRevoke({ key: lic.signOrder(revokeOrder(LID, 'ZZZZ-ZZZZ-ZZZZ-ZZZZ'), privateKey), acked: false })).ok, false);
  // rien n'a ete applique
  assert.equal(fs.existsSync(lm.licFile), true);
  assert.equal(lm.loadRevoked(lm.factors).length, 0);
  assert.equal((await lm.status()).valid, true);
});
