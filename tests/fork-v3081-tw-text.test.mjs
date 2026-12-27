// fork: built-in words that used to reach a Taiwan database, dropdown or exported file in Simplified.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
const HTML = fs.readFileSync(new URL('../src/index.html', import.meta.url), 'utf8'), SERVER = fileURLToPath(new URL('../src/server.js', import.meta.url));
const cut = (a, b) => { const i = HTML.indexOf(a); assert.ok(i > 0, a); return HTML.slice(i, HTML.indexOf(b, i)); };
async function run(dir, port, fn) {
  const c = spawn(process.execPath, [SERVER, '--data', dir, '--port', String(port), '--host', '127.0.0.1', '--data-locale', 'zh-TW', '--base-currency', 'TWD'], { env: { ...process.env, XERP_NO_DEMO: '1', XERP_ADMIN_PASSWORD: 'Test-pass-123' }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 150; i++) { try { if ((await fetch(base + '/api/ping')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
    const { token } = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Test-pass-123' }) })).json();
    const raw = (m, u, b) => fetch(base + u, { method: m, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: b && JSON.stringify(b) });
    const ok = async (m, u, b) => { const r = await raw(m, u, b), d = await r.json(); assert.ok(r.ok, `${u} ${JSON.stringify(d)}`); return d; };
    await ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'purchase', 'finance', 'parties', 'hr'], currency: { base: 'TWD', sales: 'TWD', rates: {} } });
    return await fn(ok, raw);
  } finally { await new Promise(r => { c.once('exit', r); c.kill(); }); }
}
test('department names, categories and customer levels are unified once, with a backup', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-tw-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const port = 39000 + process.pid % 900;
  await run(dir, port, async ok => {
    assert.deepEqual((await ok('GET', '/api/return-reasons')).map(r => r.name), ['品質問題', '錯發錯購', '運輸損壞', '其他']);
    const c = await ok('POST', '/api/customers', { name: 'C', level: 'A級' });
    assert.equal(c.level, 'A级', 'the level is the one price rules compare');
    await ok('POST', '/api/import/parties', { type: 'customers', rows: [{ name: 'D', level: 'B級' }] });
    assert.equal((await ok('GET', '/api/data')).data.customers.find(x => x.name === 'D').level, 'B级', 'imported levels too');
    const f = b => ok('POST', '/api/finance', { type: 'expense', amount: 10, date: '2026-12-20', ...b });
    assert.equal((await f({ category: '工資' })).category, '工资'); assert.equal((await f({ category: '行銷推廣' })).category, '营销推广');
    assert.equal((await f({ category: '停車費' })).category, '停車費', 'own categories stay as typed');
  });
  const db = new DatabaseSync(path.join(dir, 'erp.db')), put = db.prepare('INSERT INTO docs(col,id,data) VALUES(?,?,?)');
  put.run('employees', 'e1', JSON.stringify({ id: 'e1', name: '甲', dept: '销售部', status: '在职' })); put.run('employees', 'e2', JSON.stringify({ id: 'e2', name: '乙', dept: '銷售部', status: '在职' })); put.run('employees', 'e3', JSON.stringify({ id: 'e3', name: '丙', dept: '业务部', status: '在职' }));
  put.run('stockDocs', 'sd9', JSON.stringify({ id: 'sd9', no: 'CK9', useDept: '仓储部', items: [], status: '已作废' }));
  put.run('finance', 'f8', JSON.stringify({ id: 'f8', type: 'income', category: '銷售收款', amount: 5, date: '2026-12-20', method: '现金' }));
  put.run('customers', 'cA', JSON.stringify({ id: 'cA', name: '等級客戶', level: 'A級' })); put.run('products', 'pA', JSON.stringify({ id: 'pA', name: '等級商品', unit: '個', cost: 100, price: 200, stock: 0 }));
  put.run('priceRules', 'rA', JSON.stringify({ id: 'rA', productId: 'pA', level: 'A級', minQty: 0, mode: 'markup', percent: 10, enabled: true, version: 1 }));
  put.run('finance', 'f9', JSON.stringify({ id: 'f9', type: 'expense', category: '營銷推廣', amount: 5, date: '2026-12-20', method: '现金' }));
  const s = JSON.parse(db.prepare("SELECT value FROM meta WHERE key='settings'").get().value); s.departments = ['销售部', '銷售部', '业务部']; s.expenseFlow = { deptHeads: { 销售部: ['admin'] } };
  db.prepare("UPDATE meta SET value=? WHERE key='settings'").run(JSON.stringify(s)); db.prepare("DELETE FROM meta WHERE key='deptNames'").run(); db.close();
  await run(dir, port, async ok => {
    const { data, settings } = await ok('GET', '/api/data');
    assert.deepEqual(Object.fromEntries(data.employees.map(e => [e.id, e.dept])), { e1: '銷售部', e2: '銷售部', e3: '业务部' }, 'typed names stay');
    assert.deepEqual(settings.departments, ['銷售部', '业务部']); assert.deepEqual(settings.expenseFlow.deptHeads, { 銷售部: ['admin'] });
    assert.equal(data.stockDocs.find(o => o.id === 'sd9').useDept, '倉儲部');
    assert.equal(data.finance.find(f => f.id === 'f8').category, '銷售收款', 'a manual entry does not become a document entry');
    assert.equal(data.customers.find(c => c.id === 'cA').level, 'A级');
    const q = await ok('POST', '/api/price-quote', { productId: 'pA', customerId: 'cA', qty: 1, unit: '個' }); assert.equal(q.price, 110, 'a price rule typed as shown still applies ' + JSON.stringify(q));
    const n = await ok('POST', '/api/price-rules', { productId: 'pA', level: 'B級', minQty: 0, mode: 'markup', percent: 20, idempotencyKey: 'k'.repeat(20) }); assert.equal(n.level, 'B级');
    assert.equal(data.finance.find(f => f.id === 'f9').category, '营销推广');
  });
  assert.equal(fs.readdirSync(path.join(dir, 'backups')).filter(f => f.startsWith('pre-dept-names-')).length, 1);
});
test('unifying the wording does not reopen ledger vouchers, and an older backup is unified on restore', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-tw-')), port = 37000 + process.pid % 900; t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let k = 0, book, before, old; const key = () => 'ledger-key-000000-' + (++k);
  const list = async ok => (await ok('GET', `/api/accounting/books/${book.id}/vouchers`)).map(v => [v.id, v.status, v.lines.map(l => [l.subjectCode, l.debitCents, l.creditCents])]).sort();
  const gen = ok => ok('POST', `/api/accounting/books/${book.id}/generate`, { idempotencyKey: key() });
  await run(dir, port, async ok => {
    book = await ok('POST', '/api/accounting/books', { idempotencyKey: key(), code: 'M1', name: '主帳', startDate: '2026-12-01', independentReview: false });
    await ok('POST', `/api/accounting/books/${book.id}/periods`, { idempotencyKey: key(), start: '2026-12-01', end: '2026-12-31' });
    book = await ok('PUT', `/api/accounting/books/${book.id}`, { idempotencyKey: key(), version: book.version, categoryMap: { 工資: '6001' } });
  });
  // The state an earlier version left behind: Traditional categories, and events hashed with them.
  const db = new DatabaseSync(path.join(dir, 'erp.db')), put = db.prepare('INSERT INTO docs(col,id,data) VALUES(?,?,?)');
  put.run('finance', 'f1', JSON.stringify({ id: 'f1', type: 'expense', category: '工資', amount: 100, date: '2026-12-20', method: '现金', account: 'cash' })); put.run('employees', 'e1', JSON.stringify({ id: 'e1', name: '甲', dept: '销售部', status: '在职' })); db.close();
  await run(dir, port, async ok => {  // already unified once, so this start leaves the rows alone
    assert.equal((await gen(ok)).created, 1); const v = (await ok('GET', `/api/accounting/books/${book.id}/vouchers`))[0];
    assert.ok(v.lines.some(l => l.subjectCode === '6001'), JSON.stringify(v.lines));
    await ok('POST', `/api/accounting/vouchers/${v.id}/actions/approve`, { idempotencyKey: key(), version: v.version });
    before = await list(ok); old = await ok('GET', '/api/backup');
  });
  const again = new DatabaseSync(path.join(dir, 'erp.db')); again.prepare("DELETE FROM meta WHERE key='deptNames'").run(); again.close();
  await run(dir, port, async ok => {
    assert.equal((await ok('GET', '/api/data')).data.finance[0].category, '工资');
    assert.equal((await gen(ok)).created, 0); assert.deepEqual(await list(ok), before, 'the approved voucher stays');
    await ok('POST', '/api/finance', { type: 'expense', category: '工資', amount: 7, date: '2026-12-21', method: '现金' }); await gen(ok);
    assert.ok((await ok('GET', `/api/accounting/books/${book.id}/vouchers`)).some(v => v.lines.some(l => l.subjectCode === '6001' && l.debitCents === 700)), 'the category mapping still applies');
    await ok('POST', '/api/restore', old); const { data } = await ok('GET', '/api/data');
    assert.equal(data.finance[0].category, '工资'); assert.equal(data.employees.find(e => e.id === 'e1').dept, '銷售部');
    assert.equal((await gen(ok)).created, 0); assert.deepEqual(await list(ok), before);
  });
});
test('Excel files with pictures are written in Traditional', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-tw-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await run(dir, 39900 + process.pid % 90, async (ok, raw) => {
    const s = await ok('POST', '/api/suppliers', { name: '支持行' }), p = await ok('POST', '/api/products', { name: '螺絲', unit: '個', cost: 5, price: 9 });
    const o = await ok('POST', '/api/orders/purchase', { partyId: s.id, date: '2026-12-20', items: [{ productId: p.id, qty: 2, price: 5 }] });
    const a = await (await raw('GET', '/api/products/export-with-images?format=xls')).text(), b = await (await raw('GET', `/api/orders/purchase/${o.id}/export-with-images?format=xls`)).text();
    for (const w of ['商品目錄（帶產品圖）', '匯出日期', '預設儲位']) assert.ok(a.includes(w), w);
    for (const w of ['採購單（帶產品圖）', '供應商：支持行', '單價']) assert.ok(b.includes(w), w);
    assert.doesNotMatch(a + b, /[导单产编颜库备数额员预计]/);
  });
});
test('daily notices go out in Traditional and keep product names', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-tw-')), got = []; t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const hook = http.createServer((q, r) => { let b = ''; q.on('data', x => { b += x; }).on('end', () => { got.push(JSON.parse(b)); r.end('{}'); }); });
  await new Promise(r => hook.listen(0, '127.0.0.1', r)); t.after(() => hook.close());
  await run(dir, 38100 + process.pid % 800, async ok => {
    await ok('POST', '/api/products', { name: '信息展示架', unit: '個', cost: 5, price: 9, safety: 5 });
    const { text } = await ok('GET', '/api/settings/notify/preview');
    for (const w of ['經營提醒', '庫存不足', '信息展示架']) assert.ok(text.includes(w), w + '\n' + text);
    await ok('PUT', '/api/settings/notify', { enabled: true, time: '08:30', webhook: { enabled: true, url: `http://127.0.0.1:${hook.address().port}/x` } });
    await ok('POST', '/api/settings/notify/test', {});
    assert.equal(got.length, 1); assert.ok(got[0].text.includes('測試') && got[0].text.includes('信息展示架'), JSON.stringify(got)); assert.match(got[0].title, /經營提醒/);
  });
});
test('dropdowns and exports show built-in words translated and keep what users typed', () => {
  const words = { 工资: '工資', A级: 'A級', 已发货: '已發貨', 办公用品: '辦公用品' }, uiDefault = v => words[v] || v;
  const ctx = vm.createContext({ uiDefault, refreshI18nBusiness() {}, XerpI18n: { getLanguage: () => 'zh-TW' }, db: { products: [{ category: '办公用品', unit: '個' }], employees: [], suppliers: [] }, esc: x => x });
  vm.runInContext(cut('const enumStored =', 'const uiDefault') + cut('function exportCells(', 'function exportCSV(') + ';globalThis.enumStored=enumStored;', ctx);
  assert.deepEqual([...ctx.exportCells([['已发货', '办公用品', 5]])[0]], ['已發貨', '办公用品', 5]);
  assert.deepEqual(['工資', '工资', '停車費', ''].map(v => ctx.enumStored(['工资'], v)), ['工资', '工资', '停車費', '']);
  const tw = vm.runInNewContext(cut('const UNITS_TW =', '\n') + cut('const DEPTS_TW =', '\n') + '[UNITS_TW, DEPTS_TW].flat().join("")');
  assert.doesNotMatch(tw, /[个张销购储财术]/);
  assert.match(HTML, /if \(!\$\('#sAddr'\)\) return;/, 'a delayed quote does not read a closed form');
});
