// Fork: defaults the system creates follow the interface language without breaking the logic that uses them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');

test('the first admin account name is interface text, not protected business data', () => {
  assert.match(html, /setBusinessValues\(values\.filter\(v=>!I18N_SYSTEM_NAMES\.has\(v\)\)\)/);
  const names = vm.runInNewContext(html.match(/const I18N_SYSTEM_NAMES=new Set\(\[[^\]]*\]\);/)[0] + 'I18N_SYSTEM_NAMES');
  assert.ok(names.has('管理员'));
});

test('print signature labels: Traditional labels auto-fill, an untouched default is saved as the original', () => {
  const pick = re => { const m = html.match(re); assert.ok(m, String(re)); return m[0]; };
  const ctx = { globalThis: { XerpI18n: { text: s => s.replace(/制单/g, '製單').replace(/经手/g, '經手').replace(/仓管/g, '倉管').replace(/领用/g, '領用').replace(/收货人/g, '收貨人') } } };
  vm.createContext(ctx);
  vm.runInContext(pick(/const SLIP_KINDS = \{[\s\S]*?\n\};/) + '\n' + pick(/const uiDefault = [^\n]*/) + '\n' + pick(/const fromUiDefault = [^\n]*/) + '\n' + pick(/const SIGN_TW = [^\n]*/) + '\nthis.r={SLIP_KINDS,uiDefault,fromUiDefault,SIGN_TW};', ctx);
  const { SLIP_KINDS, uiDefault, fromUiDefault, SIGN_TW } = ctx.r;
  const out = SLIP_KINDS.out.signs;
  assert.equal(uiDefault(out), '製單，經手，倉管，領用 / 收貨人', 'the input shows the interface language');
  assert.equal(fromUiDefault(uiDefault(out)), out, 'saved untouched: the original labels, so auto-fill keeps working');
  assert.equal(fromUiDefault('製單，主管'), '製單，主管', 'a customised value is kept as typed');
  assert.equal(SIGN_TW['製單'], '制单'); assert.equal(SIGN_TW['經手人'], '经手人');
  assert.match(html, /for \(const \[k, v\] of Object\.entries\(typeof SIGN_TW !== 'undefined' \? SIGN_TW : \{\}\)\) if \(!\(k in auto\) && v in auto\) auto\[k\] = auto\[v\];/);
});
