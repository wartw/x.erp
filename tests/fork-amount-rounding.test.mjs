// Fork: amounts of currencies settled in whole units (TWD) are rounded; each order chooses
// half away from zero (default) or rounding up for its line amounts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const FX = require('../src/currency.js'), money = require('../src/tax-money.js');

test('places and rounding per currency', () => {
  assert.equal(FX.places('TWD'), 0); assert.equal(FX.places('JPY'), 0); assert.equal(FX.places('USD'), 2); assert.equal(FX.places('CNY'), 2);
  assert.equal(FX.roundCents(12350, 'TWD'), 12400); assert.equal(FX.roundCents(12349, 'TWD'), 12300); assert.equal(FX.roundCents(-150, 'TWD'), -200);
  assert.equal(FX.roundCents(12345, 'USD'), 12345);
  assert.equal(money.toStep(10001, 100, 'up'), 10100); assert.equal(money.toStep(10000, 100, 'up'), 10000); assert.equal(money.toStep(10049, 100), 10000);
  const s = { currency: FX.clean({ base: 'TWD', sales: 'TWD', rates: { USD: '31.49' } }) };
  assert.equal(FX.convert(50, 'USD', 'TWD', s), 1575, 'US$50 x 31.49 = 1,574.5 -> NT$1,575');
  assert.equal(FX.convert(1000, 'TWD', 'USD', s), 31.76, 'USD keeps cents');
  const p = money.parts(10000, 500, false, 'normal', 100);
  assert.deepEqual([p.netCents, p.taxCents], [9500, 500], 'NT$100 incl. 5%: net 95, tax 5');
  assert.deepEqual(money.splitStep(1000, [1, 1, 1], 100), [400, 300, 300], 'discount split in whole units');
});

test('TWD orders: whole-unit amounts, rounding half or up chosen per order; CNY unchanged', async t => {
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start('server', { env: { XERP_BASE_CURRENCY: 'TWD' } }); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  const c = await h.ok('POST', '/api/customers', { name: '尾數客戶' });
  const p = await h.ok('POST', '/api/products', { sku: 'RD-1', name: '散裝品', unit: '個', stock: 100, cost: 10, price: 33.35 });
  const d = (await h.ok('GET', '/api/data')).data, wh = d.warehouses[0].id, acct = d.accounts[0].id;
  const total = async id => { const o = (await h.ok('GET', '/api/data')).data.sales.find(x => x.id === id); return o; };
  const item = { productId: p.id, qty: 3, price: 33.35 };   // 100.05

  const a = await h.ok('POST', '/api/orders/sales', { partyId: c.id, warehouseId: wh, date: '2026-12-01', taxMode: 'legacy', items: [item] });
  assert.equal(a.amountStep, 100); assert.equal(a.amountRound, 'half');
  const b = await h.ok('POST', '/api/orders/sales', { partyId: c.id, warehouseId: wh, date: '2026-12-01', taxMode: 'legacy', amountRound: 'up', items: [item], discount: 10.4, shippingFee: 60.6 });
  assert.equal(b.amountRound, 'up'); assert.equal(b.discount, 10); assert.equal(b.shippingFee, 61);

  const t1 = await h.ok('POST', '/api/orders/sales', { partyId: c.id, warehouseId: wh, date: '2026-12-01', taxMode: 'inclusive', items: [{ ...item, taxRate: 5 }] });
  assert.equal(t1.taxSummary.grossCents, 10000); assert.equal(t1.taxSummary.netCents, 9500); assert.equal(t1.taxSummary.taxCents, 500);
  const t2 = await h.ok('POST', '/api/orders/sales', { partyId: c.id, warehouseId: wh, date: '2026-12-01', taxMode: 'inclusive', amountRound: 'up', items: [{ ...item, taxRate: 5 }] });
  assert.equal(t2.taxSummary.grossCents, 10100, 'rounded up to NT$101');
  assert.equal(t2.taxSummary.taxCents % 100, 0);

  // Payments: a decimal amount is rounded to whole NT$; the order is settled exactly.
  const r = await h.ok('POST', `/api/orders/sales/${a.id}/pay`, { amount: 99.6, account: acct, date: '2026-12-02' });
  assert.equal(r.received, 100);
  const f = await h.ok('POST', '/api/finance', { type: 'expense', category: '办公费', amount: 150.5, account: acct, date: '2026-12-01' });
  assert.equal(f.amount, 151);
  // Editing keeps the order's rounding choice.
  const b2 = await h.ok('PUT', `/api/orders/sales/${b.id}`, { partyId: c.id, warehouseId: wh, date: '2026-12-01', taxMode: 'legacy', items: [item], discount: 0, shippingFee: 0 });
  assert.equal(b2.amountRound, 'up');
  assert.equal((await total(b.id)).items.length, 1);
});

test('without a whole-unit currency nothing changes (upstream CNY)', async t => {
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start(); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  const c = await h.ok('POST', '/api/customers', { name: '客户' });
  const p = await h.ok('POST', '/api/products', { sku: 'RD-2', name: '品', unit: '个', stock: 10, cost: 1, price: 33.35 });
  const wh = (await h.ok('GET', '/api/data')).data.warehouses[0].id;
  const o = await h.ok('POST', '/api/orders/sales', { partyId: c.id, warehouseId: wh, date: '2026-12-01', taxMode: 'legacy', amountRound: 'up', items: [{ productId: p.id, qty: 3, price: 33.35 }] });
  assert.equal(o.amountStep, undefined); assert.equal(o.amountRound, undefined);
});
