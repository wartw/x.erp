// Upstream #61 (custom list columns) and #64 (copy a stock document): the rules, taken from the page itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const H = fs.readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
const cut = (a, b) => { const i = H.indexOf(a), j = H.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return H.slice(i, j); };

test('columns: saved order and hidden columns per account, new columns appear, never an empty table', () => {
  const store = {}, ctx = vm.createContext({ ME: { id: 'u1' }, LS: { get: (k, d) => store[k] ?? d } });
  vm.runInContext(cut('function listColKey(', 'function openListColCfg('), ctx);
  const cols = ['单号', '客户', '金额', '操作'].map(t => ({ t }));
  const show = () => [...ctx.resolveListCols('sales', cols)].map(c => c.t);
  assert.deepEqual(show(), ['单号', '客户', '金额', '操作']);
  store['listCols:u1:sales'] = { order: ['金额', '单号', '已删除的列'], hidden: ['客户'] };
  assert.deepEqual(show(), ['金额', '单号', '操作']);
  store['listCols:u1:sales'] = { order: [], hidden: cols.map(c => c.t) };
  assert.equal(show().length, 1);
  ctx.ME = { id: 'u2' };
  assert.equal(show().length, 4, 'another account keeps its own setting');
});

test('copy a stock document: posted, voided and rejected ones; not those owned by another module', () => {
  const ctx = vm.createContext({ ME: { id: 'u1' }, META: { defaultWh: 'w1' }, can: p => p !== 'inv.others' });
  vm.runInContext(cut('const isSpecialLinkedDoc', 'const canDocEdit') + ';globalThis.redo=canDocRedo', ctx);
  const d = x => ({ dir: 'in', type: '其他入库', status: '正常', creatorId: 'u1', wh: 'w1', ...x });
  for (const status of ['正常', '已作废', '已驳回']) assert.equal(ctx.redo(d({ status })), true, status);
  assert.equal(ctx.redo(d({ status: '待审核' })), false);
  assert.equal(ctx.redo(d({ creatorId: 'u2' })), false);
  for (const x of [{ srcOrderKind: 'grain' }, { srcOrderKind: 'repair' }, { productionOrderId: 'p' }, { type: '组装入库' }, { projectReturnOf: 'd' }]) assert.equal(ctx.redo(d(x)), false, JSON.stringify(x));
  ctx.ME = { id: 'u1', allowedStores: ['w2'] };
  assert.equal(ctx.redo(d({})), false);
});

test('prices without a currency are shown in the base currency, not always in yuan', () => {
  const ctx = vm.createContext({ CURRENCIES: { CNY: ['', '¥', 'zh-CN'], TWD: ['', 'NT$', 'zh-TW'] }, baseCurrency: () => 'TWD' });
  vm.runInContext(cut('const moneyPrice =', 'function savePrefs') + ';globalThis.f=moneyPrice', ctx);
  assert.equal(ctx.f(89), 'NT$89.00'); assert.equal(ctx.f(89, 'CNY'), '¥89.00');
  assert.doesNotMatch(H, /moneyPrice\([^`\n]{0,60}, 'CNY'\)/);
});
