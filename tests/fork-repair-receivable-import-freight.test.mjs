// fork: repairs count as receivable once finished or partly paid (#72), and imported documents take freight per line (#62).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..'), HTML = fs.readFileSync(path.join(root, 'src/index.html'), 'utf8');
test('customer balance: finished or prepaid repairs count, checked and quoted ones do not, other currencies are converted', () => {
  const line = n => { const i = HTML.indexOf('const ' + n + ' = '); return HTML.slice(i, HTML.indexOf('\n', i)); };
  const ctx = { db: { repairOrders: [
    { customerId: 'c', status: '已完工', totalAmount: 100, paid: 30 }, { customerId: 'c', status: '维修中', totalAmount: 50, paid: 20 },
    { customerId: 'c', status: '已报价', totalAmount: 900 }, { customerId: 'c', status: '已作废', totalAmount: 900, paid: 1 }, { customerId: 'd', status: '已交付', totalAmount: 7 }] },
    sum: (a, f) => a.reduce((x, y) => x + f(y), 0), grainInCurrency: (k, n) => n * 2 };
  vm.createContext(ctx); vm.runInContext(['repairBilled', 'repairUnpaid', 'repairPartyDue'].map(line).join('\n') + '\nthis.due=repairPartyDue', ctx);
  assert.equal(ctx.due('c'), 200); assert.equal(ctx.due(), 214);
});
test('import with freight: stock-in cost includes it, purchase orders split it by line', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-if-')), port = 38000 + Math.floor(Math.random() * 300), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(root, 'src/server.js'), '--data', dir, '--port', String(port), '--host', '127.0.0.1'], { stdio: 'ignore', env: { ...process.env, XERP_NO_DEMO: '1' } });
  t.after(async () => { child.kill('SIGKILL'); await new Promise(r => child.exitCode == null && child.signalCode == null ? child.once('exit', r) : r()); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 9, retryDelay: 100 }); });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/ping')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  let tok = '';
  const raw = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
  const ok = async (...a) => { const r = await raw(...a); assert.equal(r.status, 200, a[1] + JSON.stringify(r.body)); return r.body; };
  tok = (await ok('POST', '/api/login', { username: 'admin', password: 'admin123' })).token;
  await ok('PUT', '/api/settings', { modules: ['products', 'inventory', 'sales', 'purchase', 'finance', 'parties'] });
  await ok('POST', '/api/products', { sku: 'A', name: 'A', unit: '件', cost: 0, units: [{ name: '箱', rate: 10 }] }); await ok('POST', '/api/products', { sku: 'B', name: 'B', unit: '件' }); await ok('POST', '/api/suppliers', { name: 'S' });
  const row = (doc, dir, sku, qty, price, x) => ({ doc, date: '2026-12-18', dir, type: dir === 'in' ? '其他入库' : undefined, party: 'S', sku, qty, price, ...x });
  assert.equal((await raw('POST', '/api/stockdocs/import', { rows: [row('X', 'in', 'A', 1, 1, { freight: -1 })] })).status, 400);
  await ok('POST', '/api/stockdocs/import', { rows: [row('I', 'in', 'A', 2, 100, { unit: '箱', unitFreight: 5 }), row('P', 'purchase', 'A', 4, 10, { freight: 8 }), row('P', 'purchase', 'B', 1, 3, {})] });
  const d = (await ok('GET', '/api/data')).data;
  assert.equal(d.products.find(p => p.sku === 'A').cost, 10.5, 'a box costs 100 plus 5 freight');
  const doc = d.stockDocs.find(x => x.dir === 'in').items[0]; assert.ok(doc.freight === 10 && doc.freightUnit === 5 && doc.baseCost === 100, JSON.stringify(doc));
  const po = d.purchases[0]; assert.ok(po.landedCost === 8 && po.landedMethod === 'line' && po.items[0].tax.landedCents === 800 && !po.items[1].tax.landedCents, JSON.stringify(po));
});
