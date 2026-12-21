// Fork (req 15): clock-in/out for every logged-in account (records real IP), and overtime
// applications that are retroactive and go through the same multi-level approval as leave.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers/audit-v2182.mjs';

const allModules = async h => h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });

test('any logged-in user can clock in/out; type auto-alternates and IP is recorded', async t => {
  const h = await setup(t); await allModules(h);
  const u = await h.user([]); // no HR permission
  const p1 = await h.ok('POST', '/api/punch', {}, u.token);
  assert.equal(p1.type, 'in'); assert.ok(p1.ip, 'records client IP'); assert.equal(p1.userId, u.id);
  const p2 = await h.ok('POST', '/api/punch', {}, u.token);
  assert.equal(p2.type, 'out', 'second punch auto-becomes clock-out');
  // the user sees their own punches; a different user does not
  assert.equal((await h.ok('GET', '/api/data', undefined, u.token)).data.punches.filter(p => p.userId === u.id).length, 2);
  const other = await h.user([]);
  assert.equal((await h.ok('GET', '/api/data', undefined, other.token)).data.punches.length, 0, 'others cannot see my punches');
  // HR sees everyone
  assert.ok((await h.data()).punches.length >= 2);
});

test('overtime application is retroactive and uses multi-level approval', async t => {
  const h = await setup(t); await allModules(h);
  const applicant = await h.user([]); const head = await h.user([]); const gm = await h.user([]);
  await h.admin('PUT', '/api/settings/leave-flow', { deptHeads: {}, hr: [head.username], gm: [gm.username] });
  // a past date is accepted (retroactive)
  const ot = await h.ok('POST', '/api/overtime', { startAt: '2026-11-02T18:00', endAt: '2026-11-02T21:00', reason: '赶工' }, applicant.token);
  assert.equal(ot.hours, 3); assert.equal(ot.status, '待审批'); assert.equal(ot.approval.steps.length, 2);
  assert.equal((await h.admin('POST', `/api/overtime/${ot.id}/approve`, {}, applicant.token)).status, 403, 'cannot approve own');
  let r = await h.ok('POST', `/api/overtime/${ot.id}/approve`, {}, head.token); assert.equal(r.status, '待审批');
  r = await h.ok('POST', `/api/overtime/${ot.id}/approve`, {}, gm.token); assert.equal(r.status, '已批准');
});

test('overtime reject at a step rejects the whole request', async t => {
  const h = await setup(t); await allModules(h);
  const applicant = await h.user([]); const head = await h.user([]);
  await h.admin('PUT', '/api/settings/leave-flow', { hr: [head.username] });
  const ot = await h.ok('POST', '/api/overtime', { startAt: '2026-11-02T18:00', endAt: '2026-11-02T20:00', reason: 'x' }, applicant.token);
  const r = await h.ok('POST', `/api/overtime/${ot.id}/reject`, { reason: '不批' }, head.token);
  assert.equal(r.status, '已驳回');
});
