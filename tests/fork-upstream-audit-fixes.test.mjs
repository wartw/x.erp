// fork: fixes taken over from upstream's audits (8ac092e, dbbfe9e, 1cf85bb, 3ea69ce, fbee5ab, bd7cd29).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..'), HTML = fs.readFileSync(path.join(root, 'src/index.html'), 'utf8');
const boot = async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-aud-')), port = 37200 + Math.floor(Math.random() * 300), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(root, 'src/server.js'), '--data', dir, '--port', String(port), '--host', '127.0.0.1'], { stdio: 'ignore', env: { ...process.env, XERP_NO_DEMO: '1' } });
  t.after(async () => { child.kill('SIGKILL'); await new Promise(r => child.exitCode == null && child.signalCode == null ? child.once('exit', r) : r()); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 9, retryDelay: 100 }); });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/ping')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  let tok = '';
  const raw = async (m, p, b) => fetch(base + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok }, body: b && JSON.stringify(b) });
  const ok = async (...a) => { const r = await raw(...a), j = await r.json(); assert.equal(r.status, 200, a[1] + JSON.stringify(j)); return j; };
  tok = (await ok('POST', '/api/login', { username: 'admin', password: 'admin123' })).token;
  await ok('PUT', '/api/settings', { modules: ['products', 'inventory', 'sales', 'purchase', 'finance', 'parties'] });
  return { raw, ok, data: async () => (await ok('GET', '/api/data')).data };
};
test('importing a document in package units without a price uses the package price', async t => {
  const { ok, data } = await boot(t);
  await ok('POST', '/api/products', { sku: 'BX', name: 'BX', unit: '件', cost: 10, price: 20, units: [{ name: '箱', rate: 10 }] });
  await ok('POST', '/api/suppliers', { name: 'S' });
  await ok('POST', '/api/stockdocs/import', { rows: [{ doc: 'P1', date: '2026-12-18', dir: 'purchase', party: 'S', sku: 'BX', unit: '箱', qty: 2 }, { doc: 'I1', date: '2026-12-18', dir: 'in', type: '其他入库', sku: 'BX', unit: '箱', qty: 1 }] });
  const d = await data();
  assert.equal(d.purchases[0].items[0].price, 10, 'two boxes cost 200, not 20');
  assert.equal(d.products[0].cost, 10);
});
test('copying a purchase order keeps the freight of its lines', async t => {
  const { ok } = await boot(t);
  const p = await ok('POST', '/api/products', { sku: 'A', name: 'A', unit: '件', cost: 1 }), s = await ok('POST', '/api/suppliers', { name: 'S' });
  const o = await ok('POST', '/api/orders/purchase', { partyId: s.id, date: '2026-12-18', items: [{ productId: p.id, qty: 2, price: 10, shipMode: '空运', freight: 6 }] });
  const c = await ok('GET', `/api/orders/purchase/${o.id}/copy`), body = c.payload || c;
  assert.ok(JSON.stringify(body).includes('"freight":6'), JSON.stringify(body));
});
test('attachments are sent with their name and without type sniffing', async t => {
  const { ok, raw } = await boot(t);
  const s = await ok('POST', '/api/suppliers', { name: 'S' }), p = await ok('POST', '/api/products', { sku: 'A', name: 'A', unit: '件' });
  const o = await ok('POST', '/api/orders/purchase', { partyId: s.id, date: '2026-12-18', items: [{ productId: p.id, qty: 1, price: 1 }] });
  await ok('POST', `/api/document-files/purchases/${o.id}`, { idempotencyKey: 'audit-file-1', files: [{ name: '送貨單.pdf', data: 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n%%EOF').toString('base64') }] });
  const f = (await ok('GET', `/api/document-files/purchases/${o.id}`)).files[0];
  const r = await raw('GET', `/api/document-files/purchases/${o.id}/${f.id}`);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(r.headers.get('content-disposition').includes(encodeURIComponent('送貨單')), r.headers.get('content-disposition') + f.name);
});
test('page fixes are in place', () => {
  assert.doesNotMatch(HTML.match(/const DOC_IMPORT_COLS = \[[\s\S]*?\n\];/)[0], /'往来单位', \[[^\]]*'单位'/, 'a "单位" column is the unit, not the party');
  assert.doesNotMatch(HTML.match(/function renderGrainTransports\(body\) \{[\s\S]*?\n\}\n/)[0], /body\.addEventListener\('click'/, 'redrawing must not add another click handler');
  assert.match(HTML, /can\('purchase'\) \? `<button class="btn" data-act="orderNew" data-id="purchase">/);
  assert.match(HTML, /if \(showMoney && canSalesCard\) \{\s*const cat = catStats/);
});
