// Fork: one-click update inside the application (Docker, fnOS and Windows).
// The files that came with the image / package are never changed. A new version is unpacked into its own folder and
// a small supervisor (the process the platform started) runs it instead of the built-in one:
//   stop -> copy the databases -> start the new version with requests held back -> it reports healthy -> open it.
// If it does not get healthy, the databases are copied back and the previous version is started again.
// Trust: the list comes from this fork's own repository over HTTPS, the package must be a release asset of exactly that
// version, and its SHA-256 (and that of every file in it) must match. Nothing is installed without an administrator.
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');

const MB = 1024 * 1024, MAX_PACKAGE = 60 * MB, MAX_UNPACKED = 200 * MB, KEEP = 2;
const REPO = (process.env.XERP_UPDATE_REPO || 'wartw/x.erp').replace(/[^\w.\-/]/g, '');
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isVer = v => /^\d+\.\d+\.\d+(?:\.\d+)?$/.test(String(v || ''));
const cmpVer = (a, b) => {
  const x = String(a || '').split('.').map(Number), y = String(b || '').split('.').map(Number);
  for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
};
const versionOf = dir => {
  const fd = fs.openSync(path.join(dir, 'server.js'), 'r');
  try { const b = Buffer.alloc(8192), n = fs.readSync(fd, b, 0, b.length, 0); return (/const VERSION = '([\d.]+)'/.exec(b.toString('utf8', 0, n)) || [])[1] || ''; }
  finally { fs.closeSync(fd); }
};
// Off unless the platform is one where the program is a long-running service (or it is asked for explicitly).
const enabled = () => process.env.XERP_DEMO !== '1' && process.env.XERP_SELF_UPDATE !== '0' &&
  (process.env.XERP_SELF_UPDATE === '1' || process.env.XERP_PLAT === 'docker' || !!process.env.TRIM_PKGVAR || process.platform === 'win32');
// Windows runs as SYSTEM and any local user may create files under ProgramData, so code stays in the program folder there.
const rootOf = (builtin, dataDir) => path.join(process.platform === 'win32' ? builtin : dataDir, 'app-updates');
const backupRootOf = dataDir => path.join(dataDir, 'app-update-backup');
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
function writeJson(f, o) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + '.tmp', fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, JSON.stringify(o, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, f);
}
const remove = p => { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} };

/* ---------- package: gzipped JSON { format, version, minNode, files: [{ path, sha256, data }] } ---------- */
const SAFE_PATH = /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[\w][\w.\-]*(?:\/[\w][\w.\-]*)*$/;
function readPackage(buf, version) {
  let p;
  try { p = JSON.parse(zlib.gunzipSync(buf, { maxOutputLength: MAX_UNPACKED })); } catch { throw new Error('更新包已损坏'); }
  if (!p || p.format !== 1 || p.version !== version || !Array.isArray(p.files)) throw new Error('更新包格式不正确');
  if (p.minNode && cmpVer(process.versions.node, p.minNode) < 0) throw new Error(`新版本需要 Node.js ${p.minNode} 或更新版本，请改用重新安装或拉取映像的方式更新`);
  const seen = new Set();
  const files = p.files.map(f => {
    if (!f || !SAFE_PATH.test(String(f.path)) || f.path === 'app.json' || seen.has(f.path.toLowerCase())) throw new Error('更新包内的文件名不正确');
    seen.add(f.path.toLowerCase());
    const data = Buffer.from(String(f.data), 'base64');
    if (sha256(data) !== f.sha256) throw new Error('更新包内的文件校验失败');
    return { path: f.path, sha256: f.sha256, data };
  });
  for (const need of ['portal.js', 'server.js', 'index.html', 'self-update.js']) if (!seen.has(need)) throw new Error('更新包缺少 ' + need);
  return files;
}
function unpack(files, version, root) {
  const dir = path.join(root, version), part = dir + '.part';
  remove(part); fs.mkdirSync(part, { recursive: true });
  for (const f of files) { const to = path.join(part, ...f.path.split('/')); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, f.data); }
  if (versionOf(part) !== version) { remove(part); throw new Error('更新包的版本号不一致'); }
  writeJson(path.join(part, 'app.json'), { version, files: Object.fromEntries(files.map(f => [f.path, f.sha256])) });
  remove(dir); fs.renameSync(part, dir);
  return dir;
}
// Every file must still be the one that was installed (a damaged disk or an edited file is not started).
function intact(dir, version) {
  try {
    const m = readJson(path.join(dir, 'app.json'));
    return !!m && m.version === version && versionOf(dir) === version && Object.entries(m.files).every(([f, h]) => SAFE_PATH.test(f) && sha256(fs.readFileSync(path.join(dir, ...f.split('/')))) === h);
  } catch { return false; }
}

