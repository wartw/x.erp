// fork: overdue recurring todos roll forward outside of reads, and attachment summaries respect record visibility.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..');
const boot = async (dir, port) => {
  const child = spawn(process.execPath, [path.join(root, 'src/server.js'), '--data', dir, '--port', String(port), '--host', '127.0.0.1'], { stdio: 'ignore', env: { ...process.env, XERP_NO_DEMO: '1', XERP_DOC_CACHE_STRICT: '1' } });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/ping')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  const req = async (m, p, b, tok) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: b && JSON.stringify(b) }); const j = await r.json(); assert.equal(r.status, 200, p + JSON.stringify(j)); return j; };
  return { child, req, stop: () => new Promise(r => { child.on('exit', r); child.kill(); }) };
};
test('an overdue recurring todo gets exactly one future occurrence and keeps its month-end anchor', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-todo-')), port = 35200 + Math.floor(Math.random() * 500);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let s = await boot(dir, port); t.after(() => s.child.kill());
  let tok = (await s.req('POST', '/api/login', { username: 'admin', password: 'admin123' })).token;
  await s.req('POST', '/api/todos', { title: '週盤點', dueDate: '2025-01-06', repeatType: 'weekly' }, tok);
  const m = await s.req('POST', '/api/todos', { title: '月底', dueDate: '2027-01-31', repeatType: 'monthly' }, tok);
  const feb = (await s.req('PUT', '/api/todos/' + m.id, { done: true }, tok)).spawnedTodo;
  assert.equal(feb.dueDate, '2027-02-28');
  assert.equal((await s.req('PUT', '/api/todos/' + feb.id, { done: true }, tok)).spawnedTodo.dueDate, '2027-03-31', 'returns to the 31st after February');
  await s.stop(); s = await boot(dir, port + 1); // the roll runs at startup and every ten minutes
  tok = (await s.req('POST', '/api/login', { username: 'admin', password: 'admin123' })).token;
  const read = async () => { const d = await s.req('GET', '/api/data', null, tok); return (d.data || d).todos.filter(x => x.title === '週盤點'); };
  const rows = await read(), today = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  assert.equal(rows.length, 2);
  const next = rows.find(x => x.dueDate !== '2025-01-06');
  assert.ok(next && next.dueDate >= today && !next.nextSpawnedId);
  assert.equal(new Date(next.dueDate).getUTCDay(), 1, 'still a Monday');
  assert.equal((await read()).length, 2);
});
test('attachment names reach only accounts that can see the record', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-att-')), port = 35800 + Math.floor(Math.random() * 300);
  const s = await boot(dir, port); t.after(() => { s.child.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  const tok = (await s.req('POST', '/api/login', { username: 'admin', password: 'admin123' })).token;
  await s.req('PUT', '/api/settings', { modules: ['dashboard', 'products', 'inventory', 'purchase', 'sales', 'parties', 'finance'] }, tok);
  const sup = await s.req('POST', '/api/suppliers', { name: '廠商' }, tok), p = await s.req('POST', '/api/products', { sku: 'A', name: '品', unit: '个', cost: 1, price: 2 }, tok);
  const po = await s.req('POST', '/api/orders/purchase', { partyId: sup.id, date: '2026-12-01', items: [{ productId: p.id, qty: 1, price: 1 }] }, tok);
  await s.req('POST', '/api/document-files/purchases/' + po.id, { idempotencyKey: 'attach-key-1', files: [{ name: '機密報價.pdf', data: 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 test').toString('base64') }] }, tok);
  const files = async k => { const d = await s.req('GET', '/api/data', null, k); return (d.data || d).documentFiles || []; };
  assert.equal((await files(tok))[0].recordId, po.id);
  const role = await s.req('POST', '/api/roles', { name: '業務', perms: ['sales'] }, tok);
  await s.req('POST', '/api/users', { username: 's1', name: '業務', password: 'Passw0rd!x', roleId: role.id }, tok);
  const st = (await s.req('POST', '/api/login', { username: 's1', password: 'Passw0rd!x' })).token;
  assert.deepEqual(await files(st), []);
});
