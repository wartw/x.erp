// Fork: per-record authorization. Records that belong to one user, or to one store, must stay out of
// reach of another user who has the same base permission.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers/audit-v2182.mjs';

const allModules = async h => h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
const denied = s => s === 403 || s === 404;

test('personal records: another user with the same permission cannot read, change or delete them', async t => {
  const h = await setup(t, false); await allModules(h);
  const a = await h.user(['expense', 'sales']), b = await h.user(['expense', 'sales']);
  const sch = await h.ok('POST', '/api/schedules', { title: 'a', date: '2026-12-30' }, a.token);
  const todo = await h.ok('POST', '/api/todos', { title: 'a' }, a.token);
  const lv = await h.ok('POST', '/api/leaves', { type: '事假', startDate: '2026-12-30', endDate: '2026-12-30', days: 1, reason: 'a' }, a.token);
  const ot = await h.ok('POST', '/api/overtime', { startAt: '2026-12-01T18:00', endAt: '2026-12-01T20:00', reason: 'a' }, a.token);
  const ex = await h.ok('POST', '/api/expenses', { applicant: 'a', dept: '销售部', date: '2026-12-01', reason: 'a', lines: [{ category: '差旅', amount: 100 }] }, a.token);
  const dr = await h.ok('POST', '/api/order-drafts', { kind: 'sales', title: 'a', payload: { items: [] } }, a.token);
  const tries = [
    ['PUT', `/api/schedules/${sch.id}`, { title: 'b' }], ['DELETE', `/api/schedules/${sch.id}`],
    ['PUT', `/api/todos/${todo.id}`, { title: 'b' }], ['DELETE', `/api/todos/${todo.id}`],
    ['DELETE', `/api/leaves/${lv.id}`], ['DELETE', `/api/overtime/${ot.id}`],
    ['PUT', `/api/expenses/${ex.id}`, { reason: 'b', lines: [{ category: '差旅', amount: 1 }] }],
    ['POST', `/api/expenses/${ex.id}/withdraw`, {}], ['POST', `/api/expenses/${ex.id}/void`, {}], ['POST', `/api/expenses/${ex.id}/urge`, {}],
    ['DELETE', `/api/order-drafts/${dr.id}`, {}]
  ];
  for (const [m, url, body] of tries) {
    const r = await h.admin(m, url, body, b.token);
    assert.ok(denied(r.status), `${m} ${url} -> ${r.status} ${JSON.stringify(r.data).slice(0, 120)}`);
  }
  const bd = (await h.ok('GET', '/api/data', undefined, b.token)).data;
  for (const col of ['schedules', 'todos', 'leaves', 'overtimeRequests', 'expenses']) assert.equal((bd[col] || []).filter(x => x.creatorId === a.id || x.id === sch.id || x.id === todo.id).length, 0, col);
  assert.equal((await h.ok('GET', '/api/order-drafts', undefined, b.token)).length, 0);
});

test('store scope: other stores\' sales orders stay hidden on detail routes too', async t => {
  const h = await setup(t, false); await allModules(h);
  const w2 = await h.ok('POST', '/api/warehouses', { name: '高雄門市', code: 'KH' });
  const c = await h.party(), p = await h.product();
  const so = await h.write('/api/orders/sales', { partyId: c.id, date: new Date().toLocaleDateString('en-CA'), items: [{ productId: p.id, unit: '个', qty: 1, price: 10 }] });
  const u = await h.user(['sales', 'purchase', 'purchase.request', 'inv.view', 'inv.out', 'inv.others', 'parties', 'parties.all']);
  await h.ok('PUT', '/api/settings/store-scopes', { users: { [u.id]: [w2.id] } });
  for (const [m, url, body] of [
    ['GET', `/api/orders/sales/${so.id}/purchase-prefill`], ['POST', `/api/orders/sales/${so.id}/contract-preview`, {}],
    ['GET', `/api/orders/sales/${so.id}/shortages?wh=${encodeURIComponent(so.wh || '')}`], ['GET', `/api/orders/sales/${so.id}/copy`]
  ]) {
    const r = await h.admin(m, url, body, u.token);
    assert.ok(denied(r.status), `${m} ${url} -> ${r.status} ${JSON.stringify(r.data).slice(0, 120)}`);
  }
});
