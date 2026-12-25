// fork: stock report templates and demand sheet import (#76), written for the fork from upstream's layout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { start } from './helpers/open-api.mjs';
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
test('demand sheet: Traditional headers, unit check, ambiguous, mismatched and archived products refused', async t => {
  const h = await start('server', { env: { XERP_BASE_CURRENCY: 'TWD', XERP_DATA_LOCALE: 'zh-TW' } }); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'purchase', 'finance', 'parties'] });
  const a = await h.ok('POST', '/api/products', { sku: 'A1', name: '螺絲', unit: '個', units: [{ name: '箱', rate: 10 }] });
  for (const sku of ['B1', 'C1']) await h.ok('POST', '/api/products', { sku, name: '螺帽', spec: sku, unit: '個' });
  const d = await h.ok('POST', '/api/products', { sku: 'D1', name: '舊品', unit: '個' }); await h.ok('PUT', `/api/products/${d.id}/status`, { archived: true }).catch(() => h.ok('PUT', `/api/products/${d.id}`, { archived: true }));
  const sup = await h.ok('POST', '/api/suppliers', { name: '大同' });
  const db = (await h.ok('GET', '/api/data')).data; db.demandUnits ||= [];
  const tw = { 物料号: '物料號', 物料描述: '物料描述', 需求数量: '需求數量', 单位: '單位', 供应商: '供應商' }, els = {}, msgs = [];
  const $ = q => els[q] ||= { value: '', dataset: {}, style: {} };
  let sheet;
  const ctx = ctxWith(db, ['importDemandModal'], { $, partyPool: () => [], uiDefault: v => tw[v] || v, can: () => true, openModal() {}, closeModal() {}, modalHead: x => x, esc: x => String(x ?? ''), ic: () => '', safeUUID: () => 'k'.repeat(12), toast: m => msgs.push(m), api: (m, u, b) => h.ok(m, u, b), mutate: (m, u, b) => h.ok(m, u, b), readSheet: async () => ctx.importedHeaders(sheet), IMPORT_COLS: [], DOC_IMPORT_COLS: [], WH_BIN_IMPORT_COLS: [] });
  const j = HTML.indexOf('const DEMAND_HEADS = '); vm.runInContext(HTML.slice(j, HTML.indexOf('\n}\n', j) + 2), ctx);
  ctx.importDemandModal();
  $('#dmSplitByUnit').checked = false; $('#dmAutoCreate').checked = false;
  const load = async rows => { sheet = rows; await $('#dmFile').onchange({ target: { files: [{}], value: '' } }); };
  const head = ['物料號', '物料描述', '單位', '需求數量', '供應商'], good = ['a1', '', '箱', 2, '大同'];
  await load([head, good, ['', '螺帽', '', 1, ''], ['A1', '螺帽', '', 1, ''], ['A1', '', '包', 1, ''], ['A1', '', '', 0, 'X'], ['D1', '', '', 1, ''], ['', '', '', '', '']]);
  assert.match($('#dmPreview').innerHTML, /共解析 <b>6<\/b> 行.*已匹配 1<.*异常 5</s); assert.equal($('#dmOk').disabled, true);
  await load([head, good]); assert.equal($('#dmOk').disabled, false, msgs.join());
  $('#dmPurpose').value = 'x'; await $('#dmOk').onclick();
  const reqs = (await h.ok('GET', '/api/data')).data.purchaseRequests; assert.equal(reqs.length, 1); assert.equal(reqs[0].items.length, 1);
  const it = reqs[0].items[0]; assert.deepEqual([it.productId, it.unit, it.uqty ?? it.qty, it.supplierId], [a.id, '箱', 2, sup.id]);
  await load([['foo'], ['x']]); assert.match(msgs.at(-1), /未识别到/);
});
test('workbooks follow the interface language', () => {
  const tw = { 编码: '編碼', 名称: '名稱', 库存: '庫存' }, calls = [], X = { utils: { aoa_to_sheet: r => (calls.push(r), {}), book_append_sheet: (w, s, n) => calls.push(n) }, writeFile: (w, n) => calls.push(n) };
  const ctx = { uiDefault: v => tw[v] || v }; vm.createContext(ctx);
  const j = HTML.indexOf('function sheetLang('); vm.runInContext(HTML.slice(j, HTML.indexOf('const DEMAND_HEADS', j)), ctx);
  ctx.sheetLang(X); ctx.sheetLang(X);
  X.utils.aoa_to_sheet([['编码', '名称'], ['编码', 1]]); X.utils.book_append_sheet({}, {}, '库存'); X.writeFile({}, '库存_2026-12-20.xlsx');
  assert.equal(JSON.stringify(calls), JSON.stringify([[['編碼', '名稱'], ['编码', 1]], '庫存', '庫存_2026-12-20.xlsx']), 'only the header row is translated');
});
