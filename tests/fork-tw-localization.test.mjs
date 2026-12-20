// Fork: with --data-locale zh-TW the Taiwan deployment localizes operational defaults —
// payment methods, invoice types + 5% business tax, and the built-in sales contract body —
// to Traditional Chinese / Taiwan terms. Non-TW installs keep the original author's behavior.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers/open-api.mjs';

test('zh-TW: built-in sales contract body is Traditional / Taiwan wording', async t => {
  const h = await start('server', { env: { XERP_NO_DEMO: '', XERP_DATA_LOCALE: 'zh-TW' } });
  t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'purchase', 'parties', 'finance', 'reports'] });
  const d = (await h.ok('GET', '/api/data')).data;
  const sale = (d.sales || []).find(o => o.status !== '已作废') || (d.sales || [])[0];
  assert.ok(sale, 'demo has a sales order');
  const preview = await h.ok('POST', `/api/orders/sales/${sale.id}/contract-preview`, {});
  // Traditional / Taiwan terms, not the Simplified / mainland originals
  assert.ok(preview.content.includes('銷售合約'), 'contract says 銷售合約');
  assert.ok(preview.content.includes('聯絡電話'), 'uses 聯絡電話');
  assert.ok(!preview.content.includes('销售合同') && !preview.content.includes('联系电话'), 'no Simplified mainland terms');
});

test('zh-TW: invoice defaults to 統一發票 type', async t => {
  const h = await start('server', { env: { XERP_NO_DEMO: '', XERP_DATA_LOCALE: 'zh-TW' } });
  t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'purchase', 'parties', 'finance', 'reports'] });
  const inv = await h.ok('POST', '/api/invoices', { dir: 'out', partyName: '測試客戶', amount: 1050, taxRate: 5, date: '2026-12-01' });
  assert.equal(inv.invType, '二联式统一发票', 'default invoice type is the Taiwan uniform invoice');
});

test('non-TW install keeps the original author invoice default', async t => {
  const h = await start('server', { env: { XERP_NO_DEMO: '' } });
  t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'purchase', 'parties', 'finance', 'reports'] });
  const inv = await h.ok('POST', '/api/invoices', { dir: 'out', partyName: '测试客户', amount: 1130, taxRate: 13, date: '2026-12-01' });
  assert.equal(inv.invType, '增值税普通发票', 'default invoice type unchanged for non-TW');
});
