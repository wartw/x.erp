// Fork: the Android apps are built in Traditional Chinese (tools/zh-tw-android.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { KEEP, convertJava, convertXml, missing } from '../tools/zh-tw-android.mjs';

const root = path.resolve(import.meta.dirname, '..');
const cat = JSON.parse(fs.readFileSync(path.join(root, 'tools/android-zh-TW.json'), 'utf8'));

test('the catalog covers every Chinese string of both apps (run gen after upstream adds texts)', () => {
  assert.deepEqual(missing(cat), []);
});

// A display text of the scanner that mentions stocktaking, from the catalog.
const PD = Object.keys(cat).find(k => k.includes('盘点') && k !== '盘点中' && cat[k] !== k);
test('literals compared with server data stay; display text and comments are handled', () => {
  const src = [
    '// 注释保留',
    'if ("盘点中".equals(d.status)) t.setText("' + PD + '");',
    'if (!co.contains("示例") && !"默认公司".equals(co)) title.setText("连接超时");'
  ].join('\n');
  const out = convertJava(src, cat);
  assert.match(out, /^\/\/ 注释保留/, 'comments untouched');
  assert.match(out, /"盘点中"\.equals/, 'status compared with server data stays');
  assert.ok(out.includes('"' + cat[PD] + '"') && cat[PD] !== PD, 'display text converted');
  assert.match(out, /contains\("示例"\)/);
  assert.match(out, /"預設公司"\.equals/, 'the default company name matches the renamed server value');
  assert.match(out, /"連線逾時"/);
  assert.equal(convertXml('<string name="a">' + PD + '</string>', cat), '<string name="a">' + cat[PD] + '</string>');
});

// Every Chinese literal used in a comparison was reviewed: either kept (server data) or safe to convert.
const REVIEWED = new Set([
  ...KEEP,
  '默认公司',   // server renames it to 預設公司 (portal.js), which the converted literal matches
  '实盘',       // compared with a label the app builds itself from the same converted text
  '箱', '件'    // unit names; the same characters in both scripts
]);
test('no new comparison with Chinese text slipped in without review', () => {
  const found = new Set();
  for (const app of ['android', 'android-scanner']) {
    const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.java') ? [path.join(d, e.name)] : []);
    for (const f of walk(path.join(root, app, 'src'))) {
      const text = fs.readFileSync(f, 'utf8');
      for (const m of text.matchAll(/"([^"\n]*[一-鿿][^"\n]*)"\s*\.equals\(|(?:equals|contains|startsWith|endsWith|indexOf|equalsIgnoreCase)\(\s*"([^"\n]*[一-鿿][^"\n]*)"|case\s+"([^"\n]*[一-鿿][^"\n]*)"\s*:/g)) found.add(m[1] ?? m[2] ?? m[3]);
    }
  }
  const unreviewed = [...found].filter(x => !REVIEWED.has(x));
  assert.deepEqual(unreviewed, [], 'review these: keep (add to KEEP in tools/zh-tw-android.mjs) or mark safe in REVIEWED');
});

test('both build scripts convert before compiling', () => {
  for (const f of ['android/build-android.ps1', 'android-scanner/build-scanner.ps1']) {
    const s = fs.readFileSync(path.join(root, f), 'utf8');
    assert.match(s, /zh-tw-android\.mjs'\) apply/, f);
    assert.match(s, /Get-ChildItem "\$B\\src-tw", "\$B\\gen"/, f + ' compiles the converted sources');
    assert.doesNotMatch(s, /Get-ChildItem \(Join-Path \$(App|And) 'src'\)/, f + ' does not compile the originals');
  }
});

test('server error messages in Traditional Chinese when the app asks for zh-TW', async t => {
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start(); t.after(() => h.close());
  const login = headers => fetch(h.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ username: 'admin', password: 'wrong-pass-1' }) }).then(r => r.json());
  const plain = await login({}), tw = await login({ 'X-Xerp-Lang': 'zh-TW' });
  assert.match(plain.error, /用户名或密码错误/, 'unchanged without the header');
  assert.match(tw.error, /使用者名稱或密碼錯誤/, 'converted with the header');
  assert.match(fs.readFileSync(path.join(root, 'android-scanner/src/com/xerp/scanner/ApiClient.java'), 'utf8'), /setRequestProperty\("X-Xerp-Lang", "zh-TW"\)/);
});
