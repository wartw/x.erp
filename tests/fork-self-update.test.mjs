// fork: one-click update — install, roll back with the data when the new version fails, recover from an interruption.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { readPackage, copyData, restoreData } = createRequire(import.meta.url)('../src/self-update.js');
const own = /const VERSION = '([\d.]+)'/.exec(fs.readFileSync(path.join(ROOT, 'src/server.js'), 'utf8'))[1];
const next = n => `99.0.0.${n}`, PW = 'Test-pass-123';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-selfup-')), wait = ms => new Promise(r => setTimeout(r, ms));
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
let site, siteUrl, served = {}, proc, port = 30000 + process.pid % 2500;

// Builds a release package of this very source under another version number, with optional edits.
function pack(version, edit = {}) {
  const root = path.join(tmp, 'src-' + version), out = path.join(tmp, version + '.json.gz');
  fs.cpSync(path.join(ROOT, 'src'), path.join(root, 'src'), { recursive: true }); fs.cpSync(path.join(ROOT, 'extensions'), path.join(root, 'extensions'), { recursive: true }); fs.copyFileSync(path.join(ROOT, 'Dockerfile'), path.join(root, 'Dockerfile'));
  const change = (f, fn) => fs.writeFileSync(path.join(root, 'src', f), fn(fs.readFileSync(path.join(root, 'src', f), 'utf8')));
  change('server.js', s => s.replace(`const VERSION = '${own}'`, `const VERSION = '${version}'`));
  for (const [f, fn] of Object.entries(edit)) change(f, fn);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools/pack-app.mjs'), out], { env: { ...process.env, XERP_PACK_ROOT: root }, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr);
  return fs.readFileSync(out);
}
const offer = (version, buf, extra = {}) => { served = { buf, list: { schema: 1, latest: version, notes: [], packages: { app: { version, url: siteUrl + '/app', sha256: sha(buf), size: buf.length, kind: 'app', ...extra } } } }; };
function start(dir) {
  const log = [];
  const c = spawn(process.execPath, [path.join(ROOT, 'src/portal.js'), '--data', dir, '--port', String(port), '--base-port', String(port + 3000), '--host', '127.0.0.1', '--data-locale', 'zh-TW', '--base-currency', 'TWD'],
    { env: { ...process.env, XERP_SELF_UPDATE: '1', XERP_UPDATE_ALLOW_LOCAL: '1', XERP_UPDATE_URL: siteUrl + '/updates.json', XERP_ADMIN_PASSWORD: PW, XERP_NO_DEMO: '1', XERP_UPDATE_TIMEOUT_SEC: '60' }, stdio: ['ignore', 'pipe', 'pipe'] });
  c.stdout.on('data', d => log.push(String(d))); c.stderr.on('data', d => log.push(String(d))); c.log = log; proc = c;
  return c;
}
const base = () => `http://127.0.0.1:${port}`;
const ping = async () => { try { const r = await fetch(base() + '/api/ping', { signal: AbortSignal.timeout(2000) }); return r.ok ? (await r.json()).version : ''; } catch { return ''; } };
async function until(fn, what, ms = 60000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) assert.fail(what + '\n' + proc.log.join('').slice(-2500)); await wait(150); } }
async function login(username = 'admin', password = PW) { const r = await fetch(base() + '/api/portal/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) }); return (await r.json()).token; }
async function call(token, m, u, b) { const r = await fetch(base() + u, { method: m, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: b && JSON.stringify(b) }); return { status: r.status, d: await r.json().catch(() => ({})) }; }
const open = t => call(t, 'PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'purchase', 'finance', 'parties'] });
const stop = () => proc && proc.exitCode === null ? new Promise(r => { proc.once('exit', r); proc.kill('SIGTERM'); }) : 0;
const last = async t => (await call(t, 'GET', '/api/portal/update')).d.last;

before(async () => {
  site = http.createServer((q, r) => { if (q.url === '/app') return r.end(served.buf); r.end(JSON.stringify(served.list)); });
  await new Promise(r => site.listen(0, '127.0.0.1', r)); siteUrl = `http://127.0.0.1:${site.address().port}`;
});
after(async () => { await stop(); site.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

afterEach(stop);

test('installs a new version, keeps data and sessions, and still runs it after a restart', async () => {
  const dir = path.join(tmp, 'a'); offer(next(1), pack(next(1)));
  start(dir); await until(async () => await ping() === own, 'start');
  let t = await login(); assert.ok(t); assert.equal((await open(t)).status, 200);
  const made = await call(t, 'POST', '/api/customers', { name: '更新前客戶' }); assert.equal(made.status, 200, JSON.stringify(made.d));
  assert.equal((await call('', 'GET', '/api/portal/update')).status, 401);
  assert.equal((await call(t, 'POST', '/api/portal/update/install', { version: next(1), password: 'wrong' })).status, 403);
  assert.equal((await call(t, 'POST', '/api/portal/update/install', { version: next(9), password: PW })).status, 409);
  await call(t, 'POST', '/api/users', { username: 'worker', name: 'W', password: 'Work-pass-1', role: 'user' });
  const w = await login('worker', 'Work-pass-1'); if (w) assert.equal((await call(w, 'POST', '/api/portal/update/install', { version: next(1), password: 'Work-pass-1' })).status, 403);
  const st = (await call(t, 'GET', '/api/portal/update?check=1')).d; assert.deepEqual([st.supported, st.hasUpdate, st.ready, st.latest], [true, true, true, next(1)]);
  const pid = proc.pid, r = await call(t, 'POST', '/api/portal/update/install', { version: next(1), password: PW }); assert.equal(r.status, 200, JSON.stringify(r.d));
  await until(async () => await ping() === next(1), 'new version'); assert.equal(proc.pid, pid); assert.equal(proc.exitCode, null, 'the process the platform watches stays');
  assert.equal((await last(t)).ok, true); assert.ok((await call(t, 'GET', '/api/data')).d.data.customers.some(c => c.name === '更新前客戶'));
  await stop(); start(dir); await until(async () => await ping() === next(1), 'restart uses the update');
  await stop();
  // A changed program file is not run.
  fs.appendFileSync(path.join(dir, 'app-updates', next(1), 'currency.js'), '\n//x'); start(dir); await until(async () => await ping() === own, 'falls back to the built-in version'); await stop();
});

test('a version that fails after touching the data is undone together with the data', async () => {
  const dir = path.join(tmp, 'b');
  const harm = s => s.replace("if (argv.includes('--init')) {", "if (process.env.XERP_UPDATE_TRIAL === '1') { db.exec(\"DELETE FROM docs\"); setMeta('settings', { company: 'broken' }); }\nif (argv.includes('--init')) {");
  offer(next(2), pack(next(2), { 'server.js': harm, 'portal.js': s => s.replace('  listenPortal();\n}\nfunction listenPortal(){', "  throw new Error('boom');\n}\nfunction listenPortal(){") }));
  start(dir); await until(async () => await ping() === own, 'start'); const t = await login(); await open(t);
  await call(t, 'POST', '/api/customers', { name: '不能遺失' });
  const r = await call(t, 'POST', '/api/portal/update/install', { version: next(2), password: PW }); assert.equal(r.status, 200, JSON.stringify(r.d));
  await until(() => proc.log.join('').includes('正在退回'), 'rollback'); await until(async () => await ping() === own, 'old version again');
  const l = await last(t); assert.equal(l.ok, false); assert.ok(l.error);
  assert.ok((await call(t, 'GET', '/api/data')).d.data.customers.some(c => c.name === '不能遺失'), 'data restored');
  assert.ok(!fs.existsSync(path.join(dir, 'app-updates', next(2)))); await stop();
});

test('nobody can write while a new version is on trial, and an interrupted trial is undone at the next start', async () => {
  const dir = path.join(tmp, 'c');
  offer(next(3), pack(next(3), { 'self-update.js': s => s.replace('async listening() {', "async listening() { if (held) { log('TRIAL'); await sleep(60000); }") }));
  start(dir); await until(async () => await ping() === own, 'start'); const t = await login(); await open(t);
  await call(t, 'POST', '/api/customers', { name: '中斷前客戶' });
  assert.equal((await call(t, 'POST', '/api/portal/update/install', { version: next(3), password: PW })).status, 200);
  await until(() => proc.log.join('').includes('TRIAL'), 'trial');
  const held = await call(t, 'POST', '/api/customers', { name: '試跑期間' }); assert.equal(held.status, 503); assert.equal(held.d.updating, true);
  const gone = new Promise(r => proc.once('exit', r)); proc.kill('SIGKILL'); await gone;  // power loss
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'app-updates/state.json'), 'utf8')); assert.equal(state.pending.stage, 'trial');
  const db = new DatabaseSync(path.join(dir, 'erp.db')); db.exec('DELETE FROM docs'); db.close();
  await wait(7000);  // the orphaned company server notices that its portal is gone
  start(dir); await until(async () => await ping() === own, 'old version'); assert.equal((await last(t)).ok, false);
  assert.ok((await call(t, 'GET', '/api/data')).d.data.customers.some(c => c.name === '中斷前客戶')); await stop();
});

test('changed, incomplete or foreign packages are refused before anything is stopped', async () => {
  const dir = path.join(tmp, 'd'), good = pack(next(4)); offer(next(4), good, { sha256: 'a'.repeat(64) });
  start(dir); await until(async () => await ping() === own, 'start'); const t = await login(), go = () => call(t, 'POST', '/api/portal/update/install', { version: next(4), password: PW });
  assert.equal((await go()).status, 409);
  offer(next(4), good, { url: 'https://example.com/app' }); assert.equal((await go()).status, 409);
  offer(next(4), good, { url: 'https://github.com/wartw/x.erp/releases/download/v1.0.0/xerp-app.json.gz' }); assert.equal((await go()).status, 409);
  const p = JSON.parse(zlib.gunzipSync(good)), remake = fn => { const q = structuredClone(p); fn(q); return zlib.gzipSync(JSON.stringify(q)); };
  for (const name of ['../evil.js', '/etc/x', 'a/../../x', 'app.json', 'C:\\x', 'a//b', '.hidden']) assert.throws(() => readPackage(remake(q => { q.files.push({ path: name, sha256: sha(Buffer.from('x')), data: Buffer.from('x').toString('base64') }); }), next(4)), undefined, name);
  assert.throws(() => readPackage(remake(q => { q.files[0].data = 'eA=='; }), next(4))); assert.throws(() => readPackage(good, next(5)));
  assert.throws(() => readPackage(remake(q => { q.minNode = '99.0.0'; }), next(4)), /Node/); assert.throws(() => readPackage(remake(q => { q.files = q.files.filter(f => f.path !== 'portal.js'); }), next(4)));
  offer(next(4), pack(next(4) , { 'gap-features.js': () => 'syntax error here' })); await wait(200);  // packing blocks this process past the keep-alive time; let the closed connection be noticed
  const r = await go(); assert.equal(r.status, 409); assert.match(r.d.error, /没有做任何更改/);
  assert.equal(await ping(), own); assert.equal((await call(t, 'GET', '/api/portal/update')).d.stage, ''); await stop();
});

test('database copies include every company and drop a newer journal on restore', () => {
  const dir = path.join(tmp, 'e'), other = path.join(tmp, 'e-other'), dest = path.join(dir, 'app-update-backup', 'x'); fs.mkdirSync(path.join(dir, 'backups'), { recursive: true }); fs.mkdirSync(other);
  const open = f => { const d = new DatabaseSync(f); d.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS t(v)'); return d; };
  const reg = new DatabaseSync(path.join(dir, 'registry.db')); reg.exec('CREATE TABLE companies(dir)'); reg.prepare('INSERT INTO companies VALUES(?)').run(other); reg.close();
  let a = open(path.join(dir, 'erp.db')), b = open(path.join(other, 'erp.db')); a.exec("INSERT INTO t VALUES('old')"); b.exec("INSERT INTO t VALUES('old')"); a.close(); b.close(); fs.writeFileSync(path.join(dir, 'backups', 'big.db'), 'x');
  copyData(dir, dest); assert.ok(!fs.readdirSync(dest).some(n => n.includes('big')));
  a = open(path.join(dir, 'erp.db')); a.exec("UPDATE t SET v='new'"); fs.copyFileSync(path.join(dir, 'erp.db-wal'), path.join(tmp, 'wal')); a.close(); b = open(path.join(other, 'erp.db')); b.exec("UPDATE t SET v='new'"); b.close(); fs.copyFileSync(path.join(tmp, 'wal'), path.join(dir, 'erp.db-wal'));
  restoreData(dest);
  for (const d of [dir, other]) { const x = new DatabaseSync(path.join(d, 'erp.db')); assert.equal(x.prepare('SELECT v FROM t').get().v, 'old'); x.close(); }
});
