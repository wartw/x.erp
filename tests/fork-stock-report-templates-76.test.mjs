// fork: stock report templates and demand sheet import (#76), written for the fork from upstream's layout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const HTML = fs.readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
const fn = n => { const i = HTML.search(new RegExp(`(?:async )?function ${n}\\(`)); assert.ok(i > 0, n); return HTML.slice(i, HTML.indexOf('\n}\n', i) + 2); };
const ctxWith = (db, names, extra = {}) => {
  const ctx = { db, META: { defaultWh: 'w1' }, today: () => '2026-12-20', sum: (a, f) => a.reduce((x, y) => x + f(y), 0), AGE_BUCKETS: [[30], [90], [180], [1e9]], logWh: l => l.wh || 'w1', isTransferLog: l => /调拨/.test(l.kind), isOpeningLog: l => l.kind === '期初库存', voidedDocNos: () => new Set(), isVoidedLog: () => false, logAsc: (a, b) => a.date.localeCompare(b.date), whQty: (p, w) => w ? (p.wh || {})[w] || 0 : p.stock, topCatOf: c => (c || '').split('/')[0], ...extra };
  vm.createContext(ctx); vm.runInContext(names.map(fn).join('\n'), ctx); return ctx;
};
test('material summary: year to date, age at the end date, latest stocktake of each warehouse', () => {
  const p = { id: 'p', sku: 'P', category: '工具/手工具', stock: 70, cost: 2, wh: { w1: 50, w2: 20 } };
  const log = (date, qty, wh, kind = 'x') => ({ productId: 'p', date, qty, wh, kind, cost: 2, costAfter: 2 });
  const line = (counted, bookAtPost) => ({ productId: 'p', counted, bookAtPost });
  const db = { products: [p], stockLogs: [log('2025-12-01', 10, 'w1'), log('2026-02-01', 60, 'w1'), log('2026-11-10', -10, 'w1'), log('2026-11-12', -20, 'w1', '调拨出库'), log('2026-11-12', 20, 'w2', '调拨入库'), log('2026-12-10', 10, 'w1')],
    checkDocs: [{ status: '已完成', postDate: '2026-11-20', wh: 'w1', lines: [line(39, 40)] }, { status: '已完成', postDate: '2026-10-01', wh: 'w1', lines: [line(1, 70)] }, { status: '已完成', postDate: '2026-11-21', wh: 'w2', lines: [line(20, 20)] }, { status: '盘点中', postDate: '2026-11-25', wh: 'w1', lines: [line(5, 40)] }, { status: '已完成', postDate: '2026-12-15', wh: 'w1', lines: [line(9, 50)] }] };
  const c = ctxWith(db, ['logsByProduct', 'stockSummary', 'agingRows', 'buildMaterialDetailSummary']);
  const [r] = c.buildMaterialDetailSummary('2026-11-01', '2026-11-30');
  assert.deepEqual([r.yearBeginQ, r.cumInQ, r.cumOutQ, r.beginQ, r.outQ, r.endQ], [10, 60, 10, 70, 10, 60]);
  assert.deepEqual([r.checkActual, r.checkDiff, r.checkStatus, r.checkDate], [59, -1, '盘亏', '2026-11-21'], 'unfinished and later counts are left out');
  assert.equal(r.avgAgeDays, 302, 'all remaining stock dates from 1 February');
  assert.equal(c.buildMaterialDetailSummary('2026-11-01', '2026-11-30', 'w2')[0].endQ, 20);
});
test('demand sheet: Traditional headers, unit check, ambiguous and mismatched products refused', () => {
  const db = { products: [{ id: 'a', sku: 'A1', name: '螺絲', unit: '個', units: [{ name: '箱' }] }, { id: 'b', sku: 'B1', name: '螺帽', unit: '個' }, { id: 'c', sku: 'C1', name: '螺帽', unit: '個' }, { id: 'd', sku: 'D1', name: '舊品', archived: true }] };
  const tw = { 物料号: '物料號', 需求数量: '需求數量', 单位: '單位', 供应商: '供應商' };
  const ctx = ctxWith(db, [], { partyPool: () => [{ id: 's', name: '大同' }], uiDefault: v => tw[v] || v });
  const i = HTML.indexOf('const DEMAND_COLS = '); vm.runInContext(HTML.slice(i, HTML.indexOf('\n}\n', HTML.indexOf('function parseDemandRows', i)) + 2), ctx);
  const R = ctx.parseDemandRows([['物料號', '物料描述', '單位', '需求數量', '供應商'], ['a1', '', '箱', 2, '大同'], ['', '螺帽', '', 1, ''], ['A1', '螺帽', '', 1, ''], ['A1', '', '包', 1, ''], ['A1', '', '', 0, 'X'], ['D1', '', '', 1, ''], ['', '', '', '', '']]);
  assert.equal(R.length, 6); assert.deepEqual({ ...R[0].item }, { productId: 'a', unit: '箱', qty: 2, estimatedPrice: null, supplierId: 's', note: '' });
  assert.ok(R.slice(1).every(r => !r.item && r.errs.length)); assert.equal(R[4].errs.length, 2);
  assert.throws(() => ctx.parseDemandRows([['foo'], ['x']]));
});
