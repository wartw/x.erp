// fork: employee calendar - who sees and edits what, and how a month is put together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { start } from './helpers/open-api.mjs';
const HTML = fs.readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
async function setup(t) {
  const h = await start(); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'hr'] });
  const staff = await h.ok('POST', '/api/roles', { name: '店员', perms: ['prod.view'] }), hrRole = await h.ok('POST', '/api/roles', { name: '人事', perms: ['hr'] });
  const mk = async (username, roleId) => { const u = await h.ok('POST', '/api/users', { username, name: username, password: 'Test-pass-123', roleId }); return { id: u.id, token: (await h.admin('POST', '/api/login', { username, password: 'Test-pass-123' }, null)).data.token }; };
  const a = await mk('anna', staff.id), b = await mk('bob', staff.id), hr = await mk('helen', hrRole.id), none = await mk('nora', staff.id);
  const emp = async (name, userId) => h.ok('POST', '/api/employees', { name, userId, status: '在职', dept: '' });
  const ea = await emp('Anna', a.id), eb = await emp('Bob', b.id);
  return { h, a, b, hr, none, ea, eb, seen: async u => (await h.ok('GET', '/api/data', undefined, u.token)).data };
}
const ev = (o = {}) => ({ title: '拜访客户', category: '外勤', startAt: '2026-12-28T09:00', endAt: '2026-12-28T11:00', ...o });
test('staff see and change only their own calendar', async t => {
  const { h, a, b, none, eb, seen } = await setup(t);
  const x = await h.ok('POST', '/api/emp-events', ev(), a.token);
  assert.equal((await seen(a)).empEvents.length, 1); assert.equal((await seen(b)).empEvents.length, 0); assert.equal((await seen(a)).myEmployee.length, 1);
  assert.equal((await h.admin('POST', '/api/emp-events', ev({ empId: eb.id }), a.token)).status, 403);
  assert.equal((await h.admin('PUT', '/api/emp-events/' + x.id, ev(), b.token)).status, 403);
  assert.equal((await h.admin('DELETE', '/api/emp-events/' + x.id, undefined, b.token)).status, 403);
  assert.equal((await h.admin('POST', '/api/emp-events', ev(), none.token)).status, 400);
  assert.equal((await h.ok('PUT', '/api/emp-events/' + x.id, { title: '改期', version: 1 }, a.token)).version, 2);
  assert.equal((await h.admin('PUT', '/api/emp-events/' + x.id, { title: '旧', version: 1 }, a.token)).status, 409);
  await h.ok('DELETE', '/api/emp-events/' + x.id, undefined, a.token); assert.equal((await seen(a)).empEvents.length, 0);
});
test('HR plans for others; private entries stay private, also from the administrator', async t => {
  const { h, a, hr, ea, seen } = await setup(t);
  const p = await h.ok('POST', '/api/emp-events', ev({ title: '看医生', place: '诊所', note: '秘密', private: '1' }), a.token);
  const plan = await h.ok('POST', '/api/emp-events', ev({ title: '培训', empId: ea.id }), hr.token);
  for (const token of [hr.token, h.token]) {
    const d = (await h.ok('GET', '/api/data', undefined, token)).data.empEvents.find(x => x.id === p.id);
    assert.equal(d.masked, true); assert.doesNotMatch(JSON.stringify(d), /看医生|诊所|秘密/); assert.equal(d.startAt, '2026-12-28T09:00');
    assert.equal((await h.admin('PUT', '/api/emp-events/' + p.id, ev(), token)).status, 403); assert.equal((await h.admin('DELETE', '/api/emp-events/' + p.id, undefined, token)).status, 403);
  }
  assert.doesNotMatch(JSON.stringify((await h.ok('GET', '/api/audit?limit=200')) ), /看医生/);
  assert.equal((await h.admin('POST', '/api/emp-events', ev({ empId: ea.id, private: '1' }), hr.token)).status, 400);
  assert.equal((await seen(a)).empEvents.length, 2);
  assert.equal((await h.admin('PUT', '/api/emp-events/' + plan.id, ev({ title: 'x' }), a.token)).status, 403, 'planned by HR');
  await h.ok('PUT', '/api/emp-events/' + plan.id, { title: '新培训' }, hr.token);
});
test('input checks, and events go with a deleted employee', async t => {
  const { h, ea } = await setup(t), bad = async o => (await h.admin('POST', '/api/emp-events', ev({ empId: ea.id, ...o }))).status;
  for (const o of [{ title: '' }, { startAt: '2026-02-30T09:00' }, { endAt: '2026-12-28T09:00' }, { startAt: '2026-12-28' }, { endAt: '2028-12-28T09:00' }]) assert.equal(await bad(o), 400, JSON.stringify(o));
  assert.equal((await h.admin('POST', '/api/emp-events', ev({ empId: 'nope' }))).status, 404);
  const x = await h.ok('POST', '/api/emp-events', ev({ empId: ea.id, allDay: '1', startAt: '2026-12-28T09:00', endAt: '2026-12-28T18:00', category: 'zzz' })).catch(e => e);
  assert.equal(x.startAt, '2026-12-28'); assert.equal(x.category, '其他');
  await h.ok('DELETE', '/api/employees/' + ea.id); assert.equal((await h.ok('GET', '/api/data')).data.empEvents.length, 0);
});
test('month view: spans, leave states, clock-in and own todos', () => {
  const ctx = vm.createContext({}), i = HTML.indexOf('function empCalItems'); vm.runInContext(HTML.slice(i, HTML.indexOf('function empEventModal', i)), ctx);
  const src = { empEvents: [{ id: 'e', empId: '1', title: 'T', startAt: '2026-11-30T22:00', endAt: '2026-12-02T10:00' }, { id: 'o', empId: '2', startAt: '2026-12-01', endAt: '2026-12-01' }],
    leaves: [{ id: 'l1', empId: '1', type: '年假', status: '已批准', startDate: '2026-12-31', endDate: '2027-01-02' }, { id: 'l2', empId: '1', type: '病假', status: '已驳回', startDate: '2026-12-05', endDate: '2026-12-05' }, { id: 'l3', empId: '2', empName: 'B', deputyId: '1', status: '待审批', startDate: '2026-12-06', endDate: '2026-12-06' }],
    punches: [{ id: 'p', userId: 'u1', date: '2026-12-07', type: 'in', at: '2026-12-07T01:00:00Z' }], todos: [{ id: 't', title: 'todo', dueDate: '2026-12-08', creatorId: 'u1' }, { id: 't2', title: 'x', dueDate: '2026-12-08', creatorId: 'u2', scope: 'team' }] };
  const own = ctx.empCalItems({ id: '1', userId: 'u1' }, '2026-12-01', '2026-12-31', src, 'u1');
  assert.deepEqual(Object.keys(own).sort(), ['2026-12-01', '2026-12-02', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-31']);
  assert.equal(own['2026-12-01'][0].time, ''); assert.equal(own['2026-12-02'][0].time, '至 10:00'); assert.equal(own['2026-12-06'][0].kind, 'deputy'); assert.equal(own['2026-12-06'][0].wait, true); assert.equal(own['2026-12-08'].length, 1);
  assert.equal(ctx.empCalItems({ id: '1', userId: 'u1' }, '2026-12-01', '2026-12-31', src, 'hr')['2026-12-08'], undefined, 'HR does not see todos');
  const n = (a, b, skip) => ctx.empCalOverlaps(src.empEvents, a, b, skip).length;
  assert.equal(n('2026-12-02T10:00', '2026-12-02T11:00'), 0); assert.equal(n('2026-12-02T09:59', '2026-12-02T11:00'), 1); assert.equal(n('2026-12-01', '2026-12-01'), 2); assert.equal(n('2026-12-01', '2026-12-01', 'e'), 1);
});
