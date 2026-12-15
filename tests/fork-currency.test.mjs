// Fork: configurable base currency (TWD in this fork's builds) with rates for any currency.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const FX = createRequire(import.meta.url)('../src/currency.js');

test('without a base setting the upstream behaviour is unchanged', () => {
  assert.equal(FX.base({}), 'CNY'); assert.equal(FX.sales({}), 'CNY');
  const s = { currency: FX.clean({ purchase: 'CNY', sales: 'PHP', cnyToPhp: '7.85' }) };
  assert.equal(FX.convertCents(10000, 'CNY', 'PHP', s), 78500);
  assert.equal(FX.convertCents(78500, 'PHP', 'CNY', s), 10000);
  assert.throws(() => FX.convertCents(100, 'USD', 'CNY', s), /未配置/);
});

test('TWD base: any currency converts through the rate table, rounding half away from zero', () => {
  const s = { currency: FX.clean({ base: 'TWD', sales: 'TWD', rates: { USD: '31.5', JPY: '0.2105', CNY: '4.4' } }) };
  assert.equal(FX.base(s), 'TWD'); assert.equal(FX.sales(s), 'TWD');
  assert.equal(FX.kind(s, 'purchase'), 'TWD'); assert.equal(FX.finance(s, { category: '销售收款' }), 'TWD');
  assert.equal(FX.convertCents(10000, 'USD', 'TWD', s), 315000, 'US$100 = NT$3,150');
  assert.equal(FX.convertCents(315000, 'TWD', 'USD', s), 10000);
  assert.equal(FX.convertCents(10000, 'USD', 'JPY', s), 1496437, 'cross rate through TWD');
  assert.equal(FX.convertCents(-10000, 'USD', 'TWD', s), -315000);
  assert.throws(() => FX.convertCents(100, 'EUR', 'TWD', s), /未配置 EUR/);
  assert.equal(FX.format(1234.5, 'TWD'), 'NT$1,234.50');
});

test('settings validation', () => {
  assert.throws(() => FX.clean({ base: 'XXX' }), /不支持的本位币/);
  assert.throws(() => FX.clean({ base: 'TWD', sales: 'USD' }), /请先填写销售币种 USD/);
  assert.throws(() => FX.clean({ base: 'TWD', rates: { USD: '0' } }), /汇率须为/);
  const c = FX.clean({ base: 'twd', sales: 'usd', rates: { usd: '31.25', TWD: '5', EUR: '' }, auto: { enabled: true } });
  assert.deepEqual(c, { base: 'TWD', sales: 'USD', rates: { USD: 31.25 }, auto: { enabled: true, source: 'finmind', updatedAt: '', error: '' } });
});

test('FinMind rows: newest day, spot middle rate, cash when spot is missing (-99)', () => {
  assert.deepEqual(FX.finmindRate([{ date: '2026-12-14', spot_buy: 31.4, spot_sell: 31.5 }, { date: '2026-12-15', spot_buy: -99, spot_sell: -99, cash_buy: 31.1, cash_sell: 31.8 }]), { rate: 31.45, date: '2026-12-15' });
  assert.equal(FX.finmindRate([]), null);
});
