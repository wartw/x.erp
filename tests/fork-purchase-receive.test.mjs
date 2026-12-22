// fork: receiving against the purchase plan (#78) is an extra way in; the usual receipt stays as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..'), HTML = fs.readFileSync(path.join(root, 'src/index.html'), 'utf8');
const boot = async (t, args = []) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-rcv-')), port = 36200 + Math.floor(Math.random() * 900), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(root, 'src/server.js'), '--data', dir, '--port', String(port), '--host', '127.0.0.1', ...args], { stdio: 'ignore', env: { ...process.env, XERP_NO_DEMO: '1' } });
  t.after(async () => { child.kill('SIGKILL'); await new Promise(r => child.exitCode == null && child.signalCode == null ? child.once('exit', r) : r()); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 9, retryDelay: 100 }); });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/ping')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  let tok = '';
  const raw = async (m, p, b, tk = tok) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tk }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
  const ok = async (...a) => { const r = await raw(...a); assert.equal(r.status, 200, a[1] + JSON.stringify(r.body)); return r.body; };
  const login = async (username, password) => (await raw('POST', '/api/login', { username, password })).body.token;
  tok = await login('admin', 'admin123');
  await ok('PUT', '/api/settings', { modules: ['products', 'inventory', 'sales', 'purchase', 'finance', 'parties'] });
  const data = async () => { const d = await ok('GET', '/api/data'); return d.data; };
  const sup = await ok('POST', '/api/suppliers', { name: 'S' });
  const prod = (sku, x = {}) => ok('POST', '/api/products', { sku, name: sku, unit: '件', cost: 1, price: 80, ...x });
  const order = async (items, x = {}) => { const o = await ok('POST', '/api/orders/purchase', { partyId: sup.id, date: '2026-12-18', items, ...x }); return (await raw('POST', `/api/orders/purchase/${o.id}/approve`, {})).status === 200 ? (await data()).purchases.find(p => p.id === o.id) : o; };
  const rcv = (o, rows, x = {}) => raw('POST', `/api/orders/purchase/${o.id}/receive`, { items: rows.map(([k, qty, diffReason, more]) => ({ lineId: o.items[k].lineId, qty, diffReason, ...more })), ...x });
  const po = async o => (await data()).purchases.find(p => p.id === o.id);
  return { raw, ok, login, data, sup, prod, order, rcv, po };
};
test('partial receipts, price of discounted package lines, serials and repeated requests', async t => {
  const s = await boot(t), A = await s.prod('A', { units: [{ name: '箱', rate: 10 }] }), B = await s.prod('SN', { serial: true });
  const o = await s.order([{ productId: A.id, unit: '箱', qty: 2, price: 100, lineDiscount: 20 }, { productId: B.id, qty: 1, price: 30 }]);
  const key = { idempotencyKey: 'receive-key-1' };
  const r = await s.rcv(o, [[0, 5]], key); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await s.rcv(o, [[0, 5]], key)).body.doc.no, r.body.doc.no, 'a repeated request makes no second receipt');
  assert.equal((await s.raw('POST', `/api/orders/purchase/${o.id}/receive`, { items: [{ lineId: o.items[0].lineId, qty: 5 }, { lineId: o.items[0].lineId, qty: 1 }] })).status, 400);
  assert.equal((await s.rcv(o, [[0, 16]])).status, 400, 'more than ordered');
  let d = await s.data(), p = d.products.find(x => x.id === A.id);
  assert.ok(p.stock === 5 && p.cost === 9, JSON.stringify([p.stock, p.cost]));
  assert.equal((await s.rcv(o, [[1, 1, '', { serials: ['X1'] }]])).status, 200);
  assert.equal((await s.po(o)).status, '已审核');
  await s.ok('POST', `/api/orders/purchase/${o.id}/inbound`, {});  // the usual receipt takes the rest
  assert.equal((await s.po(o)).status, '已入库');
  assert.equal((await s.data()).products.find(x => x.id === A.id).stock, 20);
  assert.equal((await s.ok('GET', '/api/orders/purchase/arrival-tracker')).counts.arrived, 1);
});
test('closing a line short: payable amount, payment limit, editing remarks, undo by voiding', async t => {
  const s = await boot(t), A = await s.prod('A'), B = await s.prod('B');
  const o = await s.order([{ productId: A.id, qty: 10, price: 50 }, { productId: B.id, qty: 1, price: 100 }], { discount: 60 });
  assert.equal((await s.rcv(o, [[0, 0, '差额结案']])).status, 409, 'nothing has arrived');
  const r = await s.rcv(o, [[0, 4, '差额结案'], [1, 1]]); assert.equal(r.status, 200, JSON.stringify(r.body));
  let now = await s.po(o); assert.ok(now.status === '已入库' && now.items[0].lineClosed && now.items[0].qty === 10);
  assert.equal(r.body.arrival.arrivalStatus, 'closed');
  // 4×50 + 100 = 300, discount 60 × 300/600 = 30
  assert.equal((await s.raw('POST', `/api/orders/purchase/${o.id}/pay`, { amount: 271, date: '2026-12-18' })).status, 400);
  const ctx = { db: {}, sum: (a, f) => a.reduce((x, y) => x + f(y), 0) }; vm.createContext(ctx);
  const i = HTML.indexOf('const itemsTotal = '), j = HTML.indexOf('\n', HTML.indexOf('const orderTotal = '));
  vm.runInContext('const stepRoundUi=(n)=>n;' + HTML.slice(i, j) + ';this.orderTotal=orderTotal', ctx);
  assert.equal(ctx.orderTotal(now), 270, 'the screen agrees with the server');
  assert.equal((await s.raw('POST', `/api/orders/purchase/${o.id}/inbound`, { items: [{ line: 0, productId: A.id, unit: '件', qty: 1 }] })).status, 400);
  await s.ok('PUT', `/api/orders/purchase/${o.id}`, { partyId: s.sup.id, date: '2026-12-18', remark: 'x', discount: 60, items: o.items.map(l => ({ lineId: l.lineId, productId: l.productId, qty: l.qty, price: l.price })) });
  now = await s.po(o); assert.ok(now.status === '已入库' && now.items[0].lineClosed && now.remark === 'x');
  await s.ok('POST', `/api/stockdocs/${r.body.doc.id}/void`, { reason: 'x' });
  now = await s.po(o); assert.ok(now.status === '已审核' && !now.items[0].lineClosed && ctx.orderTotal(now) === 540);
  assert.equal((await s.rcv(o, [[0, 10], [1, 1]])).status, 200);
  await s.ok('POST', `/api/orders/purchase/${o.id}/pay`, { amount: 540, date: '2026-12-18' });
});
test('taxed orders with line freight: tax and freight follow what arrived', async t => {
  const s = await boot(t, ['--base-currency', 'TWD']), A = await s.prod('A');
  const o = await s.order([{ productId: A.id, qty: 10, price: 105, taxRate: 5, deductible: true, shipMode: '空运', etaDate: '2026-12-01', freight: 100 }, { productId: A.id, qty: 5, price: 105, taxRate: 5, shipMode: '船运' }], { taxMode: 'inclusive' });
  assert.ok(o.landedCost === 100 && o.landedMethod === 'line' && o.taxSummary.grossCents === 167500, JSON.stringify(o));
  assert.equal((await s.ok('GET', '/api/orders/purchase/arrival-tracker')).rows[0].overdueLines, 1);
  const r = await s.rcv(o, [[0, 4, '差额结案'], [1, 5]]); assert.equal(r.status, 200, JSON.stringify(r.body));
  const now = await s.po(o);
  // line 1: (1050 + 100) × 4/10 = 460; line 2: 525
  assert.deepEqual(now.settled, { grossCents: 98500, taxCents: 4500 });
  assert.equal(now.taxSummary.grossCents, 167500, 'the ordered amount stays on record');
  assert.equal((await s.raw('POST', `/api/orders/purchase/${o.id}/pay`, { amount: 986, date: '2026-12-18' })).status, 400);
  await s.ok('POST', `/api/orders/purchase/${o.id}/pay`, { amount: 985, date: '2026-12-18' });
});
test('a close waits for receipt approval, and money already paid blocks it', async t => {
  const s = await boot(t), A = await s.prod('A'), line = [{ productId: A.id, qty: 10, price: 50 }];
  const o = await s.order(line); await s.ok('PUT', '/api/settings', { docApprove: { in: true } });
  let r = (await s.rcv(o, [[0, 3, '差额结案']])).body; assert.equal(r.doc.status, '待审核');
  let now = await s.po(o); assert.ok(now.status === '已审核' && !now.items[0].lineClosed && now.items[0].pendingCloseDocId);
  assert.equal((await s.rcv(o, [[0, 1]])).status, 409);
  await s.ok('POST', `/api/stockdocs/${r.doc.id}/reject`, { reason: 'x' });
  assert.equal((await s.po(o)).items[0].pendingCloseDocId, undefined);
  r = (await s.rcv(o, [[0, 3, '差额结案']])).body;
  await s.ok('POST', `/api/orders/purchase/${o.id}/pay`, { amount: 200, date: '2026-12-18' });
  assert.equal((await s.raw('POST', `/api/stockdocs/${r.doc.id}/approve`, {})).status, 409);
  assert.equal((await s.data()).products[0].stock, 0, 'the refused approval moves nothing');
  await s.ok('POST', `/api/stockdocs/${r.doc.id}/void`, { reason: 'x' });
  r = (await s.rcv(o, [[0, 5, '差额结案']])).body; await s.ok('POST', `/api/stockdocs/${r.doc.id}/approve`, {});
  now = await s.po(o); assert.ok(now.status === '已入库' && now.items[0].lineClosed);
});
test('needs stock-in permission, hides prices, and records differences', async t => {
  const s = await boot(t), A = await s.prod('A'), o = await s.order([{ productId: A.id, qty: 10, price: 50 }]);
  for (const [u, perms] of [['buy', ['purchase', 'prod.view']], ['store', ['inv.view', 'inv.in', 'prod.view']]]) {
    const role = await s.ok('POST', '/api/roles', { name: u, perms }); await s.ok('POST', '/api/users', { username: u + 'er', name: u, password: 'pass12345', roleId: role.id });
  }
  const call = async (u, body) => s.raw('POST', `/api/orders/purchase/${o.id}/receive`, body, await s.login(u, 'pass12345'));
  const body = { items: [{ lineId: o.items[0].lineId, qty: 2 }] };
  assert.equal((await call('buyer', body)).status, 403);
  const r = await call('storeer', body); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.doesNotMatch(JSON.stringify(r.body), /"(price|uprice|cost)":[1-9]/);
  const x = await s.order([{ productId: A.id, qty: 10, price: 50, taxRate: 5 }], { taxMode: 'inclusive' });
  assert.equal(x.pricingVersion, 1); assert.equal((await s.rcv(x, [[0, 2, '短装待补发']])).status, 200);
  assert.equal((await s.po(x)).items[0].diffLog[0].diff, '短装待补发');
});
