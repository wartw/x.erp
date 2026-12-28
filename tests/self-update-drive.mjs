// CI helper (.github/workflows/self-update.yml): makes test packages and drives one-click update on a running server.
//   node tests/self-update-drive.mjs pack <dir>                 -> <dir>/good.gz (99.0.0.1), bad.gz (99.0.0.2), serve.mjs
//   node tests/self-update-drive.mjs run <baseUrl> <password>   -> installs good (must succeed), then bad (must be undone)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), [mode, a, pw] = process.argv.slice(2);
const wait = ms => new Promise(r => setTimeout(r, ms)), die = m => { console.error('FAILED: ' + m); process.exit(1); };
if (mode === 'pack') {
  fs.mkdirSync(a, { recursive: true }); const list = {};
  for (const [name, version, bad] of [['good', '99.0.0.1', 0], ['bad', '99.0.0.2', 1]]) {
    const src = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-pack-')), out = path.join(a, name + '.gz');
    for (const d of ['src', 'extensions', 'Dockerfile']) fs.cpSync(path.join(ROOT, d), path.join(src, d), { recursive: true });
    const edit = (f, x, y) => { const p = path.join(src, 'src', f), s = fs.readFileSync(p, 'utf8'); if (!s.match(x)) die('cannot edit ' + f); fs.writeFileSync(p, s.replace(x, y)); };
    edit('server.js', /const VERSION = '[\d.]+'/, `const VERSION = '${version}'`);
    if (bad) edit('portal.js', /async function boot\(\) \{/, "async function boot() { throw new Error('test: does not start');");
    if (spawnSync(process.execPath, [path.join(ROOT, 'tools/pack-app.mjs'), out], { env: { ...process.env, XERP_PACK_ROOT: src }, stdio: 'inherit' }).status) die('pack');
    const buf = fs.readFileSync(out);
    list[name] = { schema: 1, latest: version, notes: [], packages: { app: { version, kind: 'app', url: `http://127.0.0.1:8799/${name}.gz`, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') } } };
  }
  fs.writeFileSync(path.join(a, 'good.json'), JSON.stringify(list.good)); fs.writeFileSync(path.join(a, 'bad.json'), JSON.stringify(list.bad));
  // Offers the good package until it is the running version, then the bad one.
  fs.writeFileSync(path.join(a, 'serve.mjs'), `import http from 'node:http';import fs from 'node:fs';const d=process.argv[2];http.createServer((q,r)=>{const v=/x\\.erp\\/([\\d.]+)/.exec(q.headers['user-agent']||'')?.[1];const f=q.url==='/updates.json'?(v==='99.0.0.1'?'bad.json':'good.json'):q.url.slice(1);try{r.end(fs.readFileSync(d+'/'+f.replace(/[^\\w.]/g,'')))}catch{r.statusCode=404;r.end()}}).listen(8799,'127.0.0.1');\n`);
} else {
  const ping = async () => { try { const r = await fetch(a + '/api/ping', { signal: AbortSignal.timeout(3000) }); return r.ok ? (await r.json()).version : ''; } catch { return ''; } };
  const call = async (t, m, u, b) => { const r = await fetch(a + u, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t }, body: b && JSON.stringify(b) }); return { ok: r.ok, d: await r.json().catch(() => ({})) }; };
  const until = async (fn, what) => { for (let i = 0; i < 360; i++) { const v = await fn().catch(() => null); if (v) return v; await wait(500); } die(what); };
  const first = await until(ping, 'server did not start');
  const login = await call('', 'POST', '/api/portal/login', { username: 'admin', password: pw }), t = login.d.token || die('login ' + JSON.stringify(login.d));
  await call(t, 'PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'purchase', 'finance', 'parties'] });
  const made = await call(t, 'POST', '/api/customers', { name: 'kept' }); if (!made.ok) die('customer ' + JSON.stringify(made.d));
  const status = async () => (await call(t, 'GET', '/api/portal/update')).d;
  const kept = async () => (await call(t, 'GET', '/api/data')).d.data.customers.some(c => c.name === 'kept');
  const go = async v => { const r = await call(t, 'POST', '/api/portal/update/install', { version: v, password: pw }); if (!r.ok) die('install ' + JSON.stringify(r.d)); };
  console.log('running', first, JSON.stringify(await status()));
  await go('99.0.0.1'); await until(async () => await ping() === '99.0.0.1' && (await status()).last?.ok === true, 'update did not finish'); if (!await kept()) die('data lost');
  console.log('updated to 99.0.0.1, data and session kept');
  await go('99.0.0.2'); await until(async () => await ping() === '99.0.0.1' && (await status()).last?.to === '99.0.0.2', 'did not go back'); const l = (await status()).last;
  if (l.ok || !await kept()) die('rollback ' + JSON.stringify(l)); console.log('failed version undone:', l.error);
}
