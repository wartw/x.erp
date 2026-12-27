// Fork guard: four-part versions (upstream version + fork revision, e.g. 2.21.5.1) must stay
// consistent across files and compare/encode correctly so every client sees revisions as updates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const code = v => { const p = v.split('.').map(Number); return p[0] * 1e6 + p[1] * 1e4 + p[2] * 100 + (p[3] || 0); };

test('version is identical in server, UI, fnOS manifest and both Android manifests', () => {
  const v = /const VERSION = '([\d.]+)'/.exec(read('src/server.js'))[1];
  assert.match(v, /^\d+\.\d+\.\d+(\.\d+)?$/);
  assert.match(read('src/index.html'), new RegExp(`id="sideVer"[^>]*>v${v.replace(/\./g, '\\.')}<`));
  assert.equal(/^version\s*=\s*(.+)$/m.exec(read('fnos/pkg/manifest'))[1].trim(), v);
  for (const f of ['android/AndroidManifest.xml', 'android-scanner/AndroidManifest.xml']) {
    const m = read(f);
    assert.equal(/android:versionName="([^"]+)"/.exec(m)[1], v, f);
    assert.equal(Number(/android:versionCode="(\d+)"/.exec(m)[1]), code(v), f + ' versionCode = a*1e6 + b*1e4 + c*100 + d');
  }
});

test('versionCode formula is the four-part one everywhere', () => {
  for (const f of ['android/build-android.ps1', 'android-scanner/build-scanner.ps1', 'android-mobile/build-mobile.ps1'])
    assert.match(read(f), /\$VersionCode = \$v\[0\] \* 1000000 \+ \$v\[1\] \* 10000 \+ \$v\[2\] \* 100 \+ \$\(if \(\$v\.Count -gt 3\) \{ \$v\[3\] \} else \{ 0 \}\)/, f);
  assert.match(read('tools/updates.mjs'), /\(vp\[0\] \|\| 0\) \* 1000000 \+ \(vp\[1\] \|\| 0\) \* 10000 \+ \(vp\[2\] \|\| 0\) \* 100 \+ \(vp\[3\] \|\| 0\)/);
  assert.ok(code('2.21.5') < code('2.21.5.1') && code('2.21.5.1') < code('2.21.6') && 22105 < code('2.21.5.1'), 'revisions sort between upstream releases; old codes upgrade');
});

test('update comparison handles the fourth part (server, fnpack, Android)', () => {
  const src = read('src/server.js');
  const body = /const cmpVer = \(a, b\) => \{([\s\S]*?)\n\};/.exec(src)[1];
  const cmpVer = new Function('a', 'b', body);
  assert.ok(cmpVer('2.21.5.1', '2.21.5') > 0);
  assert.ok(cmpVer('2.21.6', '2.21.5.1') > 0);
  assert.equal(cmpVer('2.21.5', '2.21.5.0'), 0);
  assert.ok(cmpVer('2.21.5.1', '2.21.5.2') < 0);
  assert.match(read('tools/fnpack.mjs'), /i < Math\.max\(x\.length, y\.length, 3\)/);
  assert.match(read('android/src/com/xerp/client/MainActivity.java'), /i < Math\.max\(Math\.max\(x\.length, y\.length\), 3\)/);
  assert.match(read('android-mobile/src/com/xerp/mobile/MainActivity.java'), /i < Math\.max\(Math\.max\(x\.length, y\.length\), 3\)/);
  assert.match(read('android-mobile/build-mobile.sh'), /v\[0\]\*1000000\+v\[1\]\*10000\+v\[2\]\*100\+v\[3\]/);
});

test('update check accepts the four-part versions of this fork', async t => {
  const http = await import('node:http');
  const srv = http.createServer((req, res) => res.end(JSON.stringify({ schema: 1, latest: '99.0.0.1', publishedAt: '2026-12-15T17:15:24+08:00', notes: ['n'],
    packages: { docker: { version: '99.0.0.1', kind: 'docker', image: 'ghcr.io/wartw/xerp:99.0.0.1' } } })));
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start('server', { env: { XERP_UPDATE_URL: 'http://127.0.0.1:' + srv.address().port + '/updates.json', XERP_PLAT: 'docker' } }); t.after(() => h.close());
  const r = await h.ok('GET', '/api/update/check');
  assert.equal(r.ok, true, r.error); assert.equal(r.latest, '99.0.0.1'); assert.equal(r.hasUpdate, true);
});
