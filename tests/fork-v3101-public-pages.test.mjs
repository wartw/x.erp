// fork: pages a customer opens without signing in keep the names as typed and speak Traditional, also when they fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const SERVER = fileURLToPath(new URL('../src/server.js', import.meta.url));
test('public quote and repair pages: names untouched, messages Traditional and readable', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-pub-')), base = `http://127.0.0.1:${36000 + process.pid % 900}`;
  const c = spawn(process.execPath, [SERVER, '--data', dir, '--port', base.split(':')[2], '--host', '127.0.0.1', '--data-locale', 'zh-TW', '--base-currency', 'TWD'], { env: { ...process.env, XERP_NO_DEMO: '1', XERP_ADMIN_PASSWORD: 'Test-pass-123' }, stdio: 'ignore' });
  t.after(async () => { await new Promise(r => { c.once('exit', r); c.kill(); }); fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; i < 150; i++) { try { if ((await fetch(base + '/api/ping')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  const json = { 'content-type': 'application/json' };
  const { token } = await (await fetch(base + '/api/login', { method: 'POST', headers: json, body: JSON.stringify({ username: 'admin', password: 'Test-pass-123' }) })).json();
  const ok = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { ...json, authorization: 'Bearer ' + token }, body: b && JSON.stringify(b) }), d = await r.json(); assert.ok(r.ok, `${u} ${JSON.stringify(d)}`); return d; };
  const page = async u => { const r = await fetch(base + u, { headers: { accept: 'text/html' } }); return { status: r.status, type: r.headers.get('content-type'), html: await r.text() }; };
  await ok('PUT', '/api/settings', { company: '支持科技', modules: ['inventory', 'products', 'sales', 'purchase', 'finance', 'parties'], currency: { base: 'TWD', sales: 'TWD', rates: {} } });
  const cust = await ok('POST', '/api/customers', { name: '信息行 A&B' }), p = await ok('POST', '/api/products', { name: '信息展示架', unit: '個', cost: 100, price: 200 });
  const q = await ok('POST', '/api/quotations', { partyId: cust.id, date: '2026-12-28', validUntil: '2099-01-31', items: [{ productId: p.id, qty: 2, price: 200 }], idempotencyKey: 'quote-key-0000001' });
  const { shareToken } = await ok('POST', `/api/quotations/${q.id}/share`, {}), url = '/api/public/quote/' + shareToken;
  const a = await page(url); assert.equal(a.status, 200);
  for (const w of ['支持科技', '信息展示架', '信息行 A&amp;B', '報價']) assert.ok(a.html.includes(w), w);
  assert.doesNotMatch(a.html, /[报单价户额]|\ue000|\ue001/);
  await ok('POST', `/api/quotations/${q.id}/share`, { action: 'revoke' });
  const b = await page(url); assert.equal(b.status, 404); assert.match(b.type, /text\/html/); assert.match(b.html, /報價單連結/);
  assert.match((await (await fetch(base + url)).json()).error, /報價單連結/, 'other clients still get JSON');
  const e = await fetch(base + '/api/public/repair-intake/none/submit', { method: 'POST', headers: json, body: '{}' }); assert.match((await e.json()).error, /報修入口/);
  assert.equal((await ok('GET', `/api/quotations/${q.id}/purchase-seed`)).remark, `引用報價單 ${q.no}`);
});
