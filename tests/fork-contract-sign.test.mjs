// Fork (req 7): send a contract for the customer to sign online. The public page shows only the
// agreement text (never cost/profit/internal notes); signing records IP, time and fingerprint; one-time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers/audit-v2182.mjs';

const allModules = async h => h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });

test('public sign view exposes only the agreement text; signing is recorded once', async t => {
  const h = await setup(t); await allModules(h);
  const c = await h.ok('POST', '/api/contracts', { title: '銷售合約', kind: '通用合同', partyName: '大海客戶', content: '甲乙雙方同意……總價 NT$100,000', note: '內部成本 60000，利潤 40000', amount: 100000 });
  const link = await h.ok('POST', `/api/contracts/${c.id}/sign-link`, { days: 30 });
  assert.ok(link.token && link.token.length >= 24, 'token issued');
  assert.match(link.path, /\/contract-sign\?token=/);

  // Public (no auth) view: content present, internal fields absent
  const pub = await h.ok('GET', `/api/public/contract/${link.token}`, undefined, null);
  assert.equal(pub.title, '銷售合約'); assert.ok(pub.content.includes('總價'));
  assert.equal(pub.note, undefined, 'internal note never exposed');
  assert.equal(pub.amount, undefined, 'amount never exposed');
  assert.equal(pub.snapshot, undefined, 'snapshot never exposed');
  assert.equal(pub.signed, false);

  // Sign (no auth): records a signer; IP captured; one-time
  const signed = await h.ok('POST', `/api/public/contract/${link.token}/sign`, { name: '陳先生', signature: 'data:image/png;base64,iVBORw0KGgo=', fingerprint: 'fp-abc' }, null);
  assert.ok(signed.signedAt);
  const again = await h.admin('POST', `/api/public/contract/${link.token}/sign`, { name: '別人' }, null);
  assert.equal(again.status, 409, 'cannot sign twice');

  // After signing, the public view reflects it; admin sees the full non-repudiation record
  const pub2 = await h.ok('GET', `/api/public/contract/${link.token}`, undefined, null);
  assert.equal(pub2.signed, true); assert.equal(pub2.signerName, '陳先生');
  const full = (await h.data()).contracts.find(x => x.id === c.id);
  assert.equal(full.signRecord.signerName, '陳先生'); assert.ok(full.signRecord.ip); assert.equal(full.signRecord.fingerprint, 'fp-abc');
  assert.equal(full.status, '已签署');
});

test('invalid or missing token is refused', async t => {
  const h = await setup(t); await allModules(h);
  assert.equal((await h.admin('GET', '/api/public/contract/deadbeefdeadbeefdeadbeef', undefined, null)).status, 404);
});