/* ---------- database copies ---------- */
const SKIP_DIRS = new Set(['backups', 'updates', 'logs', 'app-updates', 'app-update-backup', 'node_modules']);
function dataFiles(dataDir) {
  const out = new Set(), dirs = [dataDir];
  try {
    const { DatabaseSync } = require('node:sqlite'), db = new DatabaseSync(path.join(dataDir, 'registry.db'));
    try { for (const c of db.prepare('SELECT dir FROM companies').all()) if (c.dir && fs.existsSync(c.dir)) dirs.push(path.resolve(c.dir)); } finally { db.close(); }
  } catch {}
  const walk = (dir, depth) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && depth < 6) walk(p, depth + 1); }
      else if (e.isFile() && (/\.db(?:-wal)?$/i.test(e.name) || (depth < 4 && /\.json$/i.test(e.name) && fs.statSync(p).size < 5 * MB))) out.add(p);
    }
  };
  for (const d of dirs) walk(d, 0);
  return [...out];
}
const sizeOf = files => files.reduce((n, f) => { try { return n + fs.statSync(f).size; } catch { return n; } }, 0);
function needSpace(dataDir, bytes) {
  let free = Infinity;
  try { const s = fs.statfsSync(dataDir); free = s.bavail * s.bsize; } catch {}
  if (free < bytes) throw new Error(`磁盘空间不足：更新前的备份需要约 ${Math.ceil(bytes / MB)} MB，目前只剩 ${Math.floor(free / MB)} MB`);
}
function copyData(dataDir, dest) {
  const files = dataFiles(dataDir);
  needSpace(dataDir, sizeOf(files) + 50 * MB);
  fs.mkdirSync(dest, { recursive: true });
  const list = files.map((src, i) => { const name = i + '_' + path.basename(src); fs.copyFileSync(src, path.join(dest, name), fs.constants.COPYFILE_FICLONE); return { src, name, size: fs.statSync(src).size }; });
  for (const x of list) if (fs.statSync(path.join(dest, x.name)).size !== x.size) throw new Error('备份不完整：' + x.src);
  writeJson(path.join(dest, 'list.json'), list);
}
function restoreData(dest) {
  const list = readJson(path.join(dest, 'list.json'));
  if (!list) throw new Error('找不到更新前的备份');
  const saved = new Set(list.map(x => x.src));
  for (const x of list) {
    // A leftover journal of the newer database must not be replayed into the older one.
    if (/\.db$/i.test(x.src)) for (const s of ['-wal', '-shm']) fs.rmSync(x.src + s, { force: true });
    fs.mkdirSync(path.dirname(x.src), { recursive: true });
  }
  for (const x of list) if (!/-wal$/i.test(x.src) || saved.has(x.src.slice(0, -4))) fs.copyFileSync(path.join(dest, x.name), x.src);
}

