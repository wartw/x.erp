'use strict';

// Business amounts remain in their original currency; inventory costs are in the base currency.
// Fork (see AGENTS.md): the base currency is configurable (settings.currency.base; this fork's builds use
// TWD) and any currency converts to any other through a table of rates against the base currency.
// Without a base setting the module behaves as upstream: base CNY, optional CNY->PHP rate (cnyToPhp).
const money = require('./tax-money');
const currencies = Object.freeze({
  CNY: ['人民币', '¥', 'zh-CN'], USD: ['美元', 'US$', 'en-US'],
  EUR: ['欧元', '€', 'de-DE'], HKD: ['港币', 'HK$', 'zh-HK'],
  JPY: ['日元', 'JP¥', 'ja-JP'], GBP: ['英镑', '£', 'en-GB'],
  KRW: ['韩元', '₩', 'ko-KR'], SGD: ['新加坡元', 'S$', 'en-SG'],
  AUD: ['澳元', 'A$', 'en-AU'], PHP: ['菲律宾比索', '₱', 'en-PH'],
  TWD: ['新台币', 'NT$', 'zh-TW'], CAD: ['加拿大元', 'C$', 'en-CA'],
  CHF: ['瑞士法郎', 'CHF ', 'de-CH'], IDR: ['印尼盾', 'Rp', 'id-ID'],
  MYR: ['马来西亚林吉特', 'RM', 'ms-MY'], NZD: ['新西兰元', 'NZ$', 'en-NZ'],
  SEK: ['瑞典克朗', 'kr ', 'sv-SE'], THB: ['泰铢', '฿', 'th-TH'],
  VND: ['越南盾', '₫', 'vi-VN'], ZAR: ['南非兰特', 'R ', 'en-ZA']
});
const RATE_SCALE = 1000000n;
// Fork: decimal places of amounts per currency. TWD, JPY, KRW, VND and IDR are settled in whole units,
// so their amounts (line amounts, totals, tax, payments, conversions) are rounded half away from zero.
// Unit prices keep their decimals. Other currencies keep two places, as upstream.
const PLACES = Object.freeze({ TWD: 0, JPY: 0, KRW: 0, VND: 0, IDR: 0 });
const places = code => PLACES[code] ?? 2;
const stepCents = code => 10 ** (2 - places(code));
function roundCents(cents, code) {
  const step = typeof code === 'number' ? code : stepCents(code), c = Math.round(Number(cents) || 0);
  if (step <= 1) return c;
  return (c < 0 ? -1 : 1) * Math.floor((Math.abs(c) + step / 2) / step) * step;
}
const roundAmount = (amount, code) => roundCents(Math.round((Number(amount) || 0) * 100), code) / 100;
const isLegacy = c => !!c && !c.base && c.purchase === 'CNY' && !!c.sales && c.sales !== 'CNY';
function cleanRate(value, label) {
  const v = String(value ?? '').trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(v) || !(Number(v) > 0 && Number(v) <= 1000000)) throw new Error('汇率须为大于 0、不超过 1000000 且最多六位小数的数值（' + label + '）');
  return Number(v);
}
// Upstream shape { purchase:'CNY', sales:'PHP', cnyToPhp } or fork shape
// { base, sales, rates: { CODE: base units per 1 CODE }, auto: { enabled, source } }.
function clean(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('币种设置格式不正确');
  if (!raw.base) {
    // Upstream 3.x shape: purchase CNY, sales any other supported currency, one rate (`rate`, older `cnyToPhp`).
    const salesCur = String(raw.sales || '').toUpperCase();
    if (String(raw.purchase || 'CNY').toUpperCase() !== 'CNY' || !salesCur || salesCur === 'CNY' || !currencies[salesCur]) throw new Error('采购/入库币种须为 CNY，销售币种须为有效外币（如 PHP / USD / EUR 等）');
    const r = cleanRate(raw.rate ?? raw.cnyToPhp, '1 CNY = ? ' + salesCur);
    return { purchase: 'CNY', sales: salesCur, rate: r, cnyToPhp: r };
  }
  const base = String(raw.base).toUpperCase();
  if (!currencies[base]) throw new Error('不支持的本位币：' + base);
  const sales = String(raw.sales || base).toUpperCase();
  if (!currencies[sales]) throw new Error('不支持的销售币种：' + sales);
  const rates = {};
  for (const [k, v] of Object.entries(raw.rates || {})) {
    const code = String(k).toUpperCase();
    if (code === base || v === '' || v == null) continue;
    if (!currencies[code]) throw new Error('不支持的币种：' + code);
    rates[code] = cleanRate(v, '1 ' + code + ' = ? ' + base);
  }
  if (sales !== base && !rates[sales]) throw new Error('请先填写销售币种 ' + sales + ' 的汇率');
  const auto = raw.auto && typeof raw.auto === 'object' ? { enabled: !!raw.auto.enabled, source: 'finmind', updatedAt: String(raw.auto.updatedAt || '').slice(0, 40), error: String(raw.auto.error || '').slice(0, 300) } : { enabled: false, source: 'finmind', updatedAt: '', error: '' };
  return { base, sales, rates, auto };
}
const base = settings => { const b = settings?.currency?.base; return currencies[b] ? b : 'CNY'; };
const sales = settings => settings?.currency?.sales || base(settings);
function kind(settings, name, o = {}) {
  if (o.currency) return o.currency;
  if (/^sales/.test(name) || name === 'quotation') return sales(settings);
  if (name === 'out' && (o.srcOrderKind === 'sales' || o.items?.some(i => i.sale != null))) return sales(settings);
  return base(settings);
}
function finance(settings, f) {
  return f.currency || (f.partyType === 'customer' || ['销售收款','销售退款','销售定金','客户预收款'].includes(f.category) ? sales(settings) : base(settings));
}
// Base units per 1 unit of `code`, scaled by 1e6, or null when unknown.
function scaledRate(code, settings) {
  const c = settings?.currency, b = base(settings);
  if (code === b) return RATE_SCALE;
  const r = c?.rates?.[code];
  return r > 0 ? BigInt(Math.round(r * 1e6)) : null;
}
function convertCents(cents, from, to, settings) {
  if (!Number.isSafeInteger(cents)) throw new Error('换算金额须为安全整数分');
  if (from === to) return cents;
  const c = settings?.currency;
  if (!c?.base) {
    // Upstream behaviour: only CNY <-> the configured sales currency, with one rate.
    const lc = c ? clean(c) : null, pair = lc ? ['CNY', lc.sales] : [];
    if (!lc || !pair.includes(from) || !pair.includes(to)) throw new Error('未配置 '+from+' → '+to+' 汇率');
    const rate = BigInt(Math.round(lc.rate * 1000000));
    const num = BigInt(Math.abs(cents)) * (from === 'CNY' ? rate : 1000000n), den = from === 'CNY' ? 1000000n : rate;
    const result = (cents < 0 ? -1 : 1) * Number((num + den / 2n) / den);
    if (!Number.isSafeInteger(result)) throw new Error('换算金额超出精确范围');
    return result;
  }
  const rf = scaledRate(from, settings), rt = scaledRate(to, settings);
  if (!rf || !rt) throw new Error('未配置 ' + (rf ? to : from) + ' 汇率');
  const num = BigInt(Math.abs(cents)) * rf, den = rt;
  const result = (cents < 0 ? -1 : 1) * Number((num + den / 2n) / den);
  if (!Number.isSafeInteger(result)) throw new Error('换算金额超出精确范围');
  return result;
}
const convert = (amount, from, to, settings) => roundCents(convertCents(money.cents(Number(amount).toFixed(6)), from, to, settings), to) / 100;
const unit = (amount, from, to, settings) => convertCents(Math.round(Number(amount)*10000),from,to,settings)/10000;
function format(amount, code = 'CNY') {
  const c = currencies[code]; if (!c) throw new Error('不支持的币种');
  const n = Number(amount) || 0;
  return (n < 0 ? '-' : '') + c[1] + Math.abs(n).toLocaleString(c[2], {minimumFractionDigits:places(code),maximumFractionDigits:2});
}
// FinMind (Bank of Taiwan) rows -> base units per 1 foreign unit, for a TWD base. Uses the middle of the
// spot buy/sell rates, or of the cash rates when spot is missing (FinMind marks missing values -99).
function finmindRate(rows) {
  const ok = v => Number.isFinite(+v) && +v > 0;
  for (const r of [...(rows || [])].sort((a, b) => String(b.date).localeCompare(String(a.date)))) {
    if (ok(r.spot_buy) && ok(r.spot_sell)) return { rate: Math.round((+r.spot_buy + +r.spot_sell) / 2 * 1e6) / 1e6, date: r.date };
    if (ok(r.cash_buy) && ok(r.cash_sell)) return { rate: Math.round((+r.cash_buy + +r.cash_sell) / 2 * 1e6) / 1e6, date: r.date };
  }
  return null;
}
const FINMIND_CODES = ['AUD','CAD','CHF','CNY','EUR','GBP','HKD','IDR','JPY','KRW','MYR','NZD','PHP','SEK','SGD','THB','USD','VND','ZAR'];
module.exports = { PLACES, places, stepCents, roundCents, roundAmount, currencies, clean, base, sales, kind, finance, convertCents, convert, unit, format, finmindRate, FINMIND_CODES, isLegacy };
