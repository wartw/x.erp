// Fork (req 10): leave upgrades — datetime range auto-converted to hours/days by the work schedule,
// multi-level approval (dept head → HR → GM), and a deputy who can see the leave.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers/audit-v2182.mjs';

const allModules = async h => h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
const emp = (h, o) => h.ok('POST', '/api/employees', { name: 'E', ...o });

test('leave datetime range → hours/days by work schedule (8h/day, lunch, weekends skipped)', async t => {
  const h = await setup(t); await allModules(h);
  const u = await h.user(['hr']); const e = await emp(h, { name: '甲', userId: u.id });
  // 2027-01-04 is a Monday. Full workday 09:00–18:00 minus 12:00–13:00 lunch = 8h.
  const full = await h.ok('POST', '/api/leaves', { empId: e.id, type: '事假', reason: 'x', startAt: '2027-01-04T09:00', endAt: '2027-01-04T18:00' }, u.token);
  assert.equal(full.hours, 8); assert.equal(full.days, 1);
  // Two consecutive weekdays = 16h / 2 days.
  const two = await h.ok('POST', '/api/leaves', { empId: e.id, type: '事假', reason: 'x', startAt: '2027-01-04T09:00', endAt: '2027-01-05T18:00' }, u.token);
  assert.equal(two.hours, 16); assert.equal(two.days, 2);
  // Fri 09:00 → Mon 18:00 skips Sat/Sun = 16h / 2 days.
  const span = await h.ok('POST', '/api/leaves', { empId: e.id, type: '事假', reason: 'x', startAt: '2027-01-08T09:00', endAt: '2027-01-11T18:00' }, u.token);
  assert.equal(span.hours, 16); assert.equal(span.days, 2);
  // End not after start is refused.
  assert.equal((await h.admin('POST', '/api/leaves', { empId: e.id, type: '事假', reason: 'x', startAt: '2027-01-04T18:00', endAt: '2027-01-04T09:00' }, u.token)).status, 400);
});

test('multi-level leave approval advances through dept head → HR → GM', async t => {
  const h = await setup(t); await allModules(h);
  const applicant = await h.user([]); const head = await h.user([]); const hr = await h.user([]); const gm = await h.user([]);
  const e = await emp(h, { name: '乙', dept: '研发', userId: applicant.id });
  await h.admin('PUT', '/api/settings/leave-flow', { deptHeads: { 研发: [head.username] }, hr: [hr.username], gm: [gm.username] });
  const l = await h.ok('POST', '/api/leaves', { empId: e.id, type: '事假', reason: 'x', startDate: '2027-01-04', endDate: '2027-01-04', days: 1 }, applicant.token);
  assert.equal(l.approval.steps.length, 3, 'three approval steps');
  // applicant cannot approve own; a non-current approver (HR before dept head) cannot jump the queue
  assert.equal((await h.admin('POST', `/api/leaves/${l.id}/approve`, {}, applicant.token)).status, 403);
  assert.equal((await h.admin('POST', `/api/leaves/${l.id}/approve`, {}, hr.token)).status, 403);
  let r = await h.ok('POST', `/api/leaves/${l.id}/approve`, {}, head.token); assert.equal(r.status, '待审批', 'still pending after step 1');
  r = await h.ok('POST', `/api/leaves/${l.id}/approve`, {}, hr.token); assert.equal(r.status, '待审批', 'still pending after step 2');
  r = await h.ok('POST', `/api/leaves/${l.id}/approve`, {}, gm.token); assert.equal(r.status, '已批准', 'approved after final step');
  assert.match(r.approver, /→/);
});

test('deputy can see the leave; reject at any step rejects the whole request', async t => {
  const h = await setup(t); await allModules(h);
  const applicant = await h.user([]); const head = await h.user([]); const deputy = await h.user([]);
  const e = await emp(h, { name: '丙', dept: '业务', userId: applicant.id });
  const dep = await emp(h, { name: '代理', userId: deputy.id });
  await h.admin('PUT', '/api/settings/leave-flow', { deptHeads: { 业务: [head.username] } });
  const l = await h.ok('POST', '/api/leaves', { empId: e.id, type: '事假', reason: 'x', startDate: '2027-01-04', endDate: '2027-01-04', days: 1, deputyId: dep.id }, applicant.token);
  assert.equal(l.deputyId, dep.id); assert.equal(l.deputyName, dep.name);
  assert.ok((await h.ok('GET', '/api/data', undefined, deputy.token)).data.leaves.some(x => x.id === l.id), 'deputy sees the leave');
  const r = await h.ok('POST', `/api/leaves/${l.id}/reject`, { reason: '时间不行' }, head.token);
  assert.equal(r.status, '已驳回');
});