/* ---------- supervisor: the process the platform started; it stays small and never opens a port ---------- */
const portOpen = port => new Promise(r => { const s = net.connect({ host: '127.0.0.1', port }); s.setTimeout(700); s.once('connect', () => { s.destroy(); r(true); }); for (const e of ['error', 'timeout']) s.once(e, () => { s.destroy(); r(false); }); });
function companyPorts(dataDir) {
  try { const { DatabaseSync } = require('node:sqlite'), db = new DatabaseSync(path.join(dataDir, 'registry.db')); try { return db.prepare('SELECT port FROM companies WHERE enabled = 1').all().map(c => c.port); } finally { db.close(); } } catch { return []; }
}
function supervise({ builtin, dataDir }) {
  if (process.env.XERP_SUPERVISED === '1' || !enabled()) return false;
  const root = rootOf(builtin, dataDir), stateFile = path.join(root, 'state.json'), own = versionOf(builtin);
  const log = (...m) => console.log(new Date().toLocaleString('zh-CN', { hour12: false }), '[更新]', ...m);
  const load = () => readJson(stateFile) || {};
  const patch = o => { const s = { ...load(), ...o }; writeJson(stateFile, s); return s; };
  const timeout = Math.max(5, +process.env.XERP_UPDATE_TIMEOUT_SEC || 900) * 1000;
  let child = null, stopping = false, busy = false;
  // An update that was cut off (power loss, container stopped) while the new version was being tried is undone first.
  const undo = () => {
    const s = load(), p = s.pending; if (!p) return;
    if (p.stage === 'trial') { log('上次更新没有完成，正在还原更新前的资料'); restoreData(p.backup); }
    patch({ pending: null, last: { from: p.from, to: p.to, ok: false, at: new Date().toISOString(), error: p.error || '更新中途被中断，已还原到更新前' } });
  };
  const pick = () => {
    const a = load().active;
    if (a && isVer(a.version) && cmpVer(a.version, own) > 0) {
      const dir = path.join(root, a.version);
      if (intact(dir, a.version)) return { dir, version: a.version };
      log(`已更新的 v${a.version} 文件不完整，改用内建的 v${own}`);
    } else if (a) { patch({ active: null }); remove(path.join(root, String(a.version).replace(/[^\d.]/g, '_'))); }  // the image or package is newer now
    return { dir: builtin, version: own };
  };
  const launch = (app, extra = {}) => {
    const c = spawn(process.execPath, [...process.execArgv, path.join(app.dir, 'portal.js'), ...process.argv.slice(2)], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'], env: { ...process.env, XERP_SUPERVISED: '1', XERP_BUILTIN_DIR: builtin, ...extra } });
    child = c; c.app = app;
    c.on('error', e => log('启动失败：' + e.message));
    c.on('message', m => { if (m && m.xerp === 'update' && !busy) update(app, m).catch(e => { log('更新程序出错：' + e.message); process.exit(1); }); });
    c.on('exit', (code, sig) => { c.gone = true; if (c === child && !busy) process.exit(stopping ? 0 : code ?? (sig ? 1 : 0)); });
    return c;
  };
  const stop = async c => {
    if (c.gone || c.exitCode !== null) return;
    const gone = new Promise(r => c.once('exit', r));
    try { c.send({ xerp: 'stop' }); } catch {}
    const t = setTimeout(() => { try { c.kill('SIGKILL'); } catch {} }, 8000);
    await gone; clearTimeout(t);
  };
  // The databases may be copied only when no company server is running any more.
  const quiet = async () => { for (let i = 0; i < 40; i++) { if (!(await Promise.all(companyPorts(dataDir).map(portOpen))).some(Boolean)) return true; await sleep(500); } return false; };
  async function update(from, m) {
    busy = true;
    const to = { version: String(m.version), dir: path.join(root, String(m.version)) };
    const info = { from: from.version, to: to.version, by: String(m.by || '') };
    const finish = (ok, error) => patch({ pending: null, ...(ok ? { active: { version: to.version } } : {}), last: { ...info, ok, at: new Date().toISOString(), ...(error ? { error } : {}) } });
    if (!isVer(to.version) || cmpVer(to.version, from.version) <= 0 || !intact(to.dir, to.version)) { finish(false, '更新包不完整'); busy = false; return; }
    const backup = path.join(backupRootOf(dataDir), `${from.version}_to_${to.version}_${Date.now()}`);
    let error = '', tried = false;
    log(`开始更新 v${from.version} → v${to.version}`);
    await stop(child);
    try {
      if (!await quiet()) throw new Error('旧版本没有完全停止');
      patch({ pending: { ...info, stage: 'backup', backup } });
      copyData(dataDir, backup);
      patch({ pending: { ...info, stage: 'trial', backup } }); tried = true;
      const c = launch(to, { XERP_UPDATE_TRIAL: '1', XERP_UPDATE_EXPECT: JSON.stringify(Array.isArray(m.expect) ? m.expect : []) });
      error = await new Promise(r => {
        const t = setTimeout(() => r('新版本在时限内没有完成启动'), timeout);
        const done = e => { clearTimeout(t); r(e); };
        c.once('exit', () => done('新版本启动失败'));
        c.once('error', () => done('新版本启动失败'));
        c.on('message', x => { if (x && x.xerp === 'ready') done(x.version === to.version ? '' : '新版本的版本号不一致'); else if (x && x.xerp === 'bad') done(String(x.error || '新版本启动失败').slice(0, 300)); });
      });
      if (!error && !stopping) {
        finish(true); busy = false;
        try { c.send({ xerp: 'go' }); } catch {}
        log(`更新完成，目前版本 v${to.version}`);
        prune(to.version);
        if (c.gone) process.exit(1);
        return;
      }
      if (stopping) error = '更新中途被中断，已还原到更新前';
      await stop(c); await quiet();
    } catch (e) { error = e.message; if (child && !child.gone) { await stop(child); await quiet(); } }
    log('更新失败：' + error + '；正在退回 v' + from.version);
    if (tried) { patch({ pending: { ...info, stage: 'trial', backup, error } }); restoreData(backup); }
    finish(false, error); remove(to.dir); if (!tried) remove(backup);
    busy = false;
    if (stopping) process.exit(0);
    launch(from);
  }
  function prune(current) {
    try {
      const old = fs.readdirSync(root).filter(n => isVer(n) && n !== current).sort(cmpVer).reverse(); for (const n of old.slice(KEEP - 1)) remove(path.join(root, n));
      const b = backupRootOf(dataDir), at = n => +n.split('_').pop() || 0; for (const n of fs.readdirSync(b).sort((x, y) => at(y) - at(x)).slice(KEEP)) remove(path.join(b, n));
    } catch (e) { log('清理旧文件失败：' + e.message); }
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    try { process.on(sig, () => { if (stopping) return; stopping = true; if (child && !child.gone) stop(child).then(() => { if (!busy) process.exit(0); }); else if (!busy) process.exit(0); }); } catch {}
  }
  undo();
  const app = pick();
  if (app.dir !== builtin) log(`使用已更新的 v${app.version}（内建版本 v${own}）`);
  launch(app);
  return true;
}

/* ---------- the running portal: check, download, hand over ---------- */
function createSelfUpdate({ appDir, dataDir, log, health }) {
  const version = versionOf(appDir), builtin = process.env.XERP_BUILTIN_DIR || appDir, root = rootOf(builtin, dataDir), stateFile = path.join(root, 'state.json');
  const supervised = process.env.XERP_SUPERVISED === '1' && typeof process.send === 'function';
  let held = supervised && process.env.XERP_UPDATE_TRIAL === '1', stage = '', stopFn = null;
  if (supervised) {
    process.on('message', m => { if (!m) return; if (m.xerp === 'go') { held = false; } else if (m.xerp === 'stop' && stopFn) stopFn(); });
    process.on('disconnect', () => { if (stopFn) stopFn(); else process.exit(0); });  // the supervisor is gone
  }
  const local = u => process.env.XERP_UPDATE_ALLOW_LOCAL === '1' && ['127.0.0.1', 'localhost'].includes(u.hostname);
  async function manifest() {
    const urls = [process.env.XERP_UPDATE_URL, `https://raw.githubusercontent.com/${REPO}/main/updates.json`].filter(Boolean);
    let last;
    for (const x of urls) {
      try {
        const u = new URL(x); if (u.protocol !== 'https:' && !local(u)) throw new Error('更新地址必须是 HTTPS');
        const r = await fetch(u, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'x.erp/' + version } });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json(); if (!j || j.schema !== 1 || !isVer(j.latest) || !j.packages) throw new Error('清单格式不正确');
        return j;
      } catch (e) { last = e; }
    }
    throw last || new Error('没有可用的更新地址');
  }
  async function download(p, ver) {
    const u = new URL(p.url);
    if (!u.href.startsWith(`https://github.com/${REPO}/releases/download/v${ver}/`) && !local(u)) throw new Error('更新包地址不在允许的范围内');
    if (!/^[0-9a-f]{64}$/i.test(String(p.sha256 || ''))) throw new Error('更新清单缺少 SHA-256');
    const r = await fetch(u, { signal: AbortSignal.timeout(300000), headers: { 'User-Agent': 'x.erp/' + version } });
    if (!r.ok) throw new Error('下载更新包失败：HTTP ' + r.status);
    const parts = []; let n = 0;
    for await (const c of r.body) { n += c.length; if (n > MAX_PACKAGE) throw new Error('更新包过大'); parts.push(c); }
    const buf = Buffer.concat(parts);
    if (sha256(buf) !== String(p.sha256).toLowerCase() || (+p.size && +p.size !== buf.length)) throw new Error('更新包 SHA-256 校验失败，请重试');
    return buf;
  }
  // The new version must really start on this machine (with an empty company) before the running one is stopped.
  async function rehearse(dir) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-update-')), flags = process.execArgv.filter(a => a === '--experimental-sqlite');
    const env = { ...process.env, XERP_NO_DEMO: '1', XERP_ADMIN_PASSWORD: crypto.randomBytes(12).toString('hex') };
    for (const k of ['XERP_BACKUP_DIR', 'XERP_PORTAL_CHILD', 'XERP_PORTAL_PARENT', 'XERP_PORTAL_SECRET', 'XERP_SUPERVISED', 'XERP_BRAND_FILE', 'NODE_CHANNEL_FD']) delete env[k];
    let c = null;
    try {
      if (!await new Promise(done => { const k = spawn(process.execPath, [...flags, '--check', path.join(dir, 'portal.js')], { env, stdio: 'ignore', timeout: 60000 }); k.once('error', () => done(false)); k.once('exit', code => done(code === 0)); })) throw 0;
      const port = await new Promise((ok, bad) => { const s = net.createServer(); s.once('error', bad); s.listen(0, '127.0.0.1', () => { const n = s.address().port; s.close(() => ok(n)); }); });
      c = spawn(process.execPath, [...flags, path.join(dir, 'server.js'), '--data', path.join(tmp, 'd'), '--port', String(port), '--host', '127.0.0.1'], { env, stdio: 'ignore' });
      let gone = false, seen = ''; c.once('error', () => { gone = true; }); c.once('exit', () => { gone = true; });
      for (let i = 0; i < 240 && !gone && !seen; i++) { await sleep(500); try { seen = (await (await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(3000) })).json()).version || ''; } catch {} }
      if (seen !== versionOf(dir)) throw 0;
    } catch { throw new Error('新版本无法在这台机器上启动，没有做任何更改'); }
    finally { if (c && c.exitCode === null) await new Promise(r => { c.once('exit', r); c.kill('SIGKILL'); setTimeout(r, 5000).unref(); }); remove(tmp); }
  }
  function reason() {
    if (!supervised) return '这个安装方式不支持一键更新';
    try { fs.mkdirSync(root, { recursive: true }); fs.accessSync(root, fs.constants.W_OK); } catch { return '没有写入更新目录的权限'; }
    return '';
  }
  return {
    version, supervised,
    held: () => held,
    onStop: fn => { stopFn = fn; },
    status() { const s = readJson(stateFile) || {}, why = reason(); return { supported: !why, reason: why, current: version, builtin: versionOf(builtin), stage, last: s.last || null }; },
    async check() { const m = await manifest(), p = m.packages.app; return { latest: m.latest, hasUpdate: cmpVer(m.latest, version) > 0, ready: !!(p && p.url && p.version === m.latest), size: +(p && p.size) || 0 }; },
    async install(want, by) {
      const why = reason(); if (why) throw new Error(why);
      if (stage) throw new Error('正在更新，请稍候');
      stage = '下载';
      try {
        const m = await manifest(), p = m.packages.app;
        if (m.latest !== want) throw new Error('可更新的版本已变动，请重新检查更新');
        if (cmpVer(m.latest, version) <= 0) throw new Error('目前已经是最新版本');
        if (!p || !p.url || p.version !== m.latest) throw new Error('这个版本没有提供一键更新，请用原来的方式更新');
        needSpace(dataDir, sizeOf(dataFiles(dataDir)) + 150 * MB);
        const buf = await download(p, m.latest);
        stage = '检查';
        const dir = unpack(readPackage(buf, m.latest), m.latest, root);
        try { await rehearse(dir); } catch (e) { remove(dir); throw e; }
        const expect = await health();
        stage = '切换';
        log(`${by} 开始一键更新到 v${m.latest}`);
        setTimeout(() => process.send({ xerp: 'update', version: m.latest, by, expect: expect.filter(x => x.ok).map(x => x.code) }), 600);
        // If the supervisor refuses, this process simply goes on; let the button work again.
        setTimeout(() => { stage = ''; }, 60000).unref();
        return { ok: true, version: m.latest };
      } catch (e) { stage = ''; throw e; }
    },
    // Called once the port is open. In a trial run, report whether every company that worked before still answers.
    async listening() {
      if (!held) return;
      let expect = []; try { expect = JSON.parse(process.env.XERP_UPDATE_EXPECT || '[]'); } catch {}
      let bad = [];
      for (let i = 0; i < 60; i++) { const now = await health(); bad = expect.filter(c => !now.some(x => x.code === c && x.ok && x.version === version)); if (!bad.length) break; await sleep(1000); }
      process.send(bad.length ? { xerp: 'bad', error: '以下账套没有正常启动：' + bad.join('、') } : { xerp: 'ready', version });
    },
  };
}
module.exports = { supervise, createSelfUpdate, readPackage, unpack, intact, copyData, restoreData, cmpVer };
