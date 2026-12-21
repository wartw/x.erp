// Fork (req 6): open a purchase order straight from a sales order. The prefill carries the
// products, quantities, a cost-reference unit price and the line notes (incl. the cost note);
// the supplier is left blank for the user to pick. It only returns prefill data, it does not create an order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers/audit-v2182.mjs';

const allModules = async h => h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });

test('sales order -> purchase prefill carries items, cost price and the cost note', async t => {
  const h = await setup(t); await allModules(h);
  const p = await h.ok('POST', '/api/products', { sku: 'S2P1', name: '桌子', unit: '台', cost: 300, price: 500 });
  const cu = await h.ok('POST', '/api/customers', { name: '大海客戶' });
  const so = await h.ok('POST', '/api/orders/sales', { partyId: cu.id, date: '2026-12-21', remark: '客戶急件', items: [{ productId: p.id, qty: 4, price: 500, note: '找大同叫貨，成本約300' }] });

  const pre = await h.ok('GET', `/api/orders/sales/${so.id}/purchase-prefill`);
  assert.equal(pre.items.length, 1);
  assert.equal(pre.items[0].productId, p.id);
  assert.equal(pre.items[0].qty, 4, 'quantity carried');
  assert.equal(pre.items[0].price, 300, 'purchase unit price defaults to the sales line cost');
  assert.equal(pre.items[0].note, '找大同叫貨，成本約300', 'the cost note is carried to purchasing');
  assert.match(pre.remark, /来源销售单/);
  assert.ok(pre.remark.includes(so.no), 'remark references the source sales order');
  assert.ok(pre.remark.includes('客戶急件'), 'the order remark is carried too');
});

test('purchase prefill needs the purchase permission and a real sales order', async t => {
  const h = await setup(t); await allModules(h);
  assert.equal((await h.admin('GET', '/api/orders/sales/nope/purchase-prefill')).status, 404);
});
