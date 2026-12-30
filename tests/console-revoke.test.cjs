'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sassomar-console-revoke-'));
process.env.SASSOMAR_VENDOR_DIR = TMP;
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PEM = publicKey.export({ type: 'spki', format: 'pem' });
fs.writeFileSync(path.join(TMP, 'vendor-keys.json'), JSON.stringify({
  kid: 'TEST-KID',
  privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  publicKeyPem: PEM
}));

const lic = require('../src/shared/license');
const vendor = require('../src/shared/vendor');

const CODE = 'ABCD-EFGH-IJKL-MNOP';
const CODE2 = 'QRST-UVWX-YZ23-4567';

test.after(() => {
  delete process.env.SASSOMAR_VENDOR_DIR;
  fs.rmSync(TMP, { recursive: true, force: true });
});

test('revoke : un ordre SASSOR1 signe par machine liee, conserve et idempotent', () => {
  const row = vendor.create({ name: 'Client Test', plan: 'Pro', slots: 2 });
  vendor.bind(row.lid, CODE, 'PC 1');
  vendor.bind(row.lid, CODE2, 'PC 2');

  const res = vendor.revoke(row.lid);
  assert.equal(res.orders.length, 2);
  const machines = res.orders.map((o) => o.machine).sort();
  assert.deepEqual(machines, [CODE, CODE2]);
  for (const o of res.orders) {
    const check = lic.verifyOrder(o.key, PEM);
    assert.equal(check.ok, true, check.message);
    assert.equal(check.payload.type, 'revoke');
    assert.equal(check.payload.v, 1);
    assert.equal(check.payload.kid, 'TEST-KID');
    assert.equal(check.payload.lid, row.lid);
    assert.equal(check.payload.machine, o.machine);
    assert.equal(check.payload.issuedAt, o.issuedAt);
    assert.equal(o.id, row.lid + '@' + o.machine);
  }

  // persiste dans le registre ; resume expose les ordres sans la cle
  const stored = vendor.loadDb().licences.find((l) => l.lid === row.lid);
  assert.equal(stored.revoked, true);
  assert.equal(stored.revokes.length, 2);
  const sum = vendor.summary(stored);
  assert.equal(sum.revoked, true);
  assert.deepEqual(sum.revokes.map((r) => r.machine).sort(), [CODE, CODE2]);
  assert.equal(sum.revokes.some((r) => 'key' in r), false);

  // rappel : memes ordres, pas de nouvelle signature
  const again = vendor.revoke(row.lid);
  assert.deepEqual(again.orders.map((o) => o.key), res.orders.map((o) => o.key));

  // plus de rattachement ni de re-emission
  assert.throws(() => vendor.bind(row.lid, 'ZZZZ-ZZZZ-ZZZZ-ZZZZ', 'PC 3'), /revoquee/);
  assert.throws(() => vendor.issue(stored), /revoquee/);
});

test('revoke : binding * compris, licence sans machine = aucun ordre', () => {
  const trial = vendor.create({ name: 'Essai', plan: 'Standard' });
  vendor.bind(trial.lid, '*', 'evaluation');
  const res = vendor.revoke(trial.lid);
  assert.equal(res.orders.length, 1);
  assert.equal(res.orders[0].machine, '*');
  assert.equal(lic.verifyOrder(res.orders[0].key, PEM).payload.machine, '*');

  const empty = vendor.create({ name: 'Sans machine', plan: 'Standard' });
  const none = vendor.revoke(empty.lid);
  assert.deepEqual(none.orders, []);
  assert.equal(vendor.summary(none.row).revoked, true);
});
