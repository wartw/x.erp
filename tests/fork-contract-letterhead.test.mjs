// Fork: printed contracts start with the company letterhead (LOGO, name, address, phone, tax ID).
// The LOGO is uploaded with the company's billing and bank details; a visual contract template can
// turn the letterhead off; the selected multi-company print header replaces the company's own data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { start } from './helpers/open-api.mjs';

const html = fs.readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const fnSrc = name => {
  const start = html.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name + ' found');
  const end = html.indexOf('\n}\n', start);
  return html.slice(start, end + 2);
};
const sandbox = (settings, extra = {}) => {
  const ctx = {
    db: { settings },
    prefs: extra.prefs || {},
    printHeaderChoices: () => [{ id: '', companyName: settings.company }, ...(extra.headers || [])],
    slipTpl: () => ({ logo: extra.salesLogo || '' }),
    esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
  };
  vm.createContext(ctx);
  vm.runInContext(fnSrc('contractLetterheadInfo') + '\n' + fnSrc('contractLetterheadHtml'), ctx);
  return ctx;
};

test('letterhead shows the company LOGO, name, address, phone and tax ID, protected from translation', () => {
  const ctx = sandbox({ company: '預設公司', invoiceTitle: '範例科技股份有限公司', regAddress: '台北市信義路 1 號', regPhone: '02-1234-5678', taxId: '12345678', companyLogo: PNG });
  const out = ctx.contractLetterheadHtml(ctx.contractLetterheadInfo());
  assert.match(out, /class="ct-letterhead"/);
  assert.ok(out.includes(`<img src="${PNG}"`), 'company LOGO printed');
  assert.match(out, /<div data-i18n-user[^>]*>範例科技股份有限公司<\/div>/, 'invoice title used as the company name');
  assert.match(out, /地址：<span data-i18n-user>台北市信義路 1 號<\/span>/);
  assert.match(out, /电话：<span data-i18n-user>02-1234-5678<\/span>/);
  assert.match(out, /纳税人识别号：<span data-i18n-user>12345678<\/span>/);
});

test('letterhead falls back to the sales print template LOGO and escapes company data', () => {
  const ctx = sandbox({ company: '<b>公司</b>' }, { salesLogo: PNG });
  const out = ctx.contractLetterheadHtml(ctx.contractLetterheadInfo());
  assert.ok(out.includes(PNG), 'sales print template LOGO reused');
  assert.ok(out.includes('&lt;b&gt;公司&lt;/b&gt;') && !out.includes('<b>公司'), 'name escaped');
  assert.doesNotMatch(out, /地址：|电话：|纳税人识别号：/, 'empty fields left out');
  const bad = sandbox({ company: 'A', companyLogo: 'javascript:alert(1)' });
  assert.doesNotMatch(bad.contractLetterheadHtml(bad.contractLetterheadInfo()), /<img/, 'unsafe LOGO ignored');
  assert.equal(bad.contractLetterheadHtml({ name: '', logo: '' }), '', 'nothing to show');
});

test('the selected multi-company print header replaces the company data, with its own LOGO only', () => {
  const ctx = sandbox({ company: '總公司', taxId: '12345678', companyLogo: PNG }, { prefs: { printHeaderId: 'ph1' }, headers: [{ id: 'ph1', name: '分店', companyName: '分店有限公司', shopAddress: '台中市', shopPhone: '04-1111', header: '服務專線 0800', logo: '' }] });
  const out = ctx.contractLetterheadHtml(ctx.contractLetterheadInfo());
  assert.ok(out.includes('分店有限公司') && out.includes('台中市') && out.includes('04-1111') && out.includes('服務專線 0800'));
  assert.ok(!out.includes('總公司') && !out.includes('12345678') && !out.includes('<img'), 'no data from the main company');
  const main = ctx.contractLetterheadHtml(ctx.contractLetterheadInfo(''));
  assert.ok(main.includes('總公司') && main.includes(PNG), 'an explicit default header id uses the company itself');
});

test('contract print, contract desk and template preview use the letterhead unless the template turns it off', () => {
  assert.match(html, /const renderBody = hid => `\$\{layout\.letterhead !== false \? contractLetterheadHtml\(contractLetterheadInfo\(hid\)\) : ''\}<div class="s-title">/);
  assert.match(html, /printFrame\(r\.no, renderBody\(undefined\), 'a4', undefined, \{ renderBody \}\)/, 'mobile print can switch the company header');
  assert.match(html, /\.letterhead!==false\?contractLetterheadHtml\(contractLetterheadInfo\(\)\):''\)\+renderContractContentHtml\(c\.content/, 'contract desk');
  const tpl = fnSrc('agVisualTemplate');
  assert.match(tpl, /\{n:'letterhead',l:'公司表头（LOGO、公司名称、地址、电话、税号）'/);
  assert.match(tpl, /letterhead:v\.letterhead!=='0'/);
  assert.match(tpl, /const lhInfo=lay\.letterhead\?contractLetterheadInfo\(\):null/);
  assert.match(html, /companyInfo: \{ \.\.\.v, logo \}/, 'LOGO saved with the company details');
});

test('server: company LOGO is validated and saved; template letterhead option persists', async t => {
  const h = await start();
  t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'purchase', 'contracts'] });
  await h.ok('PUT', '/api/settings', { companyInfo: { taxId: '12345678', logo: PNG } });
  let s = (await h.ok('GET', '/api/data')).settings;
  assert.equal(s.companyLogo, PNG);
  assert.equal(s.taxId, '12345678');
  for (const logo of ['data:image/svg+xml;base64,PHN2Zz4=', 'https://example.com/a.png', 'data:image/png;base64,' + 'A'.repeat(180000)]) {
    const r = await h.admin('PUT', '/api/settings', { companyInfo: { logo } });
    assert.equal(r.status, 400, logo.slice(0, 30));
  }
  assert.equal((await h.ok('GET', '/api/data')).settings.companyLogo, PNG, 'a rejected LOGO keeps the old one');
  await h.ok('PUT', '/api/settings', { companyInfo: { logo: '' } });
  assert.equal((await h.ok('GET', '/api/data')).settings.companyLogo, '', 'LOGO cleared');
  await h.ok('PUT', '/api/settings', { companyInfo: { taxId: '87654321' } });
  s = (await h.ok('GET', '/api/data')).settings;
  assert.equal(s.taxId, '87654321');

  const sections = [{ heading: '雙方', text: '{{company}} 與 {{party}}' }];
  const on = await h.ok('POST', '/api/contract-layouts', { name: '表頭預設', kind: '销售合同', sections, layout: { headerTitle: '', fontSize: 14, columns: 1 }, idempotencyKey: 'letterhead-on-1' });
  assert.equal(on.layout.letterhead, true, 'letterhead on by default');
  const off = await h.ok('POST', '/api/contract-layouts', { name: '無表頭', kind: '销售合同', sections, layout: { fontSize: 14, columns: 1, letterhead: false }, idempotencyKey: 'letterhead-off-1' });
  assert.equal(off.layout.letterhead, false);
});
