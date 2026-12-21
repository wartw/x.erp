// Fork (req 12): each document's attachments are strictly its own. The per-document attachment area
// (shown inside every document's detail page) reads /api/document-files/:col/:id, which is scoped by
// collection + record id — so a file on one order never shows up on another order or in another module.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers/audit-v2182.mjs';

const allModules = async h => h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('attachments are scoped per document and per module', async t => {
  const h = await setup(t); await allModules(h);
  const p = await h.ok('POST', '/api/products', { sku: 'DF1', name: '貨品', unit: '個', cost: 10, price: 20 });
  const cu = await h.ok('POST', '/api/customers', { name: '客戶' });
  const su = await h.ok('POST', '/api/suppliers', { name: '供應商' });
  const soA = await h.ok('POST', '/api/orders/sales', { partyId: cu.id, date: '2026-12-21', items: [{ productId: p.id, qty: 1, price: 20 }] });
  const soB = await h.ok('POST', '/api/orders/sales', { partyId: cu.id, date: '2026-12-21', items: [{ productId: p.id, qty: 2, price: 20 }] });
  const po = await h.ok('POST', '/api/orders/purchase', { partyId: su.id, date: '2026-12-21', items: [{ productId: p.id, qty: 3, price: 10 }] });

  await h.ok('POST', `/api/document-files/sales/${soA.id}`, { idempotencyKey: 'docfile-scope-test-1', files: [{ data: PNG, name: '回單.png' }] });

  assert.equal((await h.ok('GET', `/api/document-files/sales/${soA.id}`)).files.length, 1, 'uploaded to order A');
  assert.equal((await h.ok('GET', `/api/document-files/sales/${soB.id}`)).files.length, 0, 'not visible on order B');
  assert.equal((await h.ok('GET', `/api/document-files/purchases/${po.id}`)).files.length, 0, 'not visible in the purchase module');
});

// Fork (req 12): every document that has its own detail page shows its own attachment area, and the
// helper is always guarded with typeof (upstream tests run single view functions in isolation).
test('document detail pages include a guarded per-document attachment area', async () => {
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
  const cols = ['productionOrders', 'stockDocs', 'transferDocs', 'glVouchers', 'purchaseRequests', 'shipments', 'grainDocs',
    'repairOrders', 'engJobs', 'advances', 'checkDocs', 'shipBills', 'farmLogs', 'fieldPlots', 'quotations'];
  for (const c of cols) assert.match(html, new RegExp(`attachBox\\('${c}',\\s*\\w+\\.id\\)`), `${c} detail page has an attachment area`);
  const calls = html.match(/attachBox\('[a-zA-Z]+',/g) || [];
  const guarded = html.match(/typeof attachBox\s*[!=]==\s*'function'/g) || [];
  assert.ok(guarded.length >= calls.length, 'every attachBox call is guarded by typeof');
  assert.match(html, /m\.querySelectorAll\('\[data-doc-attach\]'\)/, 'openModal mounts [data-doc-attach] placeholders');
});
