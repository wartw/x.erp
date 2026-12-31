// Fork: contract templates and contracts built from documents show Traditional Chinese in a Taiwan install.
// The visual template editor puts its default blocks into inputs, which the runtime translation skips,
// so they go through uiDefault(); contracts built from documents store their built-in text, so the
// server converts it with twD() under --data-locale zh-TW.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { start } from './helpers/open-api.mjs';

const require = createRequire(import.meta.url);
const createI18n = require('../src/vendor/i18n.js');
const catalog = JSON.parse(fs.readFileSync(new URL('../src/vendor/i18n-zh-TW.json', import.meta.url), 'utf8'));
const html = fs.readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
const SIMPLIFIED = /[们这来说过还开关门问题电话实现给写买卖东单红时会个为发联货编签约务与额运费总条请结违责双应]/;

test('visual contract template editor: default blocks are shown in the interface language', async () => {
  const fn = html.match(/function agVisualTemplate\(template\)\{[\s\S]*?\n\}/)?.[0];
  assert.ok(fn, 'agVisualTemplate found');
  const agUi = fn.match(/const agUi=[^\n]*;/)?.[0];
  assert.ok(agUi, 'defaults go through agUi');
  const defaults = fn.match(/\|\|(\[\{heading:'合同信息'[\s\S]*?\]\.map\(s=>\(\{heading:agUi\(s\.heading\),text:agUi\(s\.text\)\}\)\))\);/)?.[1];
  assert.ok(defaults, 'default sections are mapped through agUi');
  assert.match(fn, /sections\.push\(\{heading:agUi\('新条款'\)/, 'a newly added block is titled in the interface language');

  const i18n = createI18n({ catalog, languages: { 'zh-TW': { join: '', punct: false } } });
  await i18n.setLanguage('zh-TW');
  const ctx = { globalThis: { XerpI18n: i18n } };
  vm.createContext(ctx);
  const uiDefault = html.match(/const uiDefault = [^\n]*/)[0];
  const run = () => JSON.parse(vm.runInContext(`(() => { ${uiDefault}\n${agUi}\nreturn JSON.stringify(${defaults}); })()`, ctx));
  const sections = run();
  assert.deepEqual(sections.map(s => s.heading), ['合約資訊', '業務與金額', '約定條款']);
  const text = sections.map(s => s.text).join('\n');
  for (const w of ['聯絡電話', '收貨地址', '合約編號', '簽訂日期', '關聯單據', '運費', '合約總額', '雙方約定'])
    assert.ok(text.includes(w), `default text uses ${w}`);
  for (const s of sections) {
    assert.doesNotMatch(s.heading, SIMPLIFIED, s.heading);
    assert.doesNotMatch(s.text, SIMPLIFIED, s.text);
  }
  for (const v of ['{{company}}', '{{party}}', '{{partyPhone}}', '{{partyAddress}}', '{{no}}', '{{date}}', '{{orderNo}}', '{{itemsTable}}', '{{shippingFee}}', '{{deposit}}', '{{amount}}'])
    assert.ok(text.includes(v), `${v} kept as is`);

  // Simplified interface: the original wording, unchanged.
  await i18n.setLanguage('zh-CN');
  const cn = run();
  assert.equal(cn[0].heading, '合同信息');
  assert.ok(cn[0].text.includes('联系电话'));
});

test('zh-TW: a contract built from documents stores Traditional built-in text', async t => {
  const h = await start('server', { env: { XERP_NO_DEMO: '', XERP_DATA_LOCALE: 'zh-TW' } });
  t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'purchase', 'parties', 'finance', 'agri'] });
  const d = (await h.ok('GET', '/api/data')).data;
  const sale = (d.sales || []).find(o => o.status !== '已作废');
  assert.ok(sale, 'demo has a sales order');
  const c = await h.ok('POST', '/api/contracts/from-documents', { links: [{ kind: 'sales', id: sale.id }], timing: 'after', idempotencyKey: 'fork-contract-zh-tw-1' });
  assert.ok(c.title.endsWith('銷售合約'), c.title);
  assert.ok(c.content.includes('關聯單據'), 'uses 關聯單據');
  assert.ok(c.content.includes('來源單號') && c.content.includes('商品名稱'), 'table header is Traditional');
  assert.ok(!c.content.includes('关联单据') && !c.content.includes('来源单号'), 'no Simplified built-in text');
  assert.equal(c.kind, '销售合同', 'the contract type stays the stored enum value');
});
