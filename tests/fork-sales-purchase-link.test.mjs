// fork: both ways of buying for a sale keep the link (#75 plus the fork's own "generate purchase order"), so the
// same shortage is not bought twice; receipts through the plan (#78) also remind sales.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..');
test('prefilled purchase order counts as cover, closing it short opens the shortage again, voiding takes the reminder back', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-sp-')), port = 37600 + Math.floor(Math.random() * 300), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(root, 'src/server.js'), '--data', dir, '--port', String(port), '--host', '127.0.0.1', '--data-locale', 'zh-TW', '--base-currency', 'TWD'], { stdio: 'ignore', env: { ...process.env, XERP_NO_DEMO: '1' } });
  t.after(async () => { child.kill('SIGKILL'); await new Promise(r => child.exitCode == null && child.signalCode == null ? child.once('exit', r) : r()); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 9, retryDelay: 100 }); });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/ping')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  let tok = '';
  const raw = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
  const ok = async (...a) => { const r = await raw(...a); assert.equal(r.status, 200, a[1] + JSON.stringify(r.body)); return r.body; };
  tok = (await ok('POST', '/api/login', { username: 'admin', password: 'admin123' })).token;
  await ok('PUT', '/api/settings', { modules: ['products', 'inventory', 'sales', 'purchase', 'finance', 'parties'] });
  const data = async () => (await ok('GET', '/api/data')).data;
  const p = await ok('POST', '/api/products', { sku: 'A', name: 'A', unit: '個', cost: 5, price: 9 }), sup = await ok('POST', '/api/suppliers', { name: 'S' }), cust = await ok('POST', '/api/customers', { name: 'C' });
  const so = await ok('POST', '/api/orders/sales', { partyId: cust.id, date: '2026-12-18', items: [{ productId: p.id, qty: 10, price: 9 }] });
  const wh = (await data()).warehouses[0].id, short = async () => (await ok('GET', `/api/orders/sales/${so.id}/shortages?wh=${wh}`)).items[0]?.qty || 0;
  assert.equal(await short(), 10);
  const pre = await ok('GET', `/api/orders/sales/${so.id}/purchase-prefill`);
  const po = await ok('POST', '/api/orders/purchase', { partyId: sup.id, date: '2026-12-18', salesSource: { orderId: so.id, lines: { l1: pre.items[0].sourceSalesLineId } }, items: [{ lineId: 'l1', productId: p.id, qty: 10, price: 5 }] });
  assert.equal(po.salesSource.orderId, so.id);
  assert.equal(await short(), 0, 'already on order');
  assert.equal((await raw('POST', `/api/orders/sales/${so.id}/direct-purchase`, { supplierId: sup.id, wh })).status, 409);
  const edited = await ok('PUT', `/api/orders/purchase/${po.id}`, { partyId: sup.id, date: '2026-12-18', items: [{ lineId: 'l1', productId: p.id, qty: 12, price: 5 }] });
  assert.ok(edited.items[0].sourceSalesLineId, 'the buyer may order extra and the link stays');
  await raw('POST', `/api/orders/purchase/${po.id}/approve`, {});
  const r = await ok('POST', `/api/orders/purchase/${po.id}/receive`, { items: [{ lineId: 'l1', qty: 4, diffReason: '差额结案' }] });
  let s = (await data()).sales[0];
  assert.equal(s.purchaseLinkSummary.status, 'partial_arrived', 'four in stock do not cover ten');
  assert.match(s.arrivalNotice.message, /採購單|採購/);
  assert.equal(await short(), 6, 'what was closed short must be bought again');
  const po2 = await ok('POST', `/api/orders/sales/${so.id}/direct-purchase`, { supplierId: sup.id, wh });
  assert.equal(po2.items[0].qty, 6);
  assert.equal((await raw('PUT', `/api/orders/purchase/${po2.id}`, { partyId: sup.id, date: '2026-12-18', items: [{ lineId: po2.items[0].lineId, productId: p.id, qty: 7, price: 5 }] })).status, 409, 'a shortage order cannot exceed the shortage');
  await raw('POST', `/api/orders/purchase/${po2.id}/approve`, {});
  const r2 = await ok('POST', `/api/orders/purchase/${po2.id}/receive`, { items: [{ lineId: po2.items[0].lineId, qty: 6 }] });
  let d = await data(); assert.equal(d.sales[0].purchaseLinkSummary.status, 'arrived_ready');
  const todo = d.todos.find(x => x.title.includes(so.no)); assert.ok(todo && /到貨待發/.test(todo.title) && !/[单货发]/.test(todo.note), JSON.stringify(todo));
  await ok('POST', `/api/stockdocs/${r2.doc.id}/void`, { reason: 'x' });
  d = await data(); assert.equal(d.sales[0].purchaseLinkSummary.status, 'partial_arrived'); assert.ok(!d.todos.some(x => x.title.includes(so.no)));
  assert.equal((await ok('GET', `/api/orders/sales/${so.id}/links`)).purchases.length, 2);
  assert.ok(r.doc.id);
});
