// fork: #84 color, #87 undo of engineering receipts, #89 undo of depreciation, #95 supplier and own billing data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..');
test('color, undo of receipts and depreciation, billing data', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-ud-')), port = 38600 + Math.floor(Math.random() * 300), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(root, 'src/server.js'), '--data', dir, '--port', String(port), '--host', '127.0.0.1'], { stdio: 'ignore', env: { ...process.env, XERP_NO_DEMO: '1' } });
  t.after(async () => { child.kill('SIGKILL'); await new Promise(r => child.exitCode == null && child.signalCode == null ? child.once('exit', r) : r()); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 9, retryDelay: 100 }); });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/ping')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  let tok = '';
  const raw = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
  const ok = async (...a) => { const r = await raw(...a); assert.equal(r.status, 200, a[1] + JSON.stringify(r.body)); return r.body; };
  const data = async () => (await ok('GET', '/api/data')).data;
  tok = (await ok('POST', '/api/login', { username: 'admin', password: 'admin123' })).token;
  await ok('PUT', '/api/settings', { modules: ['products', 'inventory', 'sales', 'purchase', 'parties', 'engineering', 'finance'], companyInfo: { taxId: '12345678', bankName: 'Bank', hacked: 1 } });

  await ok('POST', '/api/products', { sku: 'A', name: 'A', unit: '件', color: 'Red' });
  await ok('POST', '/api/products/import', { rows: [{ sku: 'B', name: 'B', color: 'Blue' }] });
  await ok('POST', '/api/suppliers', { name: 'S', taxId: '87654321', bankAccount: '001-2', invoiceTitle: 'S Ltd' });
  let d = await data(), st = (await ok('GET', '/api/data')).settings || (await ok('GET', '/api/me')).settings;
  assert.deepEqual(d.products.map(p => p.color).sort(), ['Blue', 'Red']);
  assert.equal(d.suppliers.length, 1, JSON.stringify(Object.keys(d)));
  assert.deepEqual([d.suppliers[0].taxId, d.suppliers[0].bankAccount, d.suppliers[0].invoiceTitle], ['87654321', '001-2', 'S Ltd']);
  assert.deepEqual([st.taxId, st.bankName, st.hacked], ['12345678', 'Bank', undefined]);

  // engineering: deposit 100, then 200 + 10 off, then 50; undo goes backwards one receipt at a time
  const g = await ok('POST', '/api/engjobs', { name: 'J', partyName: 'P', labors: [{ name: 'L', amount: 1000 }], deposit: 100, account: d.accounts[0].id });
  const job = async () => (await data()).engJobs.find(x => x.id === g.id), cash = async () => (await data()).finance.filter(f => f.ref === g.no).reduce((n, f) => n + f.amount, 0);
  assert.equal((await job()).paid, 100);
  await ok('POST', `/api/engjobs/${g.id}/pay`, { amount: 200, discount: 10, account: d.accounts[0].id });
  await ok('POST', `/api/engjobs/${g.id}/pay`, { amount: 50, account: d.accounts[0].id });
  assert.equal(await cash(), 350);
  await ok('POST', `/api/engjobs/${g.id}/pay/undo`, {}); assert.deepEqual([(await job()).paid, (await job()).discount, await cash()], [300, 10, 300]);
  await ok('POST', `/api/engjobs/${g.id}/pay/undo`, {}); assert.deepEqual([(await job()).paid, (await job()).discount, await cash()], [100, 0, 100]);
  await ok('POST', `/api/engjobs/${g.id}/pay/undo`, {}); assert.deepEqual([(await job()).paid, await cash()], [0, 0]);
  assert.equal((await raw('POST', `/api/engjobs/${g.id}/pay/undo`, {})).status, 400);

  // depreciation: one month run twice (second asset added in between) is undone completely; only the last month can be undone
  const asset = n => ({ name: n, buyDate: '2026-01-05', origValue: 1200, salvageRate: 0, lifeMonths: 12 }), dep = b => ok('POST', '/api/fixed-assets/depreciate', b);
  await ok('POST', '/api/fixed-assets', asset('X')); await dep({ month: '2026-02' });
  await ok('POST', '/api/fixed-assets', asset('Y')); await dep({ month: '2026-02', account: d.accounts[0].id }); await dep({ month: '2026-03' });
  const zj = async m => (await data()).finance.filter(f => f.ref === 'ZJ-' + m);
  assert.equal((await zj('2026-02')).length, 2);
  assert.equal((await raw('POST', '/api/fixed-assets/depreciate/undo', { month: '2026-02' })).status, 409);
  await ok('PUT', '/api/fixed-assets/depreciate/account', { month: '2026-03', account: d.accounts[0].id });
  assert.equal((await zj('2026-03'))[0].account, d.accounts[0].id);
  await ok('POST', '/api/fixed-assets/depreciate/undo', { month: '2026-03' });
  await ok('POST', '/api/fixed-assets/depreciate/undo', { month: '2026-02' });
  d = await data();
  assert.equal(d.finance.filter(f => f.category === '固定资产折旧').length, 0);
  assert.ok(d.fixedAssets.every(a => a.accumDep === 0 && a.netValue === 1200 && !a.lastDepMonth), JSON.stringify(d.fixedAssets));
  assert.equal((await raw('POST', '/api/fixed-assets/depreciate/undo', { month: '2026-02' })).status, 404);
  assert.equal((await dep({ month: '2026-02' })).totalDep, 200, 'it can be run again');
});
