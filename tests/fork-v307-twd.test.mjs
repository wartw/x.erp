// fork: features ported from upstream v3.0.7, checked in Taiwan mode: whole-dollar shares, base currency only, wording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { start } from './helpers/open-api.mjs';
const whole = (...n) => n.forEach(x => assert.ok(Number.isInteger(x), 'not a whole dollar: ' + x));
test('v3.0.7 purchase, freight and cost adjustment in Taiwan dollars', async t => {
  const h = await start('server', { env: { XERP_BASE_CURRENCY: 'TWD', XERP_DATA_LOCALE: 'zh-TW' } }); t.after(() => h.close());
  const D = '2026-12-20', data = async () => (await h.ok('GET', '/api/data')).data;
  await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'purchase', 'finance', 'parties'], currency: { base: 'TWD', sales: 'TWD', rates: { USD: '31' } }, docApprove: { in: false, out: false }, orderApprove: { purchase: false, sales: false } });
  const wh = (await data()).warehouses[0].id, s1 = await h.ok('POST', '/api/suppliers', { name: '甲' }), s2 = await h.ok('POST', '/api/suppliers', { name: '乙' });
  const p = await h.ok('POST', '/api/products', { name: 'P', unit: '個', cost: 1, price: 50 }), q = await h.ok('POST', '/api/products', { name: 'Q', unit: '個', cost: 1, price: 50 }), c = await h.ok('POST', '/api/customers', { name: 'C' });

  // One request becomes one order per supplier, in the base currency.
  const req = await h.ok('POST', '/api/purchase-requests', { idempotencyKey: crypto.randomUUID(), purpose: '補貨', items: [{ productId: p.id, qty: 3 }, { productId: q.id, qty: 7 }] });
  const boss = await h.ok('POST', '/api/roles', { name: '主管', perms: ['purchase.request', 'purchase.request.approve', 'purchase'] }); await h.ok('POST', '/api/users', { username: 'boss', name: '主管', password: 'Password123!', roleId: boss.id });
  const bossTok = (await h.ok('POST', '/api/login', { username: 'boss', password: 'Password123!' }, null)).token;
  const act = async (a, tok) => h.ok('POST', `/api/purchase-requests/${req.id}/actions/${a}`, { version: (await data()).purchaseRequests.find(x => x.id === req.id).version, idempotencyKey: crypto.randomUUID() }, tok);
  await h.ok('PUT', '/api/purchase-request-flow', { steps: [{ name: '簽核', approvers: ['boss'], mode: 'any' }] });
  await act('submit'); await act('approve', bossTok);
  const r = (await data()).purchaseRequests.find(x => x.id === req.id);
  if (r.status === '批准') {
    const body = cur => ({ idempotencyKey: crypto.randomUUID(), confirmMode: true, currency: cur, sources: r.items.map((i, k) => ({ requestId: r.id, lineId: i.lineId, version: r.version, qty: i.qty, supplierId: [s1, s2][k].id, price: 11 })) });
    assert.equal((await h.admin('POST', '/api/purchase-requests/convert', body('CNY'))).status, 400, 'only the base currency');
    const made = await h.ok('POST', '/api/purchase-requests/convert', body('TWD'));
    assert.equal(made.count, 2); assert.ok(made.orders.every(o => o.currency === 'TWD')); assert.match(made.orders[0].remark, /來源採購申請/);
  } else assert.fail('request not approved: ' + JSON.stringify(r).slice(0, 300));

  // Supplier leg + carrier leg over two orders.
  const b = await h.ok('POST', '/api/purchase-batches', { name: 'B' }), legs = `/api/purchase-batches/${b.id}/freight-legs`, orders = [];
  for (const price of [100, 37]) orders.push(await h.ok('POST', '/api/orders/purchase', { partyId: s1.id, date: D, storeId: wh, batchId: b.id, items: [{ productId: p.id, qty: 3, price }, { productId: q.id, qty: 7, price: price + 3 }] }));
  const sea = (await h.ok('POST', legs, { stage: 'international', currency: 'USD', billingMethod: 'per_cbm', billableQty: 1.5, unitRate: 7, allocationMethod: 'amount', settlementParty: 'carrier' })).leg;
  assert.deepEqual([sea.amount, sea.exchangeRate, sea.baseAmount], [10.5, 31, 326], '325.5 is booked as 326');
  const bad = await h.admin('POST', legs, { stage: 'domestic', amount: 101, allocationMethod: 'manual', settlementParty: 'supplier', manualOrderAmounts: { [orders[0].id]: 100 } });
  assert.equal(bad.status, 400); assert.doesNotMatch(bad.data.error, /¥|人民/); assert.match(bad.data.error, /NT\$/);
  await h.ok('POST', legs, { stage: 'domestic', amount: 101, allocationMethod: 'qty', settlementParty: 'supplier' });
  await h.ok('POST', `/api/purchase-batches/${b.id}/allocate-freight`, { fromLegs: true });
  let po = (await data()).purchases.filter(o => orders.some(x => x.id === o.id));
  for (const o of po) { whole(o.landedCost, o.landedCarrierCny, o.landedSupplierCny); for (const i of o.items) { whole(i.freight, i.tax.grossCents / 100); i.freightByLeg.forEach(l => whole(l.amount)); } }
  assert.equal(po.reduce((n, o) => n + o.landedCost, 0), 427); assert.equal(po.reduce((n, o) => n + o.landedCarrierCny, 0), 326);

  // Received in two parts, part returned, then the real freight turns out higher.
  const o = po[0], line = o.items[1];
  for (const n of [3, 4]) await h.ok('POST', `/api/orders/purchase/${o.id}/receive`, { idempotencyKey: crypto.randomUUID(), date: D, wh, items: n === 3 ? [{ lineId: line.lineId, qty: 3 }] : [{ lineId: line.lineId, qty: 4 }, { lineId: o.items[0].lineId, qty: 3 }] });
  const got = (await data()).stockDocs.filter(d => d.srcOrderId === o.id).flatMap(d => d.items).filter(i => i.productId === q.id);
  got.forEach(i => { whole(i.tax.grossCents / 100, i.tax.landedCents / 100); i.tax.freightByLeg.forEach(l => whole(l.amount)); });
  assert.equal(got.reduce((n, i) => n + i.tax.landedCents, 0), line.tax.landedCents, 'both receipts add up to the freight of the line');
  const sale = await h.ok('POST', '/api/orders/sales', { partyId: c.id, date: D, storeId: wh, items: [{ productId: p.id, qty: 2, price: 200 }] });
  await h.ok('POST', '/api/stockdocs', { dir: 'out', type: '销售出库', date: D, wh, srcOrderKind: 'sales', srcOrderId: sale.id, items: [{ productId: p.id, sourceLine: 0, qty: 2 }] });
  const adj = await h.ok('POST', '/api/landed-cost-adjustments', { purchaseId: o.id, actualFreight: o.landedCost + 100.4, date: D, poVersion: 0, idempotencyKey: crypto.randomUUID() });
  whole(adj.delta, adj.inventoryDelta, adj.cogsDelta); assert.equal(adj.delta, 100); assert.equal(adj.inventoryDelta + adj.cogsDelta, 100); assert.ok(adj.cogsDelta > 0, 'the sold part goes to cost of sales');
  adj.lines.forEach(l => whole(l.delta, l.inventoryDelta, l.cogsDelta));
  const back = await h.ok('POST', `/api/landed-cost-adjustments/${adj.id}/void`, { date: D });
  assert.equal(back.reversal.delta, -100); assert.equal(back.reversal.inventoryDelta + back.reversal.cogsDelta, -100);
  const ret = await h.ok('POST', '/api/orders/purchaseReturn', { partyId: s1.id, date: D, storeId: wh, srcId: o.id, freightRefundMode: 'all', items: [{ productId: p.id, qty: 1, price: line.price, srcLine: 0 }] });
  whole(ret.taxSummary.grossCents / 100);

  // Buyers without the cost permission do not receive prices.
  const role = await h.ok('POST', '/api/roles', { name: '倉管', perms: ['purchase', 'inv.view'] }); await h.ok('POST', '/api/users', { username: 'nocost', name: 'N', password: 'Password123!', roleId: role.id });
  const tok = (await h.ok('POST', '/api/login', { username: 'nocost', password: 'Password123!' }, null)).token, seen = (await h.ok('GET', '/api/data', undefined, tok)).data;
  assert.ok(seen.purchases.length); assert.ok(seen.purchases.every(x => x.landedCost === undefined && x.taxSummary === undefined && x.items.every(i => i.price === undefined && i.tax === undefined)));
});
test('an order half received before v3.0.7 keeps the freight of the rest', async t => {
  const env = { XERP_BASE_CURRENCY: 'TWD', XERP_DATA_LOCALE: 'zh-TW' }, D = '2026-12-20'; let h = await start('server', { env }); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'purchase', 'finance', 'parties'], docApprove: { in: false, out: false }, orderApprove: { purchase: false } });
  const s = await h.ok('POST', '/api/suppliers', { name: 'S' }), p = await h.ok('POST', '/api/products', { name: 'P', unit: '個', cost: 1, price: 5 });
  const po = await h.ok('POST', '/api/orders/purchase', { partyId: s.id, date: D, landedCost: 70, items: [{ productId: p.id, qty: 7, price: 40 }] }), line = po.items[0];
  await h.ok('POST', `/api/orders/purchase/${po.id}/receive`, { date: D, items: [{ lineId: line.lineId, qty: 4 }] });
  await h.close(false);
  const { DatabaseSync } = await import('node:sqlite'), path = await import('node:path'), db = new DatabaseSync(path.join(h.dir, 'erp.db'));
  const row = db.prepare("SELECT id, data FROM docs WHERE col = 'stockDocs'").get(), doc = JSON.parse(row.data);
  assert.equal(doc.items[0].tax.landedCents, 4000); doc.items[0].tax.landedCents = 7000; // what older versions stored
  db.prepare("UPDATE docs SET data = ? WHERE col = 'stockDocs' AND id = ?").run(JSON.stringify(doc), row.id); db.close();
  h = await start('server', { env, dir: h.dir });
  await h.ok('POST', `/api/orders/purchase/${po.id}/receive`, { date: D, items: [{ lineId: line.lineId, qty: 3 }] });
  const got = (await h.ok('GET', '/api/data')).data.stockDocs.flatMap(d => d.items).map(i => i.tax.grossCents).sort();
  assert.deepEqual(got, [15000, 20000]);
});
