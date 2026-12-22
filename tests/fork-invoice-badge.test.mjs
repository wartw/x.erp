// Fork (ported from upstream #97, order-detail part only): orders carry an invoiceSummary so the
// order detail can show a prominent "invoice issued" banner. The party-statement part of #97 is not ported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers/audit-v2182.mjs';

const allModules = async h => h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
const salesById = async (h, id) => (await h.ok('GET', '/api/data')).data.sales.find(o => o.id === id);

test('a fully-invoiced sales order gets invoiceSummary full / 已开票', async t => {
  const h = await setup(t); await allModules(h);
  const p = await h.ok('POST', '/api/products', { sku: 'IB1', name: '品項', unit: '個', cost: 60, price: 100 });
  const cu = await h.ok('POST', '/api/customers', { name: '客戶' });
  const so = await h.ok('POST', '/api/orders/sales', { partyId: cu.id, date: '2026-12-21', items: [{ productId: p.id, qty: 2, price: 100 }] });

  let o = await salesById(h, so.id);
  assert.equal(o.invoiceSummary.state, 'none', 'no invoice yet');

  await h.ok('POST', '/api/invoices', { dir: 'out', orderKind: 'sales', orderId: so.id, partyId: cu.id, amount: 200, status: '已开具', invNo: 'AB12345678', date: '2026-12-21' });
  o = await salesById(h, so.id);
  assert.equal(o.invoiceSummary.state, 'full', 'fully invoiced');
  assert.equal(o.invoiceSummary.label, '已开票');
  assert.equal(o.invoiceSummary.count, 1);
  assert.deepEqual(o.invoiceSummary.invNos, ['AB12345678']);
});

test('a partial invoice gets state partial', async t => {
  const h = await setup(t); await allModules(h);
  const p = await h.ok('POST', '/api/products', { sku: 'IB2', name: '品項', unit: '個', cost: 60, price: 100 });
  const cu = await h.ok('POST', '/api/customers', { name: '客戶' });
  const so = await h.ok('POST', '/api/orders/sales', { partyId: cu.id, date: '2026-12-21', items: [{ productId: p.id, qty: 2, price: 100 }] });
  await h.ok('POST', '/api/invoices', { dir: 'out', orderKind: 'sales', orderId: so.id, partyId: cu.id, amount: 80, status: '已开具', invNo: 'AB00000001', date: '2026-12-21' });
  const o = await salesById(h, so.id);
  assert.equal(o.invoiceSummary.state, 'partial');
  assert.equal(o.invoiceSummary.label, '部分开票');
});
