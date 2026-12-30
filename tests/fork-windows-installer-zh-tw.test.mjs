// Fork: everything the Windows installer shows is Traditional Chinese, and an upgrade over an older Simplified install
// leaves no shortcut behind twice. The wizard itself is driven on a real Windows by tests/windows-installer-drive.ps1.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const win = f => fs.readFileSync(new URL('../windows/' + f, import.meta.url), 'utf8');
const iss = win('xerp.iss'), build = win('build-windows.ps1'), isl = win('ChineseTraditional.isl'), rec = win('win-admin-recovery.js');
const drive = fs.readFileSync(new URL('./windows-installer-drive.ps1', import.meta.url), 'utf8');
const cn = new RegExp(drive.match(/\$cn = '(\[[^']+\])'/)[1]); // the same list the real-machine check uses
const shown = (src, comment) => src.split('\n').filter(l => !comment.test(l));

test('installer texts are Traditional Chinese', () => {
  const lines = [
    ...shown(iss, /^\s*(;|\/\/|Type: files;)/), ...shown(build, /^\s*#/), ...shown(isl, /^\s*;/),
    ...shown(rec, /^\s*(\/\/|\*|\/\*)/).map(l => l.replace(/\s\/\/ .*$/, '')).filter(l => !/\\u[0-9a-f]{4}/.test(l)),
  ];
  assert.deepEqual(lines.filter(l => cn.test(l)), []);
  assert.match(iss, /MessagesFile: "\{#StageDir\}\\ChineseTraditional\.isl"/);
  assert.match(build, /ChineseTraditional\.isl/);
  assert.match(isl, /LanguageID=\$0404/);
  assert.ok(!fs.existsSync(new URL('../windows/ChineseSimplified.isl', import.meta.url)));
});

test('an upgrade replaces the old Simplified shortcuts and keeps the identity of the app', () => {
  assert.match(iss, /AppId=\{\{6A7E2C51-3B9D-4F0A-9E21-58C4D7B0A3F2\}/);
  const del = iss.slice(iss.indexOf('[InstallDelete]'), iss.indexOf('[Dirs]'));
  for (const n of ['\u6253\u5f00 x.erp.url', '\u6570\u636e\u76ee\u5f55.lnk', '\u4f7f\u7528\u8bf4\u660e.lnk', '\u5378\u8f7d x.erp.lnk']) assert.ok(del.includes(`{autoprograms}\\x.erp\\${n}"`), n);
  assert.ok(del.includes('{app}\\\u4f7f\u7528\u8bf4\u660e.txt"'));
  const icons = [...iss.matchAll(/^Name: "\{autoprograms\}\\x\.erp\\([^"]+)"/gm)].map(m => m[1]);
  assert.deepEqual(icons, ['開啟 x.erp', '資料存放位置', '使用說明', '解除安裝 x.erp']);
  assert.ok(build.includes("'使用說明.txt'"));
});

test('English errors from the ASCII-only service script are shown in Chinese', () => {
  const ps1 = win('xerp-service.ps1');
  assert.ok(!/[^\x00-\x7f]/.test(ps1));
  assert.match(iss, /InspectErrorText := ErrorTextTw\(/);
  assert.match(iss, /ErrorOut := ErrorTextTw\(GetKvValue\(ResLines, 'CODE'\)/);
});
