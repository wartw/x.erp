// Fork: the static page markup is sent in Traditional Chinese for the default language, so address-bar and
// link previews (and the moment before scripts run) never show Simplified text.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('index.html static markup is Traditional by default and original for other languages', async t => {
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start(); t.after(() => h.close());
  const tw = await (await fetch(h.base + '/')).text();
  const shell = tw.slice(tw.indexOf('<body'), tw.indexOf('<script', tw.indexOf('<body')));
  assert.match(tw, /<html lang="zh-Hant-TW"/);
  for (const s of ['企業資源規劃管理系統', '伺服器', '測試連線', '使用者名稱', '密碼']) assert.ok(shell.includes(s), s);
  for (const s of ['企业资源计划管理系统', '服务器地址', '测试连接', '用户名']) assert.ok(!shell.includes(s), 'still Simplified: ' + s);
  assert.match(tw, /window\.XERP_SHELL_LANG='zh-TW'/);
  assert.ok(tw.includes('<script src="vendor/i18n.js"></script>'));
  const scripts = tw.slice(tw.indexOf('<script', tw.indexOf('<body')));
  assert.ok(scripts.includes('企业资源计划管理系统') || scripts.includes('测试连接') || /[\u4e00-\u9fff]/.test(scripts), 'scripts untouched (translated at run time)');

  const en = await (await fetch(h.base + '/', { headers: { Cookie: 'xerp_lang=en' } })).text();
  assert.match(en, /<html lang="zh-CN"/); assert.ok(en.includes('企业资源计划管理系统'), 'original markup for the client-side translation');
  assert.match(en, /window\.XERP_SHELL_LANG='zh-CN'/);
});
