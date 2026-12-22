// fork: the serial trace must not leak customers, phones or repair money to warehouse-only users.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..');
test('serial trace hides party and money from a user without sales, parties or finance', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-trace-')), port = 36100 + Math.floor(Math.random() * 500), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(root, 'src/server.js'), '--data', dir, '--port', String(port), '--host', '127.0.0.1'], { stdio: 'ignore', env: { ...process.env, XERP_NO_DEMO: '1' } });
  t.after(() => { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/ping')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  const req = async (m, p, b, tok) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: b && JSON.stringify(b) }); return { status: r.status, json: await r.json() }; };
  const ok = r => { assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json; };
  const adm = ok(await req('POST', '/api/login', { username: 'admin', password: 'admin123' })).token;
  ok(await req('PUT', '/api/settings', { modules: ['dashboard', 'products', 'inventory', 'purchase', 'sales', 'parties', 'finance', 'reports', 'repair', 'repairs'] }, adm));
  const cust = ok(await req('POST', '/api/customers', { name: '機密客戶', phone: '0912345678' }, adm));
  ok(await req('POST', '/api/repairs', { customerId: cust.id, customerName: cust.name, phone: '0912345678', deviceName: '泵', deviceModel: 'M1', serialNo: 'SN-SECRET-1', faultDesc: '漏水', laborFee: 800 }, adm));
  const full = ok(await req('GET', '/api/serials/trace?q=SN-SECRET-1', null, adm));
  assert.equal(full.repairs[0].customerName, '機密客戶');
  assert.equal(full.repeatRepair, true);
  const role = ok(await req('POST', '/api/roles', { name: '只看庫存', perms: ['inv.view'] }, adm));
  ok(await req('POST', '/api/users', { username: 'wh1', name: '倉管', password: 'Passw0rd!x', roleId: role.id }, adm));
  const tok = ok(await req('POST', '/api/login', { username: 'wh1', password: 'Passw0rd!x' })).token;
  const lim = await req('GET', '/api/serials/trace?q=SN-SECRET-1', null, tok);
  assert.equal(lim.status, 200);
  const text = JSON.stringify(lim.json);
  assert.ok(!text.includes('機密客戶') && !text.includes('0912345678') && !text.includes('totalAmount'), text);
  // a fuzzy hit never suggests filling in a customer
  const fuzzy = ok(await req('GET', '/api/serials/trace?q=SN-SEC', null, adm));
  assert.equal(fuzzy.suggestedCustomer, null);
});
