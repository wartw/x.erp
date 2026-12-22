// fork: #112 transport slip of a customer return, #115 repair statistics and required serial number.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..');
test('return transport slip and repair statistics', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-rt-')), port = 38300 + Math.floor(Math.random() * 300), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(root, 'src/server.js'), '--data', dir, '--port', String(port), '--host', '127.0.0.1'], { stdio: 'ignore', env: { ...process.env, XERP_NO_DEMO: '1' } });
  t.after(async () => { child.kill('SIGKILL'); await new Promise(r => child.exitCode == null && child.signalCode == null ? child.once('exit', r) : r()); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 9, retryDelay: 100 }); });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/ping')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  let tok = '';
  const raw = async (m, p, b, k = tok) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + k }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
  const ok = async (...a) => { const r = await raw(...a); assert.equal(r.status, 200, a[1] + JSON.stringify(r.body)); return r.body; };
  const row = b => b.row || b.order || b;
  tok = (await ok('POST', '/api/login', { username: 'admin', password: 'admin123' })).token;
  await ok('PUT', '/api/settings', { modules: ['products', 'inventory', 'sales', 'parties', 'shipping', 'repairs', 'finance'] });
  const p = row(await ok('POST', '/api/products', { sku: 'A', name: 'A', unit: '件', price: 5 })), c = row(await ok('POST', '/api/customers', { name: 'C' }));
  await ok('POST', '/api/stockdocs', { dir: 'in', type: '其他入库', items: [{ productId: p.id, qty: 10, price: 1 }] });
  const s = row(await ok('POST', '/api/orders/sales', { partyId: c.id, date: '2026-12-20', items: [{ productId: p.id, qty: 2, price: 5 }] }));
  await ok('POST', `/api/orders/sales/${s.id}/ship`, {});
  const go = row(await ok('POST', '/api/deliveries', { date: '2026-12-20', mode: '小工送货', driver: 'D', plateNo: 'ABC-1', customerId: c.id, srcType: 'sales', srcId: s.id, srcNo: s.no }));
  const r = row(await ok('POST', '/api/orders/salesReturn', { partyId: c.id, srcId: s.id, date: '2026-12-21', items: [{ productId: p.id, qty: 1, price: 5 }] }));
  const back = row(await ok('POST', '/api/deliveries', { date: '2026-12-21', mode: '退货取货', driver: 'D', srcType: 'salesReturn', srcId: r.id }));
  assert.deepEqual([back.srcNo, back.saleNo, back.srcDeliveryId, back.customerId, go.plateNo], [r.no, s.no, go.id, c.id, 'ABC-1']);
  assert.equal((await raw('POST', '/api/deliveries', { driver: 'D', srcType: 'salesReturn', srcId: 'none' })).status, 404);

  const rep = x => ({ deviceName: 'Printer', deviceModel: 'P1', customerId: c.id, faultDesc: '卡纸；异响', date: '2026-12-10', laborFee: 100, ...x });
  await ok('POST', '/api/repairs', rep({}));
  await ok('PUT', '/api/settings', { repairRequireSn: true });
  assert.equal((await raw('POST', '/api/repairs', rep({}))).status, 400);
  await ok('POST', '/api/repairs', rep({ serialNo: 'SN1', date: '2026-11-01' }));
  const all = await ok('GET', '/api/repairs/stats');
  assert.equal(all.totalCount, 2); assert.equal(all.byDevice[0].name, 'Printer · P1'); assert.equal(all.byFault[0].name, '卡纸'); assert.equal(all.byFault[0].count, 2);
  assert.equal(all.unpaidAmount, 0, 'nothing is owed before the work is done');
  assert.equal((await ok('GET', '/api/repairs/stats?from=2026-12-01&to=2026-12-31')).totalCount, 1);
});
