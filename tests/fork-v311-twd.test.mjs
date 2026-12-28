// fork: v3.1.1 features checked with a Taiwan database in whole New Taiwan dollars.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { freePort } from './helpers/open-api.mjs';
const HTML = fs.readFileSync(new URL('../src/index.html', import.meta.url), 'utf8'), SERVER = fileURLToPath(new URL('../src/server.js', import.meta.url));
const XLSX = createRequire(import.meta.url)('../src/vendor/xlsx.full.min.js');
const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
async function start(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-311-')), port = await freePort();
  const c = spawn(process.execPath, [SERVER, '--data', dir, '--port', String(port), '--host', '127.0.0.1', '--data-locale', 'zh-TW', '--base-currency', 'TWD'], { env: { ...process.env, XERP_NO_DEMO: '1', XERP_ADMIN_PASSWORD: 'Test-pass-123' }, stdio: 'ignore' });
  t.after(async () => { await new Promise(r => { c.once('exit', r); c.kill(); }); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 150; i++) { try { if ((await fetch(base + '/api/ping')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  const { token } = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Test-pass-123' }) })).json();
  const raw = async (m, u, b, as = token) => { const r = await fetch(base + u, { method: m, headers: { authorization: 'Bearer ' + as, 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
  const ok = async (m, u, b) => { const r = await raw(m, u, b); assert.equal(r.status, 200, `${u} ${JSON.stringify(r.body)}`); return r.body; };
  await ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'purchase', 'finance', 'parties', 'expenses', 'agri'], docApprove: { in: false, out: false }, currency: { base: 'TWD', sales: 'TWD', rates: {} } });
  const data = (await ok('GET', '/api/data')).data;
  const role = await ok('POST', '/api/roles', { name: '覆核', perms: ['grain.approve', 'grain.create', 'grain.pay', 'inv.in', 'inv.out', 'inv.view', 'finance'] });
  await ok('POST', '/api/users', { username: 'approver', name: '覆核人', password: 'Test-pass-123', roleId: role.id });
  const second = (await raw('POST', '/api/login', { username: 'approver', password: 'Test-pass-123' })).body.token;
  return { ok, raw, second, wh: data.warehouses[0].id, acct: data.accounts[0].id, data: async () => (await ok('GET', '/api/data')).data };
}
test('advance offset is split in whole dollars and each category keeps its total', async t => {
  const s = await start(t);
  const adv = await s.ok('POST', '/api/advances', { applicant: '管理员', date: day, amount: 1000, purpose: '備用金' });
  await s.ok('POST', `/api/advances/${adv.id}/approve`, {}); await s.ok('POST', `/api/advances/${adv.id}/pay`, { date: day, account: s.acct });
  const lines = [['甲類', 101], ['乙類', 101], ['丙類', 98]].map(([category, amount]) => ({ category, amount, note: '' }));
  const e = await s.ok('POST', '/api/expenses', { applicant: '管理员', date: day, reason: '拆分', lines, advanceId: adv.id, advanceOffset: 100 });
  await s.ok('POST', `/api/expenses/${e.id}/approve`, {}); await s.ok('POST', `/api/expenses/${e.id}/pay`, { date: day, account: s.acct });
  const rows = (await s.data()).finance.filter(f => f.ref === e.no), sum = r => r.reduce((a, x) => a + x.amount, 0);
  assert.ok(rows.every(r => Number.isInteger(r.amount)), JSON.stringify(rows.map(r => r.amount)));
  assert.equal(sum(rows.filter(r => r.nonCash)), 100); assert.equal(sum(rows.filter(r => !r.nonCash)), 200);
  for (const l of lines) assert.equal(sum(rows.filter(r => r.category === l.category)), l.amount);
  assert.ok(rows.some(r => /備用金/.test(r.note)));
  // A draft keeps built-in category names in the stored form.
  const d = await s.ok('POST', '/api/expenses', { draft: true, date: day, lines: [{ category: '交通費', amount: 0, note: 'x' }] });
  assert.equal(d.lines[0].category, '交通费'); assert.equal(d.status, '草稿');
});
test('grain: scale surplus and manual round-off notes are Traditional, with the base currency sign', async t => {
  const s = await start(t);
  const p = await s.ok('POST', '/api/products', { sku: 'G1', name: '黃豆', unit: '公斤', dec: true, cost: 20, price: 30, stock: 5000, wh: s.wh });
  const out = await s.ok('POST', '/api/graindocs', { dir: 'out', date: day, farmerName: '測試糧行', productId: p.id, wh: s.wh, weightUnit: '公斤', grainType: 'dry', grossWeight: 1000, tareWeight: 0, moisture: 14, stdMoisture: 14, impurity: 0, unitPrice: 30 });
  const ap = await s.raw('POST', `/api/graindocs/${out.id}/approval`, { version: out.version, action: 'approve', idempotencyKey: 'approve-grain-1' }, s.second); assert.equal(ap.status, 200, JSON.stringify(ap.body));
  const doc = (await s.data()).grainDocs.find(x => x.id === out.id), due = doc.unpaid ?? doc.totalAmount;
  const no = await s.raw('POST', `/api/graindocs/${out.id}/pay`, { amount: due - 20, roundOff: 20, roundMode: 'manual', account: s.acct, date: day });
  assert.equal(no.status, 400); assert.match(no.body.error, /NT\$1 /); assert.doesNotMatch(no.body.error, /¥/);
  await s.ok('POST', `/api/graindocs/${out.id}/pay`, { amount: due - 20, roundOff: 20, roundMode: 'manual', roundOffReason: '老客戶', account: s.acct, date: day });
  const f = (await s.data()).finance.find(x => x.ref === out.no);
  assert.match(f.note, /^售糧收款 .*協商尾款去零頭 NT\$20/); assert.doesNotMatch(f.note, /[粮协¥]/);
  const body = { outDocId: out.id, date: day, wh: s.wh, grossWeight: 1010, tareWeight: 0, reason: '退回' };
  assert.equal((await s.raw('POST', '/api/grain-returns', body)).status, 409);
  const ret = await s.ok('POST', '/api/grain-returns', { ...body, allowScaleDiff: true, scaleDiffReason: '複磅' });
  await s.ok('POST', `/api/grain-returns/${ret.id}/approve`, {});
  const sd = (await s.data()).stockDocs.find(x => x.dir === 'in' && x.items.some(i => /複磅/.test(i.note || '')));
  assert.ok(sd); assert.equal(sd.items.find(i => /複磅/.test(i.note)).price, 0);
  const text = sd.remark + sd.items.map(i => i.note).join(''); assert.match(text, /磅差溢餘/); assert.doesNotMatch(text, /[过复杂损单库关联账虚]/, text);
});
test('product import: Traditional headers keep leading zeros, and the target warehouse is checked first', async t => {
  const s = await start(t);
  const w2 = await s.ok('POST', '/api/warehouses', { name: '二號倉' });
  const rows = [{ sku: '000123', name: '螺絲', stock: 10, cost: 1, wh: '二號倉' }, { sku: 'B2', name: '螺帽', stock: 5, cost: 1 }];
  const pv = await s.ok('POST', '/api/products/import/preview', { rows });
  assert.equal(pv.canConfirm, true); assert.deepEqual(pv.rows.map(r => r.whName), ['二號倉', '主倉庫']);
  assert.equal((await s.data()).products.length, 0);
  await s.ok('POST', '/api/products/import', { rows });
  const ps = (await s.data()).products; assert.equal(ps.find(p => p.sku === '000123').wh[w2.id], 10);
  assert.ok((await s.data()).stockLogs.every(l => !/导入/.test(JSON.stringify(l))));
  assert.equal((await s.raw('POST', '/api/products/import', { rows: [{ sku: 'C', name: 'c', wh: '沒有這倉' }] })).status, 400);
  const src = HTML.slice(HTML.indexOf('const IMPORT_COLS ='), HTML.indexOf('function importOpen()'));
  const ctx = vm.createContext({ XLSX, customDefs: () => [], uiDefault: x => ({ '商品编码': '商品編碼', '条码': '條碼' })[x] || x });
  vm.runInContext(src, ctx);
  const ws = XLSX.utils.aoa_to_sheet([['商品編碼', '商品名稱', '條碼'], [123, 'x', 456]]); ws.A2.z = '000000'; delete ws.A2.w; ws.C2.z = '00000000'; delete ws.C2.w;
  XLSX.SSF && (ws.A2.w = XLSX.SSF.format('000000', 123), ws.C2.w = XLSX.SSF.format('00000000', 456));
  const aoa = ctx.sheetToAoaPreserveCodes(XLSX, ws); assert.equal(aoa[1][0], '000123'); assert.equal(aoa[1][2], '00000456');
});
