// Fork: in a zh-TW release (--data-locale zh-TW) the seeded demo database must be Traditional for the
// free-text business data (product/party/people/carrier names, categories, units), while enum/狀態/列舉值
// (order status, stock-doc kind) stay canonical and are shown Traditional by the i18n layer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers/open-api.mjs';

const hasHan = s => /[\u4e00-\u9fff]/.test(s);

test('zh-TW demo data: free-text Traditional, enums canonical', async t => {
  const h = await start('server', { env: { XERP_NO_DEMO: '', XERP_DATA_LOCALE: 'zh-TW' } });
  t.after(() => h.close());
  // Seeded collections for purchase/parties/hr/shipping/finance are only returned when their module is on.
  await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'purchase', 'parties', 'finance', 'hr', 'shipping', 'reports'] });
  const d = (await h.ok('GET', '/api/data')).data;

  const byId = (arr, id) => (arr || []).find(x => x.id === id) || {};
  // Product p1: 无线蓝牙耳机 / 电子产品 / 个  →  Traditional
  const p1 = byId(d.products, 'p1');
  assert.equal(p1.name, '無線藍牙耳機', JSON.stringify(p1));
  assert.equal(p1.category, '電子產品');
  assert.equal(p1.unit, '個');
  // Customer c2: 蓝海贸易有限公司 → 藍海貿易有限公司
  assert.equal(byId(d.customers, 'c2').name, '藍海貿易有限公司');
  // Supplier s1: 鼎盛电子供应链 → 鼎盛電子股份有限公司
  assert.equal(byId(d.suppliers, 's1').name, '鼎盛電子股份有限公司');
  // Employee e1: name 林晓→林曉, dept 销售部→銷售部, position 销售总监→銷售總監 ; status enum stays
  const e1 = byId(d.employees, 'e1');
  assert.equal(e1.dept, '銷售部');
  assert.equal(e1.position, '銷售總監');
  assert.ok(['在职', '试用期'].includes(e1.status), 'employee status stays canonical enum: ' + e1.status);
  // No product/customer/employee free-text field still holds a Simplified-only original
  for (const p of d.products) assert.notEqual(p.name, '无线蓝牙耳机');
  for (const c of d.customers) assert.notEqual(c.name, '蓝海贸易有限公司');

  // Enums stay canonical: stock-doc kinds and order statuses are NOT converted (i18n shows them Traditional)
  assert.ok((d.stockLogs || []).some(l => l.kind === '销售出库'), 'stock kind 销售出库 stays canonical');
  assert.ok((d.stockLogs || []).some(l => l.kind === '采购入库'), 'stock kind 采购入库 stays canonical');
  const okStatus = new Set(['待发货', '已发货', '已完成', '已作废']);
  assert.ok((d.sales || []).every(o => okStatus.has(o.status)), 'sale statuses canonical');

  // Finance: built-in categories are stored once in canonical form (工资, 销售收款) and shown in Traditional; notes are Traditional
  assert.ok((d.finance || []).some(f => f.category === '工资' && f.note.includes('工資')), 'expense category canonical, note converted');
  assert.ok((d.finance || []).some(f => f.category === '销售收款'), 'DOC_KINDS finance category stays canonical');

  // Fork: Taiwan demo carriers under zh-TW; free-text name converted (黑猫宅急便 → 黑貓宅急便)
  assert.ok((d.carriers || []).some(c => c.name === '黑貓宅急便'), 'carrier name converted');
  // No China-only couriers/provinces in the Taiwan demo
  assert.ok(!(d.carriers || []).some(c => c.name === '中通快遞' || c.name === '順豐速運'), 'no China couriers in zh-TW demo');
});

test('default (no data-locale) demo data stays as upstream Simplified', async t => {
  const h = await start('server', { env: { XERP_NO_DEMO: '' } });
  t.after(() => h.close());
  const d = (await h.ok('GET', '/api/data')).data;
  const p1 = (d.products || []).find(x => x.id === 'p1') || {};
  assert.equal(p1.name, '无线蓝牙耳机', '無 data-locale 時保持原作者簡體');
});
