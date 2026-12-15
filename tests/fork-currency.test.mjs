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

test('server started with --base-currency TWD: rates, records in any currency, base cannot be changed', async t => {
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start('server', { env: { XERP_BASE_CURRENCY: 'TWD' } }); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  assert.equal((await h.ok('GET', '/api/data')).settings.currency.base, 'TWD');
  assert.equal((await h.admin('PUT', '/api/settings', { currency: { base: 'USD', sales: 'USD' } })).status, 409, 'the base currency cannot be switched');
  const set = await h.admin('PUT', '/api/settings', { currency: { base: 'TWD', sales: 'TWD', rates: { USD: '31.5' } } });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  const acct = (await h.ok('GET', '/api/data')).data.accounts[0].id;
  assert.equal((await h.admin('POST', '/api/finance', { type: 'income', category: '其他收入', amount: 100, currency: 'USD', account: acct, date: '2026-12-01' })).status, 200);
  assert.equal((await h.admin('POST', '/api/finance', { type: 'income', category: '其他收入', amount: 1, currency: 'EUR', account: acct, date: '2026-12-01' })).status, 400, 'no EUR rate yet');
  const twd = await h.admin('POST', '/api/finance', { type: 'expense', category: '办公费', amount: 150, account: acct, date: '2026-12-01' });
  assert.equal(twd.status, 200); assert.equal(twd.data.currency, 'TWD', 'records default to the base currency');
});

test('an existing install is relabelled CNY -> TWD once, with a backup; nothing is converted', async t => {
  const { start } = await import('./helpers/open-api.mjs');
  const fs = await import('node:fs'), path = await import('node:path');
  let h = await start();
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  const acct = (await h.ok('GET', '/api/data')).data.accounts[0].id;
  const f = await h.ok('POST', '/api/finance', { type: 'income', category: '其他收入', amount: 1234.5, account: acct, date: '2026-12-01' });
  assert.equal(f.currency, 'CNY');
  const dir = h.dir; await h.close(false);
  h = await start('server', { dir, env: { XERP_BASE_CURRENCY: 'TWD' } }); t.after(() => h.close());
  const d = await h.ok('GET', '/api/data');
  assert.equal(d.settings.currency.base, 'TWD');
  const g = d.data.finance.find(x => x.id === f.id);
  assert.equal(g.currency, 'TWD'); assert.equal(g.amount, 1234.5, 'same number, new label');
  assert.ok(fs.readdirSync(path.join(dir, 'backups')).some(n => /^pre-base-currency-\d+\.db$/.test(n)), 'backup kept');
});

test('FinMind refresh updates the rates of the currencies in use', async t => {
  const http = await import('node:http');
  const fm = http.createServer((req, res) => { const id = new URL(req.url, 'http://x').searchParams.get('data_id'); res.end(JSON.stringify({ data: id === 'USD' ? [{ date: '2026-12-14', currency: 'USD', cash_buy: 31, cash_sell: 32, spot_buy: 31.4, spot_sell: 31.5 }] : [] })); });
  await new Promise(r => fm.listen(0, '127.0.0.1', r)); t.after(() => fm.close());
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start('server', { env: { XERP_BASE_CURRENCY: 'TWD', XERP_FINMIND_URL: 'http://127.0.0.1:' + fm.address().port + '/api/v3/data' } }); t.after(() => h.close());
  assert.equal((await h.admin('POST', '/api/currency/refresh', {})).status, 400, 'nothing to update yet');
  await h.ok('PUT', '/api/settings', { currency: { base: 'TWD', sales: 'TWD', rates: { USD: '30', JPY: '0.2' }, auto: { enabled: true } } });
  const r = await h.ok('POST', '/api/currency/refresh', {});
  assert.deepEqual(r.rates, { USD: 31.45 }); assert.match(r.errors.join(), /JPY/);
  const c = (await h.ok('GET', '/api/data')).settings.currency;
  assert.equal(c.rates.USD, 31.45); assert.equal(c.rates.JPY, 0.2, 'a failed currency keeps its rate'); assert.ok(c.auto.updatedAt && c.auto.enabled);
});
