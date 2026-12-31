// fork: automatic update check — the gateway reads this fork's update list at start and once a day, tells global
// administrators about a newer version, and can be turned off. It never downloads or installs anything by itself.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const own = /const VERSION = '([\d.]+)'/.exec(fs.readFileSync(path.join(ROOT, 'src/server.js'), 'utf8'))[1];
const PW = 'Test-pass-123', tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-autocheck-')), wait = ms => new Promise(r => setTimeout(r, ms));
let site, siteUrl, latest = own, hits = 0, proc, port = 33000 + process.pid % 2500;

function start(dir, env = {}) {
  const log = [];
  const c = spawn(process.execPath, [path.join(ROOT, 'src/portal.js'), '--data', dir, '--port', String(port), '--base-port', String(port + 3000), '--host', '127.0.0.1'],
    { env: { ...process.env, XERP_SELF_UPDATE: '0', XERP_UPDATE_ALLOW_LOCAL: '1', XERP_UPDATE_URL: siteUrl + '/updates.json', XERP_ADMIN_PASSWORD: PW, XERP_NO_DEMO: '1', XERP_UPDATE_AUTO_DELAY_MS: '0', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  c.stdout.on('data', d => log.push(String(d))); c.stderr.on('data', d => log.push(String(d))); c.log = log; proc = c;
  return c;
}
const base = () => `http://127.0.0.1:${port}`;
const ping = async () => { try { const r = await fetch(base() + '/api/ping', { signal: AbortSignal.timeout(2000) }); return r.ok ? (await r.json()).version : ''; } catch { return ''; } };
async function until(fn, what, ms = 60000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) assert.fail(what + '\n' + proc.log.join('').slice(-2500)); await wait(150); } }
async function login(username = 'admin', password = PW) { const r = await fetch(base() + '/api/portal/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) }); return (await r.json()).token; }
async function call(token, m, u, b) { const r = await fetch(base() + u, { method: m, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: b && JSON.stringify(b) }); return { status: r.status, d: await r.json().catch(() => ({})) }; }
const stop = () => proc && proc.exitCode === null ? new Promise(r => { proc.once('exit', r); proc.kill('SIGTERM'); }) : 0;
const auto = async t => (await call(t, 'GET', '/api/portal/update')).d.auto;

before(async () => {
  site = http.createServer((q, r) => { hits++; r.end(JSON.stringify({ schema: 1, latest, notes: [], packages: { app: { version: latest, url: siteUrl + '/app', sha256: '0'.repeat(64), size: 1, kind: 'app' } } })); });
  await new Promise(r => site.listen(0, '127.0.0.1', r)); siteUrl = `http://127.0.0.1:${site.address().port}`;
});
after(async () => { await stop(); site.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
afterEach(stop);

test('checks by itself at start, tells global admins about a newer version and installs nothing', async () => {
  const dir = path.join(tmp, 'a'); latest = '99.0.0.1'; hits = 0;
  start(dir); await until(async () => await ping() === own, 'start');
  const t = await login(); assert.ok(t);
  const a = await until(async () => { const x = await auto(t); return x && x.checkedAt ? x : null; }, 'automatic check');
  assert.deepEqual([a.enabled, a.allowed, a.hasUpdate, a.latest, a.error], [true, true, true, '99.0.0.1', '']);
  assert.ok(hits >= 1);
  assert.ok(proc.log.join('').includes('发现新版本 v99.0.0.1'), 'the log says so too');
  assert.equal(await ping(), own, 'nothing was installed');
  assert.equal(fs.existsSync(path.join(dir, 'app-updates', '99.0.0.1')), false);
  // Only global administrators can read or change it.
  assert.equal((await call('', 'PUT', '/api/portal/update/auto', { enabled: false })).status, 401);
  assert.equal((await call(t, 'PUT', '/api/portal/update/auto', { enabled: 'no' })).status, 400);
  await call(t, 'POST', '/api/users', { username: 'worker', name: 'W', password: 'Work-pass-1', role: 'user' });
  const w = await login('worker', 'Work-pass-1');
  if (w) { assert.equal((await call(w, 'PUT', '/api/portal/update/auto', { enabled: false })).status, 403); assert.equal((await call(w, 'GET', '/api/portal/update')).status, 403); }
  // Turned off: no notice and no more requests; turned on again: checks right away.
  const off = await call(t, 'PUT', '/api/portal/update/auto', { enabled: false });
  assert.equal(off.status, 200); assert.deepEqual([off.d.enabled, off.d.hasUpdate], [false, true]);
  await stop(); hits = 0; start(dir); await until(async () => await ping() === own, 'restart');
  const t2 = await login(); await wait(1500);
  assert.equal((await auto(t2)).enabled, false, 'the choice is kept');
  assert.equal(hits, 0, 'nothing is fetched while it is off');
  latest = own;
  const on = await call(t2, 'PUT', '/api/portal/update/auto', { enabled: true });
  assert.equal(on.status, 200); assert.deepEqual([on.d.enabled, on.d.hasUpdate, on.d.latest], [true, false, own]);
  assert.ok(hits >= 1);
});

test('a failed check keeps the last result and says why; the environment can turn it off', async () => {
  const dir = path.join(tmp, 'b'); latest = 'not-a-version'; hits = 0;
  start(dir, { XERP_UPDATE_REPO: 'xerp-test-none/none' }); await until(async () => await ping() === own, 'start');
  const t = await login();
  const a = await until(async () => { const x = await auto(t); return x && x.checkedAt ? x : null; }, 'automatic check');
  assert.equal(a.hasUpdate, false); assert.ok(a.error, 'the error is shown');
  await stop(); hits = 0;
  start(dir, { XERP_UPDATE_AUTO_CHECK: '0' }); await until(async () => await ping() === own, 'start without the check');
  const t2 = await login(); await wait(1500);
  const b = await auto(t2); assert.deepEqual([b.enabled, b.allowed], [false, false]);
  assert.equal((await call(t2, 'PUT', '/api/portal/update/auto', { enabled: true })).status, 403);
  assert.equal(hits, 0);
});

test('the page shows the notice only to global administrators and leads to the existing update card', () => {
  const html = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  for (const name of ['updateAutoRender', 'updateAutoLoad', 'updateNoticeShow', 'updateNoticeCheck']) assert.ok(html.includes('function ' + name + '('), name);
  assert.match(html, /if \(!PORTAL \|\| !PORTAL_ADMIN\) return updateNoticeShow\(null\)/);
  assert.match(html, /updNoticeGo: \(\) => \{ ui\.setTab = 'general'; go\('settings'\);[^\n]*updateCheck\(\)/);
  assert.match(html, /if \(typeof updateNoticeCheck === 'function'\) updateNoticeCheck\(\);/);
  assert.ok(!/updNotice[^\n]*\/api\/portal\/update\/install/.test(html), 'the notice never installs by itself');
});

test('the scanner app checks like the main app: own release only, once a day, SHA-256, system asks before installing', () => {
  const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const u = read('android-scanner/src/com/xerp/scanner/UpdateChecker.java');
  assert.match(u, /UPDATE_REPO = "wartw\/x\.erp"/);
  assert.match(u, /raw\.githubusercontent\.com\/" \+ UPDATE_REPO \+ "\/main\/updates\.json/);
  assert.match(u, /if \(!url\.startsWith\(UPDATE_PKG_PREFIX\)\)/);
  assert.match(u, /PACKAGE_KEY = "scanner"/);
  assert.match(u, /< DAY\) return;/);
  assert.match(u, /sha256\(file\)\.equalsIgnoreCase\(sha\)/);
  assert.match(u, /Intent\.ACTION_VIEW/);
  assert.doesNotMatch(u, /PackageInstaller|INSTALL_PACKAGES"/, 'no silent install');
  assert.match(read('android-scanner/src/com/xerp/scanner/MainActivity.java'), /UpdateChecker\.autoCheck\(this\)/);
  assert.match(read('android-scanner/src/com/xerp/scanner/SettingsTab.java'), /UpdateChecker\.check\(act, true\)/);
  const m = read('android-scanner/AndroidManifest.xml');
  assert.match(m, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
  assert.match(m, /android:authorities="com\.xerp\.scanner\.updates"[\s\S]*?android:exported="false"/);
  const ups = JSON.parse(read('updates.json'));
  assert.ok(ups.packages.scanner && ups.packages.scanner.versionCode, 'updates.json lists the scanner app with its versionCode');
});

test('the browser extension tells the user when the server carries a newer extension', () => {
  const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
  assert.match(read('src/server.js'), /plugin-ping'[\s\S]{0,200}extensionVersion: bundledExtensionVersion\(\)/);
  const js = read('extensions/xerp-order-importer/popup.js');
  assert.match(js, /function showExtUpdate\(serverVer\)/);
  assert.match(js, /cmpVer\(serverVer, own\) <= 0/);
  assert.match(read('extensions/xerp-order-importer/popup.html'), /id="extUpdate"/);
  // The same comparison as the page uses: 1.10 is newer than 1.9.
  const cmp = new Function(js.match(/function cmpVer[\s\S]*?\n}\n/)[0] + 'return cmpVer;')();
  assert.ok(cmp('1.10.0', '1.9.0') > 0); assert.equal(cmp('1.2.0', '1.2'), 0); assert.ok(cmp('1.2.0', '1.2.1') < 0);
});
