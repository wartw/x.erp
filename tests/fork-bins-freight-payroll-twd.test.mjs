// fork: shelf bin entered when receiving a purchase, freight legs booked in the base currency, payroll and staff IDs in Taiwan mode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..');
test('Taiwan mode: receiving bin, freight legs, payroll', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-tw-')), port = 38700 + Math.floor(Math.random() * 300), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(root, 'src/server.js'), '--data', dir, '--port', String(port), '--host', '127.0.0.1'], { stdio: 'ignore', env: { ...process.env, XERP_NO_DEMO: '1', XERP_BASE_CURRENCY: 'TWD', XERP_DATA_LOCALE: 'zh-TW' } });
  t.after(async () => { child.kill('SIGKILL'); await new Promise(r => child.exitCode == null && child.signalCode == null ? child.once('exit', r) : r()); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 9, retryDelay: 100 }); });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/ping')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  let tok = '';
  const raw = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
  const ok = async (...a) => { const r = await raw(...a); assert.equal(r.status, 200, a[1] + JSON.stringify(r.body)); return r.body; };
  const data = async () => { const d = await ok('GET', '/api/data'); return { ...d, ...(d.db || d.data || {}) }; };
  const row = b => b.row || b.order || b;
  tok = (await ok('POST', '/api/login', { username: 'admin', password: 'admin123' })).token;
  await ok('PUT', '/api/settings', { modules: ['products', 'inventory', 'sales', 'purchase', 'parties', 'finance', 'hr', 'warehouse', 'warehouses'], currency: { base: 'TWD', sales: 'TWD', rates: { USD: '30' } } });
  const p = row(await ok('POST', '/api/products', { sku: 'A', name: 'A', unit: '件', price: 5 })), s = row(await ok('POST', '/api/suppliers', { name: 'S' }));

  const po = row(await ok('POST', '/api/orders/purchase', { partyId: s.id, date: '2026-12-20', items: [{ productId: p.id, qty: 4, price: 3 }] }));
  await ok('POST', `/api/orders/purchase/${po.id}/approve`, {});
  const got = await ok('POST', `/api/orders/purchase/${po.id}/receive`, { items: [{ lineId: po.items[0].lineId, qty: 4, bin: 'A-01-2' }] });
  let d = await data();
  assert.equal(got.doc.items[0].bin, 'A-01-2');
  assert.deepEqual([d.products.find(x => x.id === p.id).stock, d.products.find(x => x.id === p.id).defaultBin], [4, 'A-01-2']);

  const batch = row(await ok('POST', '/api/purchase-batches', { name: 'B' })), legs = `/api/purchase-batches/${batch.id}/freight-legs`;
  assert.equal((await raw('POST', legs, { stage: 'domestic', currency: 'USD', amount: 1 })).status, 400);
  assert.equal((await raw('POST', legs, { stage: 'international', currency: 'JPY', amount: 1 })).status, 400, 'no JPY rate');
  const home = (await ok('POST', legs, { stage: 'domestic', amount: 500 })).leg, sea = (await ok('POST', legs, { stage: 'international', currency: 'USD', amount: 20 })).leg;
  assert.deepEqual([home.currency, home.baseAmount, sea.exchangeRate, sea.baseAmount], ['TWD', 500, 30, 600]);
  const acc = d.accounts[0]; await ok('POST', `${legs}/${sea.id}/pay`, { account: acc.id, date: '2026-12-21' });
  d = await data();
  assert.equal(d.purchaseBatches.find(x => x.id === batch.id).freightLegTotal, 1100);
  const f = d.finance.find(x => x.amount === 600); assert.equal(f.type, 'expense'); assert.match(f.note, /USD 20 @ 30/);

  assert.equal((await ok('POST', legs, { stage: 'international', currency: 'USD', amount: 20.51 })).leg.baseAmount, 615, '615.3 is booked as whole dollars');
  await ok('POST', '/api/employees', { name: '日', salary: 30000.6, status: '在职' });
  // Taiwan weighs in kilograms and Taiwan catties (0.6 kg); the mainland catty is not taken.
  const mod = (await data()).meta.modules; await ok('PUT', '/api/settings', { modules: Array.isArray(mod) ? mod.map(x => Array.isArray(x) ? x[0] : x.key || x.id || x) : Object.keys(mod) });
  const rice = row(await ok('POST', '/api/products', { sku: 'RICE', name: '稻穀', unit: '台斤', cost: 20 })), jin = row(await ok('POST', '/api/products', { sku: 'JIN', name: '斤', unit: '斤' }));
  const weigh = (o = {}) => ({ idempotencyKey: 'grain-' + Math.random().toString(36).slice(2, 12), dir: 'in', grainType: 'dry', productId: rice.id, partyType: 'supplier', partyId: s.id, farmerName: 'S', date: '2026-12-20', weightUnit: 'kg', priceUnit: '元/台斤', grossWeight: 600, tareWeight: 0, moisture: 14, stdMoisture: 14, unitPrice: 20 / 0.6, ...o });
  const g1 = row(await ok('POST', '/api/graindocs', weigh())); assert.deepEqual([g1.stockQty, g1.stockUnit, g1.totalAmount, g1.priceUnit], [1000, '台斤', 20000, '元/台斤'], '600 kg = 1000 Taiwan catties at 20');
  const g2 = row(await ok('POST', '/api/graindocs', weigh({ grainType: 'wet', moisture: 16, wetDeductionPerJin: 0.3 }))); assert.equal(g2.wetJinKg, 0.6); assert.equal(g2.totalAmount, 19400, '2 points x 0.3 off per catty');
  const no = await raw('POST', '/api/graindocs', weigh({ productId: jin.id })); assert.equal(no.status, 400); assert.match(no.body.error, /台斤/);
  // Freight spread over several orders, or typed with decimals, must leave whole-dollar payables.
  const b2 = row(await ok('POST', '/api/purchase-batches', { name: 'B2' })), ids = [];
  for (let i = 0; i < 3; i++) ids.push(row(await ok('POST', '/api/orders/purchase', { partyId: s.id, date: '2026-12-20', batchId: b2.id, items: [{ productId: p.id, qty: 1, price: 100 }, { productId: p.id, qty: 2, price: 50 }] })).id);
  await ok('POST', `/api/purchase-batches/${b2.id}/allocate-freight`, { freight: 620, method: 'amount' });
  const shares = (await data()).purchases.filter(o => ids.includes(o.id)).map(o => o.landedCost);
  assert.equal(shares.reduce((x, y) => x + y, 0), 620); assert.ok(shares.length === 3 && shares.every(Number.isInteger), 'shares ' + shares);
  const typed = row(await ok('POST', '/api/orders/purchase', { partyId: s.id, date: '2026-12-20', landedCost: 100.4, items: [{ productId: p.id, qty: 1, price: 100 }] }));
  assert.deepEqual([typed.landedCost, typed.taxSummary.grossCents], [100, 20000]);
  const lined = row(await ok('POST', '/api/orders/purchase', { partyId: s.id, date: '2026-12-20', items: [{ productId: p.id, qty: 1, price: 100, freight: 10.6 }, { productId: p.id, qty: 1, price: 100, freight: 5.2 }] }));
  assert.equal(lined.taxSummary.grossCents, 21600);

  const e = row(await ok('POST', '/api/employees', { name: '王小明', idCard: 'a123456789', salary: 40000, status: '在职' }));
  assert.deepEqual([e.nationality, e.idCard, e.payCurrency], ['台灣', 'A123456789', 'TWD']);
  assert.equal((await raw('POST', '/api/employees', { name: 'Z', salary: 1, nationality: '中國大陸', idCard: 'A123456789' })).status, 400, 'mainland IDs keep their own check');
  assert.equal((await raw('POST', '/api/employees', { name: 'X', salary: 1, payCurrency: 'PHP' })).status, 400, 'no PHP rate');
  await ok('POST', '/api/employees', { name: 'Y', salary: 1000, payCurrency: 'USD', nationality: '菲律宾' });
  assert.equal((await raw('POST', '/api/payrolls/generate', { month: '2026-12' })).status, 400, 'two currencies need a choice');
  const pay = await ok('POST', '/api/payrolls/generate', { month: '2026-12', currency: 'TWD' });
  assert.deepEqual([pay.currency, pay.totalPay, pay.items.length], ['TWD', 70001, 2]);
});
