// fork: built-in help is local, in Traditional Chinese, and only names pages and buttons that exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { start } from './helpers/open-api.mjs';
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const HTML = read('src/index.html'), E = JSON.parse(read('src/help-tw.json')), TW = JSON.parse(read('src/vendor/i18n-zh-TW.json'));
test('entries are complete, unique and link to real pages', () => {
  assert.ok(E.length > 70); assert.equal(new Set(E.map(e => e.id)).size, E.length); assert.equal(new Set(E.map(e => e.title)).size, E.length);
  const pages = new Set([...HTML.slice(HTML.indexOf('const NAV = ['), HTML.indexOf('const PAGES =')).matchAll(/\{id:'(\w+)'/g)].map(m => m[1]));
  for (const e of E) { assert.ok(e.cat && e.title && e.keys && e.steps.length, e.id); if (e.page) assert.ok(pages.has(e.page), e.id + ' ' + e.page); }
});
test('every quoted label exists in the Traditional interface', () => {
  const ui = Object.values(TW).join('\n'), sample = new Set(['食品飲料/飲品/礦泉水']);
  for (const e of E) for (const m of e.steps.join(' ').matchAll(/「([^」]+)」/g)) { if (sample.has(m[1])) continue;
    for (const run of m[1].match(/[\u4e00-\u9fff]+/g) || []) assert.ok(ui.includes(run), `${e.id}: ${m[1]}`); }
});
test('text is Traditional and free of paid or cloud features', () => {
  const text = JSON.stringify(E);
  assert.doesNotMatch(text, /[们这为时会开关单货仓发业务选择确认设权还导报销员请审状态记录点签数据网络证码门户进条红约级纪纬练组织细终经结给统绝绩续维缩缴罢职联聪见规视觉览计订认讨让训议讯许论访评识诉词译试话询该详语误说课谁调谈谢贝负贡财责败账质贩贪贫购费贷贸资赖赚赠赢车转轮软轻载较辑输边过迁运远连迟适递遗邮]/u);
  assert.doesNotMatch(text, /zhaoyoucai|DeepSeek|微信|支付寶|AI 助手/);
});
test('search: every word must match, title first', () => {
  const ctx = vm.createContext({}), i = HTML.indexOf('function helpSearch'); vm.runInContext(HTML.slice(i, HTML.indexOf('\n}\n', i) + 2), ctx);
  const ids = q => [...ctx.helpSearch(E, q)].map(e => e.id);
  assert.equal(ids('盤點')[0], 'stock-check'); assert.equal(ids('客戶 退貨')[0], 'sales-return'); assert.ok(ids('一鍵更新').includes('update-oneclick'));
  assert.ok(ids('薪水').includes('hr-payroll')); assert.deepEqual(ids('不存在的字詞xyz'), []); assert.equal(ids('  ').length, E.length);
});
test('served to signed-in users only, and packaged everywhere', async t => {
  const h = await start(); t.after(() => h.close());
  assert.equal((await h.ok('GET', '/api/help')).entries.length, E.length);
  assert.equal((await h.admin('GET', '/api/help', undefined, null)).status, 401);
  for (const f of ['Dockerfile', '.dockerignore', 'windows/build-windows.ps1', 'fnos/build-fnos.ps1']) assert.match(read(f), /help-tw\.json/, f);
});
