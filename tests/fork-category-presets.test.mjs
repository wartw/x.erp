// fork: category preset, legacy category merge, top-category rollup and the narrowed GCash seeding (#77, #121).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..'), HTML = fs.readFileSync(path.join(root, 'src/index.html'), 'utf8');
const boot = async (t, args = []) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-cat-')), port = 34200 + Math.floor(Math.random() * 900), base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(root, 'src/server.js'), '--data', dir, '--port', String(port), '--host', '127.0.0.1', ...args], { stdio: 'ignore', env: { ...process.env, XERP_NO_DEMO: '1' } });
  t.after(async () => { child.kill('SIGKILL'); await new Promise(r => child.exitCode == null && child.signalCode == null ? child.once('exit', r) : r()); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 9, retryDelay: 100 }); });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/ping')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  let tok = '';
  const req = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok }, body: b && JSON.stringify(b) }); const j = await r.json(); assert.equal(r.status, 200, p + JSON.stringify(j)); return j; };
  tok = (await req('POST', '/api/login', { username: 'admin', password: 'admin123' })).token;
  return { req, data: async () => { const d = await req('GET', '/api/data'); return d.data || d; } };
};
test('legacy categories merge under the preset without losing stock or cost', async t => {
  const { req, data } = await boot(t);
  assert.ok((await req('POST', '/api/categories/seed-33', {})).categories.includes('21、通用设备及配件'));
  const add = (sku, category) => req('POST', '/api/products', { sku, name: sku, unit: '台', cost: 500, price: 800, stock: 10, category });
  await add('A', '二十一、通用设备及配件/210902-减速器'); await add('B', '272304-石工工具'); await add('C', '自定义杂项');
  const dry = await req('POST', '/api/categories/migrate-legacy', { dryRun: true });
  assert.equal(dry.productCount, 2);
  assert.equal((await data()).products.find(p => p.sku === 'B').category, '272304-石工工具', 'a dry run changes nothing');
  assert.equal((await req('POST', '/api/categories/migrate-legacy', { seed33: true })).changed, 2);
  const P = Object.fromEntries((await data()).products.map(p => [p.sku, p]));
  assert.equal(P.A.category, '21、通用设备及配件/210902-减速器'); assert.equal(P.B.category, '27、工具/272304-石工工具'); assert.equal(P.C.category, '自定义杂项');
  assert.ok(P.A.stock === 10 && P.A.cost === 500);
  assert.equal((await req('POST', '/api/categories/migrate-legacy', { dryRun: true })).count, 0);
});
test('Taiwan installs get Traditional preset names and still merge both spellings', async t => {
  const { req, data } = await boot(t, ['--data-locale', 'zh-TW', '--base-currency', 'TWD']);
  const cats = (await req('POST', '/api/categories/seed-33', {})).categories;
  assert.ok(cats.includes('01、黑色金屬') && !cats.some(c => /[设备属]/.test(c)), cats.join());
  const top = cats.find(c => c.startsWith('27、'));
  await req('POST', '/api/products', { sku: 'T', name: 'T', unit: '個', category: '二十七、' + top.slice(3) + '/手錘' });
  await req('POST', '/api/categories/migrate-legacy', {});
  const d = await data();
  assert.equal(d.products.find(p => p.sku === 'T').category, top + '/手錘');
  assert.ok(!d.accounts.some(a => a.kind === 'GCash'));
});
test('GCash is seeded once, only after sales switch to PHP', async t => {
  const { req, data } = await boot(t);
  await req('PUT', '/api/settings', { modules: ['products', 'inventory', 'sales', 'purchase', 'finance'] });
  const has = async () => (await data()).accounts.filter(a => a.kind === 'GCash').length;
  assert.equal(await has(), 0);
  await req('PUT', '/api/settings', { currency: { purchase: 'CNY', sales: 'PHP', cnyToPhp: 8 } });
  assert.equal(await has(), 1);
  await req('PUT', '/api/settings', { currency: { purchase: 'CNY', sales: 'PHP', cnyToPhp: 8.1 } });
  assert.equal(await has(), 1);
});
test('top-category rollup adds up and never sums quantities of different units', () => {
  const grab = (n, k = 'function ') => { const i = HTML.indexOf(k + n); assert.ok(i > 0, n); return HTML.slice(i, k === 'const ' ? HTML.indexOf('\n', i) : HTML.indexOf('\n}\n', i) + 2); };
  const ctx = {}; vm.createContext(ctx);
  vm.runInContext(grab('topCatOf', 'const ') + '\n' + grab('composeCategoryPath') + '\n' + grab('rollupSummaryByTopCat') + '\nthis.topCatOf=topCatOf;', ctx);
  assert.equal(ctx.topCatOf('27、工具/石工/錾'), '27、工具'); assert.equal(ctx.topCatOf(''), '未分类');
  assert.equal(ctx.composeCategoryPath('27、工具', '石工', '錾'), '27、工具/石工/錾');
  const r = (category, unit, q, a) => ({ p: { category, unit }, beginQ: 0, beginA: 0, inQ: q, inA: a, outQ: 0, outA: 0, endQ: q, endA: a });
  const g = ctx.rollupSummaryByTopCat([r('工具/a', '把', 2, 10), r('工具/b', '把', 3, 20), r('油/a', '桶', 1, 5), r('油/b', 'kg', 7, 6)]);
  const T = g.find(x => x.cat === '工具'), O = g.find(x => x.cat === '油');
  assert.ok(T.endQ === 5 && T.endA === 30); assert.ok(O.endQ === null && O.endA === 11);
});
test('Shopee native sheets are accepted in the currency named by their headers', () => {
  const mainScript = HTML.slice(HTML.lastIndexOf('<script>') + 8, HTML.lastIndexOf('</script>'));
  // P0-3: Test ecommercePreset + ecommerceCheckAmounts with USD Shopee native sheet!
  const pStart = mainScript.indexOf('function ecommerceUnsafeStatus');
  const pEnd = mainScript.indexOf('function ecommerceMappedRows');
  assert.ok(pStart > 0 && pEnd > pStart);
  const ctx = {
    ecommerceSchema: () => ({ head: ['外部订单号', '订单状态', '商家SKU', '数量'], optional: ['币种', '明细标识', '售后状态', '图片链接'] }),
    ecommerceImageHeader: () => false,
  };
  vm.runInNewContext(mainScript.slice(pStart, pEnd), ctx);

  const usdHeader = [
    'Order ID', 'Order Status', 'Order Paid Time', 'Return / Refund Status', 'Returned quantity',
    'SKU Reference No.', 'Product Name', 'Variation Name', 'Quantity', 'Original Price',
    'Total Discount(USD)', 'Product Subtotal', "Products' Price Paid by Buyer (USD)",
    'Buyer Paid Shipping Fee', 'Grand Total', 'Receiver Name', 'Phone Number', 'Delivery Address',
    'Province', 'City', 'District', 'Remark from buyer', 'Note',
  ];
  const usdRow = [
    'ORD-USD-1', 'To ship', '2026-12-20 10:00', 'No return', '0',
    'SKU-1', 'Widget', 'Blue', '2', '50.00',
    '10.00', '90.00', '90.00',
    '5.00', '95.00', 'John Doe', '1234567890', '123 Main St',
    'CA', 'LA', 'Downtown', '', '',
  ];
  const preset = ctx.ecommercePreset([usdHeader, usdRow], 'shopee');
  assert.ok(preset);
  assert.equal(preset.blocked.length, 0, `USD Shopee preset should not be blocked: ${JSON.stringify(preset.blocked)}`);
  const out = { _row: 2, '数量': 2 };
  assert.doesNotThrow(() => ctx.ecommerceCheckAmounts(usdRow, usdHeader, out, true));
  assert.equal(out['币种'], 'USD');
});
