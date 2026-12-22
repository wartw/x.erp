// fork: the external price monitor (#60, #109) belongs to the China feature switch, converts CNY quotes to the
// base currency, and never tells a role without cost permission how a quote compares with cost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..');
const boot = async (t, args = []) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-pm-')), port = 35200 + Math.floor(Math.random() * 900), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(root, 'src/server.js'), '--data', dir, '--port', String(port), '--host', '127.0.0.1', ...args], { stdio: 'ignore', env: { ...process.env, XERP_NO_DEMO: '1' } });
  t.after(async () => { child.kill('SIGKILL'); await new Promise(r => child.exitCode == null && child.signalCode == null ? child.once('exit', r) : r()); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 9, retryDelay: 100 }); });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/ping')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  const raw = async (h, m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...h }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
  const login = async (username, password) => ({ authorization: 'Bearer ' + (await raw({}, 'POST', '/api/login', { username, password })).body.token });
  return { raw, login, admin: await login('admin', 'admin123') };
};
const URL1 = 'https://detail.1688.com/offer/1122334455.html';
test('Taiwan installs have it off; once on, CNY quotes are compared in the base currency', async t => {
  const { raw, admin } = await boot(t, ['--data-locale', 'zh-TW', '--base-currency', 'TWD']);
  assert.notEqual((await raw(admin, 'GET', '/api/price-monitors')).status, 200);
  assert.notEqual((await raw(admin, 'GET', '/api/price-monitors/daily-report')).status, 200);
  assert.notEqual((await raw({ 'x-plugin-token': 'xerp_pt_x' }, 'GET', '/api/plugin/products')).status, 200);
  assert.equal((await raw(admin, 'PUT', '/api/settings', { cnFeatures: true })).status, 200);
  const p = (await raw(admin, 'POST', '/api/products', { sku: 'S', name: 'S', unit: '個', cost: 50, price: 90 })).body;
  await raw(admin, 'POST', '/api/products', { sku: 'OTHER', name: 'OTHER', unit: '個' });
  const h = { 'x-plugin-token': (await raw(admin, 'POST', '/api/plugin-tokens', { name: 'x' })).body.token };
  assert.deepEqual((await raw(h, 'GET', '/api/plugin/products?q=other')).body.items.map(i => i.sku), ['OTHER']);
  const sync = b => raw(h, 'POST', '/api/plugin/price-monitors/sync', b);
  const no = await sync({ productId: p.id, url: URL1, price: 10 });
  assert.equal(no.status, 400); assert.match(no.body.error, /CNY/);
  const set = await raw(admin, 'PUT', '/api/settings', { currency: { base: 'TWD', rates: { CNY: 4.5 } } });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const ok = await sync({ productId: p.id, url: URL1, price: 10 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.ok(ok.body.item.price === 45 && ok.body.item.quoteCny === 10 && ok.body.item.diffFromCost === -5, JSON.stringify(ok.body.item));
  assert.equal((await sync({ id: ok.body.item.id, url: 'https://detail.1688.com/offer/99.html', price: 9 })).status, 409);
  await raw(admin, 'DELETE', '/api/products/' + p.id);
  assert.equal((await raw(admin, 'GET', '/api/price-monitors')).body.length, 0, 'removed with the product');
});
test('roles without cost permission see neither the cost nor an alert derived from it', async t => {
  const { raw, login, admin } = await boot(t);
  const p = (await raw(admin, 'POST', '/api/products', { sku: 'S', name: 'S', unit: '个', cost: 50, price: 90 })).body;
  await raw(admin, 'POST', '/api/price-monitors', { productId: p.id, supplierName: 'X', price: 20, url: URL1 });
  assert.equal((await raw(admin, 'GET', '/api/price-monitors')).body[0].alert, 'drop');
  const role = (await raw(admin, 'POST', '/api/roles', { name: 'v', perms: ['prod.view'] })).body;
  await raw(admin, 'POST', '/api/users', { username: 'viewer', name: 'v', password: 'viewer123', roleId: role.id });
  const v = await login('viewer', 'viewer123');
  const rows = (await raw(v, 'GET', '/api/price-monitors')).body, rep = (await raw(v, 'GET', '/api/price-monitors/daily-report')).body;
  assert.equal(rows[0].alert, 'ok'); assert.equal(rep.summary.dropAlerts, 0);
  assert.doesNotMatch(JSON.stringify([rows, rep]), /"(cost|supplierPrice|compareBase|diffFromCost|sellPrice)":[1-9]/);
  assert.equal((await raw(v, 'POST', '/api/price-monitors', { productId: p.id, supplierName: 'Y', price: 1 })).status, 403);
  assert.equal((await raw(admin, 'GET', '/api/data')).body.data.priceMonitors?.length || 0, 0);
});
