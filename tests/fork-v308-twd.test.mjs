// fork: features ported from upstream v3.0.8, checked in Taiwan mode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import { start } from './helpers/open-api.mjs';
import { installCurrencyUI } from './helpers/currency-ui.mjs';
const HTML = fs.readFileSync(new URL('../src/index.html', import.meta.url), 'utf8'), D = '2026-12-20', key = () => crypto.randomUUID();
const boot = async t => { const h = await start('server', { env: { XERP_BASE_CURRENCY: 'TWD', XERP_DATA_LOCALE: 'zh-TW' } }); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'purchase', 'finance', 'parties'], currency: { base: 'TWD', sales: 'TWD', rates: { USD: 30 } }, docApprove: { in: false, out: false }, orderApprove: { purchase: false, sales: false } });
  return { h, data: async () => (await h.ok('GET', '/api/data')).data }; };
test('documents with products not on file: Traditional wording, new products in Taiwan units', async t => {
  const { h, data } = await boot(t);
  await h.ok('POST', '/api/suppliers', { name: '大同' }); const old = await h.ok('POST', '/api/products', { sku: 'A1', name: '螺絲', unit: '個', cost: 5, supplierPrice: 4 });
  const rows = [{ doc: '1', date: D, dir: '採購', party: '大同', sku: 'A1', qty: 3 }, { doc: '1', sku: 'N1', name: '墊片', qty: 10, price: 2, freight: 7 }, { doc: '2', date: D, dir: '入庫', type: '採購入庫', sku: 'N1', name: '墊片', qty: 1, price: 2 }];
  const pv = await h.ok('POST', '/api/stockdocs/import/preview', { rows });
  assert.deepEqual([pv.summary.matched, pv.summary.missing, pv.summary.error, pv.summary.newProductCount], [1, 2, 0, 1], JSON.stringify(pv.rows.map(r => r.errs)));
  assert.equal((await h.admin('POST', '/api/stockdocs/import', { rows, idempotencyKey: key() })).status, 400, 'not without the tick');
  await h.ok('POST', '/api/stockdocs/import', { rows, autoCreateMissing: true, idempotencyKey: key() });
  const d = await data(), n = d.products.find(p => p.sku === 'N1'), po = d.purchases[0];
  assert.deepEqual([n.unit, n.remark], ['個', '匯入自動新增']);
  assert.deepEqual([po.items[0].productId, po.items[0].price, po.landedCost, po.taxSummary?.grossCents ?? null], [old.id, 4, 7, 3900]);
  const no = await h.ok('POST', '/api/stockdocs/import/preview', { rows: [{ doc: '3', date: D, dir: '出庫', sku: 'ZZ', name: '新', qty: 1 }] }); assert.equal(no.summary.error, 1, 'nothing new on a sale or an outgoing document');
});
test('a statement counts a payment in another currency at what it settled', async t => {
  const { h, data } = await boot(t);
  const c = await h.ok('POST', '/api/customers', { name: 'C' }), p = await h.ok('POST', '/api/products', { name: 'P', unit: '個', cost: 5, price: 100 });
  await h.ok('POST', '/api/stockdocs', { dir: 'in', type: '其他入库', date: D, items: [{ productId: p.id, qty: 9, price: 5 }] });
  const o = await h.ok('POST', '/api/orders/sales', { partyId: c.id, date: D, items: [{ productId: p.id, qty: 5, price: 100 }] });
  await h.ok('POST', `/api/orders/sales/${o.id}/ship`, {});
  await h.ok('POST', `/api/orders/sales/${o.id}/pay`, { amount: 300, date: D, payCurrency: 'USD', payAmount: 10, payRate: 30, payKey: key() });
  const all = await h.ok('GET', '/api/data'), db = { ...(await data()), settings: all.settings };
  assert.deepEqual(db.finance.filter(f => f.ref === o.no).map(f => [f.amount, f.currency, f.orderAmount]), [[10, 'USD', 300]]);
  const ctx = vm.createContext({ db, ui: {}, ORD: { sales: { db: 'sales', partyKey: 'customerId', doc: 's', payWord: 'p' }, salesReturn: { db: 'salesReturns', partyKey: 'customerId', doc: 'r' }, purchase: { db: 'purchases', partyKey: 'supplierId' }, purchaseReturn: { db: 'purchaseReturns', partyKey: 'supplierId' } },
    sum: (a, f) => a.reduce((s, x) => s + (f(x) || 0), 0), orderTotal: x => x.items.reduce((s, i) => s + i.qty * i.price, 0), prodOf: () => p, lineQty: i => i.qty, linePrice: i => i.price, lineUnit: () => '', saleItem: i => i, normPartyName: () => '', can: k => k === 'sales', acctName: () => '', ppAllocs: () => [], repairBilled: () => true });
  installCurrencyUI(ctx); const i = HTML.indexOf('function statementIdentity('); vm.runInContext(HTML.slice(i, HTML.indexOf('function buildFilteredStatement(', i)), ctx);
  const acc = vm.runInContext(`statementData('C', '${D}', '${D}', 'sale', 'order', 'all')`, ctx).acc;
  assert.deepEqual([...acc].map(a => [a.currency, a.close]), [['TWD', 200]]);
});
