// x.erp 多账套网关：全局账号 + 账套（每家公司一个独立实例/数据库）+ 登录后切换
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { keyCompany, transportAllowed } = require('./open-api');
const { parseMinPwdLen, parseSessionDays, parseCorsConfig, applySecurityHeaders } = require('./security-config');
const { DatabaseSync } = require('node:sqlite');

const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const DATA_DIR = path.resolve(arg('data', process.env.ERP_DATA || path.join(process.env.ProgramData || os.homedir(), 'XERP')));
const PORT = +arg('port', process.env.ERP_PORTAL_PORT || 8686);
const BASE_PORT = Math.max(1, +arg('base-port', process.env.ERP_BASE_PORT || 9001));
const EXPLICIT_HOST = String(arg('host', process.env.ERP_HOST || '') || '').trim();
const SERVER = path.resolve(__dirname, 'server.js');
// Fork: per-run secret shared with company children, so only the portal (for the maintenance admin) can set a
// company's module cap via the child's /api/module-cap. Never leaves this process except to our own children.
const PORTAL_SECRET = crypto.randomBytes(32).toString('hex');
const MIN_PWD_LEN = parseMinPwdLen();
const SESSION_DAYS = parseSessionDays(process.env, 7);
const CORS_CFG = parseCorsConfig();
fs.mkdirSync(DATA_DIR, { recursive: true });
// Fork: one-click update. The process the platform starts only supervises; the portal itself runs as its child.
const SELFUP = require('./self-update');
if (SELFUP.supervise({ builtin: __dirname, dataDir: DATA_DIR })) return;
const log = (...m) => console.log(new Date().toLocaleString('zh-CN', { hour12: false }), ...m);

const reg = new DatabaseSync(path.join(DATA_DIR, 'registry.db'));
// Fork: sign-in records, attempt limits and Turnstile for portal sign-ins (src/login-guard.js), in the registry.
const LG = require('./login-guard');
// Fork: one brand for the whole installation; company servers read the same file (src/branding.js).
const BRANDING = require('./branding');
process.env.XERP_BRAND_FILE = path.join(DATA_DIR, 'brand.json');
const brand = BRANDING.createBranding(process.env.XERP_BRAND_FILE);
reg.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS companies (id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, dir TEXT NOT NULL, port INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created TEXT);
  CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT, salt TEXT, hash TEXT, admin INTEGER NOT NULL DEFAULT 0, created TEXT, maintenance INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS members (user_id TEXT NOT NULL, company_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', PRIMARY KEY (user_id, company_id));
  CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, company_id TEXT NOT NULL, company_token TEXT NOT NULL, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS open_api_gateway_calls(id INTEGER PRIMARY KEY,time TEXT,request_id TEXT,path TEXT,ip TEXT,code TEXT);
  CREATE TABLE IF NOT EXISTS portal_meta (key TEXT PRIMARY KEY, value TEXT);
`);
const getPortalMeta = (key, def = null) => {
  const row = reg.prepare('SELECT value FROM portal_meta WHERE key = ?').get(key);
  return row ? row.value : def;
};
const setPortalMeta = (key, val) => reg.prepare('INSERT OR REPLACE INTO portal_meta (key, value) VALUES (?, ?)').run(key, String(val));
const getAllowPublicIpv6 = () => getPortalMeta('allowPublicIpv6', '0') === '1';
let activeListenHost = EXPLICIT_HOST || (getAllowPublicIpv6() ? '::' : '0.0.0.0');
const portalNetworkStatus = () => {
  const allowPublicIpv6 = getAllowPublicIpv6();
  const activeIpv6 = activeListenHost === '::';
  return {
    allowPublicIpv6,
    activeListenHost,
    activeIpv6,
    restartRequired: !EXPLICIT_HOST && (allowPublicIpv6 !== activeIpv6),
    hostOverride: !!EXPLICIT_HOST,
    port: PORT,
    mode: 'portal',
  };
};
const now = () => Math.floor(Date.now() / 1000);
const uid = p => p + crypto.randomBytes(8).toString('hex');
const rnd = n => crypto.randomBytes(n).toString('hex');
const hashPwd = (pwd, salt = rnd(16)) => ({ salt, hash: crypto.scryptSync(String(pwd), salt, 64).toString('hex') });

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function body(req) {
  return new Promise((ok, bad) => {
    const chunks=[];let size=0;
    req.on('data', c => { chunks.push(c);size+=c.length;if (size > 2e6) { bad(new Error('请求太大')); req.destroy(); } });
    req.on('end', () => { try { ok(size?JSON.parse(Buffer.concat(chunks).toString('utf8')):{}); } catch (e) { bad(new Error('请求格式不正确')); } });
    req.on('error', bad);
  });
}
const companyById = id => reg.prepare('SELECT * FROM companies WHERE id = ?').get(id);
const companyByCode = code => reg.prepare('SELECT * FROM companies WHERE code = ? AND enabled = 1').get(code);
const userByName = name => reg.prepare('SELECT * FROM users WHERE username = ?').get(name);
// Sign-in factors (fork addition, see src/auth-factors.js): kept for portal users in registry.db.
// Fork: --base-currency (e.g. TWD) reaches the company servers through the environment they inherit.
if (process.argv.includes('--base-currency')) process.env.XERP_BASE_CURRENCY = process.argv[process.argv.indexOf('--base-currency') + 1] || '';
// Fork: --data-locale zh-TW (Traditional names for system-written data) reaches the company servers the same way.
if (process.argv.includes('--data-locale')) process.env.XERP_DATA_LOCALE = process.argv[process.argv.indexOf('--data-locale') + 1] || '';
const LINK_GONE = process.env.XERP_DATA_LOCALE === 'zh-TW' ? '\u9023\u7d50\u4e0d\u5b58\u5728\u6216\u5df2\u505c\u7528' : '链接不存在或账套已停用';  // read by customers
const ADMIN_ROLE_NAME = process.env.XERP_DATA_LOCALE === 'zh-TW' ? '\u7ba1\u7406\u54e1' : '\u7ba1\u7406\u5458';
const AUTHF = require('./auth-factors');
const AUTHPOL = require('./auth-policy');  // Fork: when a second factor is required at sign-in.
const SOCIAL = require('./social-login');  // Fork: Google/LINE/Facebook bind-only sign-in.
const factors = AUTHF.createAuthFactors({ db: reg, verifyPassword: (id, pw) => {
  const u = reg.prepare('SELECT * FROM users WHERE id = ?').get(id); if (!u) return false;
  const a = Buffer.from(hashPwd(String(pw || ''), u.salt).hash, 'hex'), h = Buffer.from(u.hash || '', 'hex');
  return a.length === h.length && crypto.timingSafeEqual(a, h);
} });
// Fork: hidden hardware-key maintenance account (src/maintenance-admin.js).
const MAINTMOD = require('./maintenance-admin');
const CLIENTIP = require('./client-ip');  // Fork: real client IP behind reverse proxy / Docker bridge
try { reg.exec('ALTER TABLE users ADD COLUMN maintenance INTEGER NOT NULL DEFAULT 0'); } catch (e) {}
const maint = MAINTMOD.createMaintenanceAdmin({
  dataDir: DATA_DIR, factors,
  ensureRow: () => { if (!reg.prepare('SELECT 1 FROM users WHERE id = ?').get(MAINTMOD.MAINT_ID)) reg.prepare('INSERT INTO users (id, username, name, salt, hash, admin, created, maintenance) VALUES (?,?,?,?,?,1,?,1)').run(MAINTMOD.MAINT_ID, MAINTMOD.MAINT_USERNAME, MAINTMOD.MAINT_NAME, '', '', new Date().toISOString()); return reg.prepare('SELECT * FROM users WHERE id = ?').get(MAINTMOD.MAINT_ID); },
  countKeys: () => reg.prepare("SELECT COUNT(*) AS n FROM auth_factors WHERE user_id = ? AND kind = 'passkey'").get(MAINTMOD.MAINT_ID).n,
});
const maintKeys = () => reg.prepare("SELECT id, data, created FROM auth_factors WHERE user_id = ? AND kind = 'passkey' ORDER BY created").all(MAINTMOD.MAINT_ID).map(r => { let d = {}; try { d = JSON.parse(r.data); } catch (e) {} return { id: r.id, name: d.name || '安全金钥', created: r.created, lastUsed: d.lastUsed || '' }; });
// Fork: Google/LINE/Facebook bind-only sign-in (src/social-login.js). The only outbound connections, off by default.
const social = SOCIAL.createSocialLogin({ db: reg, log: (...a) => log(...a) });
// Fork: decide and check the second factor at sign-in (src/auth-policy.js). Returns one of:
//   { ok, forceSetup }                       — passed (or none needed); forceSetup => admin must set 2FA up now
//   { fail, status, body, badCode }          — a response to send; badCode marks a wrong code (count it)
function secondGate(req, user, b, method) {
  const dev = LG.clientDevice(b);
  const verified = loginGuard().deviceSeen(user.username, dev.deviceId, dev.fingerprint);
  const pol = AUTHPOL.decide({ method, isAdmin: !!user.admin, hasSecond: factors.hasSecond(user.id), deviceVerified: verified });
  if (!pol.need) return { ok: true, forceSetup: pol.forceSetup };
  const st = factors.status(user.id), avail = { needSecond: true, otp: st.totp, passkey: st.passkeys.length > 0 };
  if (b.passkey2fa) {
    try { factors.secondPasskey(user.id, AUTHF.rpFrom(req.headers), b.passkey2fa); return { ok: true }; }
    catch (e) { return { fail: true, badCode: true, status: e.status || 401, body: { error: e.message, ...avail } }; }
  }
  if (st.totp) {
    const s = factors.secondFactor(user.id, b.otp);
    if (s === 'ok') return { ok: true };
    if (s === 'needed') return { fail: true, status: 401, body: { error: '请输入两步验证码', needOtp: true, ...avail } };
    return { fail: true, badCode: true, status: 401, body: { error: '两步验证码不正确', needOtp: true, ...avail } };
  }
  return { fail: true, status: 401, body: { error: '请用通行金钥完成二次验证', ...avail } };  // passkey-only
}
const memberOf = (uid, cid) => reg.prepare('SELECT * FROM members WHERE user_id = ? AND company_id = ?').get(uid, cid);
const canManage = (u, cid) => !!u.admin || (memberOf(u.id, cid) || {}).role === 'admin';
const memberships = uid => reg.prepare('SELECT c.* FROM members m JOIN companies c ON c.id = m.company_id WHERE m.user_id = ? AND c.enabled = 1').all(uid);
const companyDb = c => { const db = new DatabaseSync(path.join(c.dir, 'erp.db')); db.exec('PRAGMA busy_timeout=5000'); return db; };
const childOf = new Map();
let stopping = false;
const selfUpdate = SELFUP.createSelfUpdate({ appDir: __dirname, dataDir: DATA_DIR, log: (...a) => log(...a), health: () => Promise.all(reg.prepare('SELECT code, port FROM companies WHERE enabled = 1').all().map(async c => {
  try { const r = await (await fetch(`http://127.0.0.1:${c.port}/api/ping`, { signal: AbortSignal.timeout(5000) })).json(); return { code: c.code, ok: r.app === 'XERP', version: r.version }; }
  catch (e) { return { code: c.code, ok: false }; }
})) });

function ensureCompanyUser(c, u, role, roleId = null) {
  const db = companyDb(c);
  try {
    const wantRole = role === 'admin' ? 'admin' : 'user';
    const validRoleId = wantRole === 'admin' ? null : (roleId && db.prepare('SELECT id FROM roles WHERE id = ?').get(roleId) ? roleId : null);
    let row = db.prepare('SELECT * FROM users WHERE username = ?').get(u.username);
    if (!row) {
      const id = uid('u');
      const p = (u.salt && u.hash) ? { salt: u.salt, hash: u.hash } : hashPwd(rnd(12));
      const staff = db.prepare("SELECT id FROM roles WHERE id = 'r_staff'").get();
      const targetRoleId = wantRole === 'admin' ? null : (validRoleId || (staff ? 'r_staff' : null));
      db.prepare('INSERT INTO users (id, username, name, role, role_id, salt, hash, created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(id, u.username, u.name || u.username, wantRole, targetRoleId, p.salt, p.hash, new Date().toISOString());
      row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    } else {
      if (u.salt && u.hash && (row.salt !== u.salt || row.hash !== u.hash)) {
        db.prepare('UPDATE users SET salt = ?, hash = ? WHERE id = ?').run(u.salt, u.hash, row.id);
        row.salt = u.salt; row.hash = u.hash;
      }
      const nextRoleId = wantRole === 'admin' ? null : (validRoleId || row.role_id || (db.prepare("SELECT id FROM roles WHERE id = 'r_staff'").get() || {}).id || null);
      if (row.role !== wantRole || row.role_id !== nextRoleId || row.disabled) {
        db.prepare('UPDATE users SET role = ?, role_id = ?, disabled = 0 WHERE id = ?').run(wantRole, nextRoleId, row.id);
        row.role = wantRole; row.role_id = nextRoleId; row.disabled = 0;
      }
    }
    if (row.role !== 'admin' && !row.role_id) {
      const staff = db.prepare("SELECT id FROM roles WHERE id = 'r_staff'").get();
      if (staff) { db.prepare("UPDATE users SET role_id = 'r_staff' WHERE id = ?").run(row.id); row.role_id = 'r_staff'; }
    }
    return row;
  } finally { db.close(); }
}
function companyRolesAndUsers(c) {
  if (!c || !fs.existsSync(path.join(c.dir, 'erp.db'))) return { roles: [], usersByName: {} };
  const db = companyDb(c);
  try {
    const roles = db.prepare('SELECT id, name FROM roles ORDER BY rowid').all();
    const roleMap = Object.fromEntries(roles.map(r => [r.id, r.name]));
    const users = db.prepare('SELECT username, name, role, role_id, disabled FROM users WHERE disabled = 0').all();  // company db has no maintenance account
    const usersByName = {};
    for (const u of users) {
      usersByName[u.username] = {
        name: u.name,
        role: u.role,
        roleId: u.role === 'admin' ? '__admin__' : (u.role_id || ''),
        roleName: u.role === 'admin' ? ADMIN_ROLE_NAME : (roleMap[u.role_id] || '普通用户'),
      };
    }
    return { roles, usersByName };
  } catch (e) { return { roles: [], usersByName: {} }; }
  finally { db.close(); }
}
// Fork: a password typed for an existing account in the member dialogs used to be ignored while the dialog
// reported "saved". It now changes the password everywhere the account signs in (the portal and every company
// it belongs to) and signs the account out, when the requester may manage all of those companies.
const PWD_MAX = 256;
function pwdProblem(pwd) { return pwd.length < 6 ? '密码至少 6 位' : pwd.length > PWD_MAX ? '密码最长 ' + PWD_MAX + ' 位' : ''; }
function setAccountPassword(me, user, pwd) {
  const comps = reg.prepare('SELECT c.* FROM members m JOIN companies c ON c.id = m.company_id WHERE m.user_id = ?').all(user.id);
  if (!me.admin && (user.admin || comps.some(c => !canManage(me, c.id)))) return '只有全局管理员能修改这个账号的密码';
  const p = hashPwd(pwd);
  reg.prepare('UPDATE users SET salt = ?, hash = ? WHERE id = ?').run(p.salt, p.hash, user.id);
  reg.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  for (const c of comps) {
    if (!fs.existsSync(path.join(c.dir, 'erp.db'))) continue;
    const db = companyDb(c);
    try {
      const row = db.prepare('SELECT id FROM users WHERE username = ?').get(user.username);
      if (row) { db.prepare('UPDATE users SET salt = ?, hash = ? WHERE id = ?').run(p.salt, p.hash, row.id); db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id); }
    } catch (e) { log('同步账号密码失败', c.code, e.message); }
    finally { db.close(); }
  }
  return '';
}
function syncCompanyMember(c, u, role, { disable = false, revoke = false, roleId = null } = {}) {
  if (!c || !u || !fs.existsSync(path.join(c.dir, 'erp.db'))) return;
  if (!disable) {
    try {
      const row = ensureCompanyUser(c, u, role, roleId);
      if (revoke && row) {
        const db = companyDb(c);
        try { db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id); } finally { db.close(); }
      }
    } catch (e) { log('同步账套成员权限失败', c.code, e.message); }
    return;
  }
  const db = companyDb(c);
  try {
    const row = db.prepare('SELECT * FROM users WHERE username = ?').get(u.username);
    if (!row) return;
    db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(row.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
  } catch (e) { log('同步账套成员权限失败', c.code, e.message); }
  finally { db.close(); }
}
function revokeCompanyToken(c, token) {
  if (!c || !token || !fs.existsSync(path.join(c.dir, 'erp.db'))) return;
  const db = companyDb(c);
  try { db.prepare('DELETE FROM sessions WHERE token = ?').run(token); }
  catch (e) {}
  finally { db.close(); }
}
function syncCompanyNameToDb(c, name) {
  const next = String(name || '').trim().slice(0, 40);
  if (!c || !next || !fs.existsSync(path.join(c.dir, 'erp.db'))) return;
  const db = companyDb(c);
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'settings'").get();
    const s = row ? JSON.parse(row.value) : {};
    if (s.company !== next) {
      s.company = next;
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('settings', ?)").run(JSON.stringify(s));
    }
  } catch (e) { log('同步公司名称到账套失败', c.code, e.message); }
  finally { db.close(); }
}
function syncCompanyNameFromDb(c) {
  if (!c || !fs.existsSync(path.join(c.dir, 'erp.db'))) return;
  const db = companyDb(c);
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'settings'").get();
    if (!row) return;
    const s = JSON.parse(row.value);
    const next = String(s.company || '').trim().slice(0, 40);
    if (next && next !== c.name) {
      reg.prepare('UPDATE companies SET name = ? WHERE id = ?').run(next, c.id);
    }
  } catch (e) { log('同步账套公司名称到注册表失败', c.code, e.message); }
  finally { db.close(); }
}
function mintCompanyToken(c, userId) {
  const db = companyDb(c);
  try {
    const t = rnd(32), exp = Date.now() + SESSION_DAYS * 864e5;
    db.prepare('INSERT INTO sessions (token, user_id, expires) VALUES (?,?,?)').run(t, userId, exp);
    return t;
  } finally { db.close(); }
}
const CHILD_EXEC_ARGS = process.execArgv.filter(a => a === '--experimental-sqlite');
function startCompany(c) {
  if (!c || !c.enabled || stopping) return;
  if (childOf.has(c.id)) return;
  const child = spawn(process.execPath, [...CHILD_EXEC_ARGS, SERVER, '--data', c.dir, '--port', String(c.port), '--host', '127.0.0.1'], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, XERP_PORTAL_CHILD: '1', XERP_COMPANY_CODE: c.code, XERP_PORTAL_PARENT: String(process.pid), XERP_PORTAL_SECRET: PORTAL_SECRET },
  });
  child.stdout.on('data', d => process.stdout.write(`[${c.code}] ${d}`));
  child.stderr.on('data', d => process.stderr.write(`[${c.code}] ${d}`));
  child.on('exit', code => {
    childOf.delete(c.id);
    log('账套进程退出', c.code, code);
    setTimeout(() => {
      const fresh = companyById(c.id);
      if (fresh && fresh.enabled) startCompany(fresh);
    }, 3000).unref?.();
  });
  childOf.set(c.id, child);
}
function stopCompany(c) {
  const child = c && childOf.get(c.id);
  if (!child) return Promise.resolve();
  return new Promise(resolve => {
    let done = false;
    const finish = () => { if (!done) { done = true; childOf.delete(c.id); resolve(); } };
    child.once('exit', finish);
    try { child.kill(); } catch (e) { finish(); }
    setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) {} finish(); }, 2500).unref?.();
  });
}
function stopChildren() {
  stopping = true;
  for (const child of childOf.values()) {
    try { child.kill(); } catch (e) {}
  }
  childOf.clear();
}
function waitCompany(port, timeout = 15000) {
  const deadline = Date.now() + timeout;
  return new Promise(resolve => {
    const attempt = () => {
      const sock = net.connect({ host: '127.0.0.1', port });
      let settled = false;
      const fail = () => {
        if (settled) return;
        settled = true;
        sock.destroy();
        if (Date.now() >= deadline) resolve(false);
        else setTimeout(attempt, 120);
      };
      sock.setTimeout(700);
      sock.once('connect', () => {
        if (settled) return;
        settled = true;
        sock.end();
        resolve(true);
      });
      sock.once('error', fail);
      sock.once('timeout', fail);
    };
    attempt();
  });
}
function initCompany(c, adminPwd) {
  fs.mkdirSync(c.dir, { recursive: true });
  const r = spawnSync(process.execPath, [...CHILD_EXEC_ARGS, SERVER, '--data', c.dir, '--port', String(c.port), '--init'], {
    stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', env: { ...process.env, XERP_NO_DEMO: '1', ...(process.platform==='win32'&&arg('admin-password-file')&&c.code==='default'?{XERP_REQUIRE_INIT_PASSWORD:'1'}:{}), XERP_COMPANY_CODE: c.code, XERP_COMPANY: c.name, ...(adminPwd ? { XERP_ADMIN_PASSWORD: adminPwd } : {}) },
  });
  if (r.status !== 0) {
    log('账套初始化失败', c.code, (r.stderr || '').trim().slice(0, 300));
    return false;
  }
  return true;
}
function portFree(port) {
  return new Promise(resolve => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}
async function nextPort(exceptId, preferredPort) {
  const used = new Set(reg.prepare('SELECT id, port FROM companies WHERE enabled = 1').all()
    .filter(c => c.id !== exceptId).map(c => c.port));
  if (preferredPort >= BASE_PORT && !used.has(preferredPort) && await portFree(preferredPort)) return preferredPort;
  const max = reg.prepare('SELECT MAX(port) AS p FROM companies').get().p || 0;
  let port = Math.max(BASE_PORT, max + 1);
  for (let i = 0; i < 500; i++, port++) {
    if (used.has(port)) continue;
    if (await portFree(port)) return port;
  }
  throw new Error('没有可用端口，请调整 --base-port');
}
// Fork: the default company is named in Traditional Chinese. A default company still carrying the
// upstream name (never renamed) is renamed once, in the registry and in its own settings.
const DEFAULT_COMPANY_NAME = '預設公司', UPSTREAM_DEFAULT_NAME = '\u9ed8\u8ba4\u516c\u53f8';
function migrateDefaultCompanyName(c) {
  if (!c || c.name !== UPSTREAM_DEFAULT_NAME) return c;
  reg.prepare('UPDATE companies SET name = ? WHERE id = ?').run(DEFAULT_COMPANY_NAME, c.id);
  if (fs.existsSync(path.join(c.dir, 'erp.db'))) {
    const db = companyDb(c);
    try {
      const row = db.prepare("SELECT value FROM meta WHERE key = 'settings'").get(), s = row ? JSON.parse(row.value) : {};
      if (!s.company || s.company === UPSTREAM_DEFAULT_NAME) { s.company = DEFAULT_COMPANY_NAME; db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('settings', ?)").run(JSON.stringify(s)); }
    } catch (e) { log('默认公司改名失败', e.message); } finally { db.close(); }
  }
  return companyById(c.id);
}
function ensureDefaultCompany() {
  let c = reg.prepare("SELECT * FROM companies WHERE code = 'default'").get();
  if (!c) {
    const id = uid('co');
    reg.prepare('INSERT INTO companies (id, code, name, dir, port, enabled, created) VALUES (?,?,?,?,?,?,?)')
      .run(id, 'default', DEFAULT_COMPANY_NAME, DATA_DIR, 9001, 1, new Date().toISOString());
    c = companyById(id);
  }
  return c;
}
function migrateDefaultUsers(c) {
  if (reg.prepare('SELECT COUNT(*) AS n FROM users').get().n) return;
  let db;
  try { db = companyDb(c); } catch (e) { return; }
  try {
    const users = db.prepare('SELECT * FROM users WHERE disabled = 0').all();
    for (const u of users) {
      const id = uid('gu');
      reg.prepare('INSERT INTO users (id, username, name, salt, hash, admin, created) VALUES (?,?,?,?,?,?,?)')
        .run(id, u.username, u.name || u.username, u.salt, u.hash, u.role === 'admin' ? 1 : 0, u.created_at || new Date().toISOString());
      reg.prepare('INSERT INTO members (user_id, company_id, role) VALUES (?,?,?)').run(id, c.id, u.role === 'admin' ? 'admin' : 'user');
    }
    if (users.length) log('已迁移全局账号', users.length, '个');
  } finally { db.close(); }
}
function syncCompanyUsers(c, liveMutation = false, actor = null, targetUsername = null, keepToken = null) {
  let db;
  try { db = companyDb(c); } catch (e) { return; }
  try {
    const rows = db.prepare("SELECT * FROM users WHERE disabled = 0 AND username <> '__maintenance__'").all();
    const keep = new Set();
    for (const u of rows) {
      keep.add(u.username);
      const role = u.role === 'admin' ? 'admin' : 'user';
      let g = userByName(u.username);
      if (!g) {
        const id = uid('gu');
        reg.prepare('INSERT INTO users (id, username, name, salt, hash, admin, created) VALUES (?,?,?,?,?,?,?)')
          .run(id, u.username, u.name || u.username, u.salt, u.hash, (c.code === 'default' && role === 'admin') ? 1 : 0, u.created_at || new Date().toISOString());
        g = { id, admin: (c.code === 'default' && role === 'admin') ? 1 : 0 };
        reg.prepare('INSERT INTO members (user_id, company_id, role) VALUES (?,?,?) ON CONFLICT(user_id, company_id) DO UPDATE SET role = excluded.role')
          .run(g.id, c.id, role);
      } else {
        const alreadyMember = !!memberOf(g.id, c.id);
        const otherCompanies = reg.prepare('SELECT COUNT(*) AS n FROM members WHERE user_id = ? AND company_id != ?').get(g.id, c.id).n;
        const isGlobalAdmin = !!g.admin;
        const actorIsGlobalAdmin = !!(actor && actor.admin);
        const actorIsSelf = !!(actor && actor.username === u.username);

        if (liveMutation) {
          // 仅允许更新本次明确操作的目标用户的全局密码，绝不顺带把同库其他用户的旧密码覆盖回全局库
          const isTarget = !!(targetUsername && u.username === targetUsername);
          const canUpdateGlobalPwd = isTarget && (actorIsGlobalAdmin || actorIsSelf || (!isGlobalAdmin && otherCompanies === 0 && alreadyMember));
          if (canUpdateGlobalPwd) {
            const pwdChanged = u.salt !== g.salt || u.hash !== g.hash;
            reg.prepare('UPDATE users SET name = ?, salt = ?, hash = ? WHERE id = ?')
              .run(u.name || g.name || u.username, u.salt, u.hash, g.id);
            if (pwdChanged) {
              if (keepToken && actorIsSelf) reg.prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?').run(g.id, keepToken);
              else reg.prepare('DELETE FROM sessions WHERE user_id = ?').run(g.id);
            }
          }
          if (alreadyMember || (isTarget && actorIsGlobalAdmin)) {
            reg.prepare('INSERT INTO members (user_id, company_id, role) VALUES (?,?,?) ON CONFLICT(user_id, company_id) DO UPDATE SET role = excluded.role')
              .run(g.id, c.id, role);
          }
        } else {
          reg.prepare('INSERT INTO members (user_id, company_id, role) VALUES (?,?,?) ON CONFLICT(user_id, company_id) DO UPDATE SET role = excluded.role')
            .run(g.id, c.id, role);
        }
      }
    }
    if (liveMutation) {
      const ms = reg.prepare('SELECT m.user_id, u.username FROM members m JOIN users u ON u.id = m.user_id WHERE m.company_id = ?').all(c.id);
      for (const m of ms) {
        if (!keep.has(m.username)) {
          reg.prepare('DELETE FROM members WHERE user_id = ? AND company_id = ?').run(m.user_id, c.id);
          reg.prepare('DELETE FROM sessions WHERE user_id = ? AND company_id = ?').run(m.user_id, c.id);
        }
      }
    }
  } catch (e) { log('同步账套账号失败', c.code, e.message); }
  finally { db.close(); }
}
function proxy(req, res, company, companyToken, onOk, extraHeaders = null) {
  // Fork: forward the resolved real client IP (not the proxy/bridge peer) to the account server. Headers the
  // portal itself vouches for (company code, portal secret) are never taken from the browser.
  const headers = { ...req.headers, host: '127.0.0.1:' + company.port, 'x-xerp-client-ip': portalClientIp(req) };
  delete headers['x-xerp-company-code']; delete headers['x-xerp-portal-secret'];
  Object.assign(headers, extraHeaders || {});
  // Public links (/r/…, /q/…, /api/public/…) never carry the browser's credentials to the account server.
  if (!companyToken && extraHeaders) delete headers.authorization;
  if (companyToken) headers.authorization = 'Bearer ' + companyToken;
  const pr = http.request({ host: '127.0.0.1', port: company.port, path: req.url, method: req.method, headers }, r => {
    if (onOk && r.statusCode >= 200 && r.statusCode < 300) {
      try { onOk(); } catch (e) {}
    }
    res.writeHead(r.statusCode || 502, r.headers);
    r.pipe(res);
  });
  pr.on('error', () => {
    if (res.headersSent) return res.end();
    if (req.url.startsWith('/api/open/')) return json(res, 502, { request_id: crypto.randomUUID(), code: 'UPSTREAM_UNAVAILABLE', message: '账套服务暂不可用，请稍后重试', data: null, retryable: true });
    json(res, 502, { error: '账套服务未启动，请稍后重试' });
  });
  req.pipe(pr);
}
function sessionOf(req) {
  const t = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!t) return null;
  const s = reg.prepare('SELECT * FROM sessions WHERE token = ?').get(t);
  if (!s || s.expires < now()) return null;
  return s;
}
function loginPayload(user, c, companyUserId = null) {
  const list = memberships(user.id).map(x => ({ code: x.code, name: x.name }));
  let mustChangePwd = false;
  try {
    const cdb = companyDb(c);
    try {
      const row = cdb.prepare("SELECT value FROM meta WHERE key = 'mustChangePwdUsers'").get();
      if (row?.value) {
        const map = JSON.parse(row.value) || {};
        if (companyUserId && map[companyUserId]) mustChangePwd = true;
        else {
          const cu = cdb.prepare('SELECT id FROM users WHERE username = ? AND disabled = 0').get(user.username);
          if (cu && map[cu.id]) mustChangePwd = true;
        }
      }
    } finally { cdb.close(); }
  } catch {}
  return { token: '', mustChangePwd, company: { code: c.code, name: c.name }, user: { username: user.username, name: user.name || user.username, admin: !!user.admin, ...(mustChangePwd ? { mustChangePwd: true } : {}) }, companies: list };
}

const loginFails = new Map();
const LOGIN_LIMIT = 8, LOGIN_LIMIT_USER = 20, LOGIN_WIN_MS = 15 * 60 * 1000, LOGIN_FAILS_MAX = 5000;
const TRUST_PROXY = process.env.XERP_TRUST_PROXY === '1';
let loginGuardInst = null;
const loginGuard = () => loginGuardInst || (loginGuardInst = LG.createLoginGuard({ db: reg, log }));
const guardJson = (res, e) => json(res, e.status || 400, { error: e.message, ...(e.extra || {}) });
// Runs before a portal sign-in: lock check and Turnstile. Returns false after answering the request.
async function portalGuardBefore(req, res, b, method) {
  const ip = portalClientIp(req), ua = String(req.headers['user-agent'] || ''), uname = String(b.username || '').trim(), dev = LG.clientDevice(b);
  try { loginGuard().check(method === 'passkey' ? '' : uname, ip); } catch (e) { loginGuard().lockedAttempt(uname, ip, ua, { method, ...dev }); guardJson(res, e); return false; }
  try { await loginGuard().verifyTurnstile(b.turnstile, ip); } catch (e) { loginGuard().record({ username: uname, ok: false, reason: 'turnstile', method, ip, ua, ...dev }); guardJson(res, e); return false; }
  return true;
}
function portalGuardRecord(req, b, username, ok, reason, method) {
  return loginGuard().record({ username, ok, reason, method: b.otp ? 'otp' : method, ip: portalClientIp(req), ua: String(req.headers['user-agent'] || ''), company: String(b.company || ''), ...LG.clientDevice(b) });
}
// /api/auth/*: the portal answers these itself (its users and sessions), never the company servers.
async function portalAuthFactors(req, res, p, sess) {
  try {
    const b = req.method === 'POST' ? await body(req) : {}, rp = AUTHF.rpFrom(req.headers);
    if (p === '/api/auth/passkey/login' && req.method === 'POST') {
      const key = 'ip|' + portalClientIp(req) + '|passkey';
      if (!checkPortalLoginLimit(key, LOGIN_LIMIT)) return json(res, 429, { error: '登录失败次数过多，请 15 分钟后再试' });
      if (!(await portalGuardBefore(req, res, b, 'passkey'))) return;
      let userId; try { userId = factors.login(rp, b.credential); } catch (e) { recordPortalLoginFail(key); portalGuardRecord(req, b, '', false, 'passkey', 'passkey'); throw e; }
      const user = reg.prepare('SELECT * FROM users WHERE id = ?').get(userId);
      if (!user) return json(res, 401, { error: '账号不存在或已停用' });
      loginFails.delete(key);
      return finishPortalLogin(res, user, b, portalGuardRecord(req, b, user.username, true, '', 'passkey'));
    }
    const me = sess ? reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id) : null;
    if (p === '/api/auth/reset' && req.method === 'POST') {
      if (!me) return json(res, 401, { error: '登录已失效' });
      if (!me.admin) return json(res, 403, { error: '需要管理员权限' });
      const u = userByName(String(b.username || '').trim()); if (!u) return json(res, 404, { error: '账号不存在' });
      factors.reset(u.id); log('重置两步验证与通行金钥', u.username, '操作人', me.username); return json(res, 200, { ok: true });
    }
    const out = factors.handle(req.method, p, b, me ? { userId: me.id, username: me.username, name: me.name } : null, rp);
    if (out === undefined) return json(res, 404, { error: '接口不存在' });
    return json(res, 200, out);
  } catch (e) { return json(res, e.status || 500, { error: e.status ? e.message : '服务器内部错误', ...(e.extra || {}) }); }
}
// Company selection and session after a successful sign-in (password or passkey).
function finishPortalLogin(res, user, b, rec, extra) {
  let c;
  if (b.company) {
    c = companyByCode(String(b.company));
    if (!c) return json(res, 404, { error: '公司不存在或已停用，请核对公司代码或联系管理员启用' });
  } else {
    const ms = memberships(user.id);
    c = ms.find(x => x.code === 'default') || ms[0] || (user.admin ? companyByCode('default') : null);
  }
  if (!c) return json(res, 403, { error: '当前账号暂无可访问的公司账套，请联系管理员分配' });
  const m = memberOf(user.id, c.id);
  if (!m && !user.admin) return json(res, 403, { error: '这个账号没有加入该公司' });
  const cu = ensureCompanyUser(c, user, m ? m.role : 'admin');
  const ct = mintCompanyToken(c, cu.id);
  const t = rnd(32);
  reg.prepare('INSERT INTO sessions (token, user_id, company_id, company_token, expires) VALUES (?,?,?,?,?)').run(t, user.id, c.id, ct, now() + SESSION_DAYS * 86400);
  const out = loginPayload(user, c, cu.id);
  out.token = t;
  if (rec && rec.newDevice) out.newDevice = true;
  if (extra && extra.mustSetup2fa) out.mustSetup2fa = true;  // admin signed in with no 2FA: front-end forces setup
  return json(res, 200, out);
}
// Scheme+host of the incoming request, used to build the OAuth redirect_uri the provider calls back.
function reqOrigin(req) {
  const host = String(req.headers.host || '').trim();
  if (!host) return '';
  let proto = 'http';
  const peer = String(req.socket.remoteAddress || '');
  const localPeer = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  if (TRUST_PROXY && localPeer && req.headers['x-forwarded-proto']) proto = String(req.headers['x-forwarded-proto']).split(',')[0].trim() || 'http';
  else if (req.socket.encrypted) proto = 'https';
  return proto + '://' + host;
}
function portalClientIp(req) {
  // Fork: trust CF-Connecting-IP / X-Forwarded-For only from a trusted proxy peer; strip ::ffff: prefix.
  const ip = CLIENTIP.resolveClientIp(req.headers, req.socket.remoteAddress);
  return ip || 'unknown';
}
function checkPortalLoginLimit(key, max = LOGIN_LIMIT) {
  const rec = loginFails.get(key);
  if (!rec) return true;
  if (Date.now() > rec.until) { loginFails.delete(key); return true; }
  return rec.n < max;
}
function recordPortalLoginFail(key) {
  const t = Date.now(), rec = loginFails.get(key);
  if (!rec || t > rec.until) {
    if (loginFails.size >= LOGIN_FAILS_MAX) {
      for (const [k, v] of loginFails) if (t > v.until) loginFails.delete(k);
      while (loginFails.size >= LOGIN_FAILS_MAX) {
        const oldest = loginFails.keys().next().value;
        if (oldest === undefined) break;
        loginFails.delete(oldest);
      }
    }
    loginFails.set(key, { n: 1, until: t + LOGIN_WIN_MS });
  } else {
    rec.n++;
  }
}

let setupBlocked=false;
const server = http.createServer(async (req, res) => {
  applySecurityHeaders(req, res, CORS_CFG);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Plugin-Token');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if(setupBlocked){
    if(req.method==='GET'&&req.url==='/api/portal/info')return json(res,200,{portal:true,ready:false,companies:[]});
    return json(res,503,{error:'管理员密码文件无效，请联系管理员查看日志'});
  }
  if (selfUpdate.held()) { res.setHeader('Retry-After', '5'); return json(res, 503, { error: '系统正在更新，请稍候', updating: true }); }  // nothing is written until the new version is confirmed
  let url;
  try { url = new URL(req.url, 'http://localhost'); }
  catch (e) { res.writeHead(400, { 'Content-Type': 'text/plain' }); return res.end('bad url'); }
  const p = url.pathname;
  try {
    if (p.startsWith('/api/open/')) {
      const code = keyCompany(req.headers['x-xerp-key-id']);
      const company = code && companyByCode(code);
      if (!company || !transportAllowed(req)) {
        const requestId = crypto.randomUUID();
        const status = transportAllowed(req) ? 401 : 403, errorCode = status === 401 ? 'INVALID_CREDENTIAL' : 'HTTPS_REQUIRED';
        reg.prepare('INSERT INTO open_api_gateway_calls(time,request_id,path,ip,code) VALUES (?,?,?,?,?)').run(new Date().toISOString(), requestId, p.slice(0,300), String(req.socket.remoteAddress || ''), errorCode);
        reg.prepare('DELETE FROM open_api_gateway_calls WHERE time<?').run(new Date(Date.now() - 90 * 864e5).toISOString());
        return json(res, status, { request_id: requestId, code: errorCode, message: status === 401 ? '凭证无效或已过期' : '开放 API 需要 HTTPS', data: null });
      }
      startCompany(company);
      return proxy(req, res, company, null);
    }
    if (p === '/api/portal/info') {
      const list = reg.prepare('SELECT code, name FROM companies WHERE enabled = 1 ORDER BY created').all();
      return json(res, 200, { portal: true, multi: list.length > 1, hideCompanySelect: true, companies: [], social: social.publicConf(), ...loginGuard().loginPage() });
    }
    if (p === '/api/portal/login' && req.method === 'POST') {
      const b = await body(req);
      const uname = String(b.username || '').trim();
      const unameKey = 'u|' + uname.toLowerCase();
      const limitKey = 'ip|' + portalClientIp(req) + '|' + uname.toLowerCase();
      if (!checkPortalLoginLimit(limitKey, LOGIN_LIMIT) || (uname && !checkPortalLoginLimit(unameKey, LOGIN_LIMIT_USER))) {
        portalGuardRecord(req, b, uname, false, 'locked', 'password');
        return json(res, 429, { error: '登录失败次数过多，请 15 分钟后再试' });
      }
      if (!(await portalGuardBefore(req, res, b, 'password'))) return;
      const user = userByName(uname);
      if (user && user.maintenance) { portalGuardRecord(req, b, uname, false, 'blocked', 'password'); return json(res, 403, { error: '该账号只能用安全金钥登录' }); }
      if (!user) { recordPortalLoginFail(limitKey); if (uname) recordPortalLoginFail(unameKey); portalGuardRecord(req, b, uname, false, 'password', 'password'); return json(res, 401, { error: '用户名或密码不正确，请核对账号与大小写，仍无法登录请联系管理员重置密码' }); }
      const a = Buffer.from(hashPwd(String(b.password || ''), user.salt).hash, 'hex'), h = Buffer.from(user.hash || '', 'hex');
      if (a.length !== h.length || !crypto.timingSafeEqual(a, h)) { recordPortalLoginFail(limitKey); if (uname) recordPortalLoginFail(unameKey); portalGuardRecord(req, b, uname, false, 'password', 'password'); return json(res, 401, { error: '用户名或密码不正确，请核对账号与大小写，仍无法登录请联系管理员重置密码' }); }
      // Fork hardening: the public default password works only from the server itself (see AGENTS.md).
      if (process.env.XERP_DEMO !== '1' && String(b.password || '') === 'admin123' && !/^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/.test(portalClientIp(req))) return json(res, 403, { error: '默认密码 admin123 只能在服务器本机登录。请在本机登录后修改密码，或在数据目录放入 admin-password.txt（内容为新密码）后重启服务' });
      // Fork: second-factor policy — on an unverified device a TOTP code or a passkey is required when the
      // account has one; administrators without any second factor are forced to set one up (see auth-policy.js).
      const gate = secondGate(req, user, b, 'password');
      if (gate.fail) { if (gate.badCode) { recordPortalLoginFail(limitKey); if (uname) recordPortalLoginFail(unameKey); portalGuardRecord(req, b, uname, false, 'otp', 'password'); } return json(res, gate.status, gate.body); }
      loginFails.delete(limitKey);
      if (uname) loginFails.delete(unameKey);
      return finishPortalLogin(res, user, b, portalGuardRecord(req, b, user.username, true, '', 'password'), { mustSetup2fa: gate.forceSetup });
    }
    const sess = sessionOf(req);
    // Fork: Google/LINE/Facebook bind-only sign-in (src/social-login.js). Start -> provider consent;
    // callback -> redirect back with a one-time ticket; the browser then posts the ticket to login/bind so
    // the device fingerprint and 2FA checks run client-side-aware. An unknown identity is never registered.
    if (p.startsWith('/api/portal/social')) {
      const mSelf = sess ? reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id) : null;
      const startM = p.match(/^\/api\/portal\/social\/([a-z]+)\/start$/);
      if (startM && req.method === 'POST') {
        // POST (not a redirect) so the session header reaches us for a bind; the browser then navigates to url.
        try {
          const b = await body(req), bind = !!b.bind;
          if (bind && !mSelf) return json(res, 401, { error: '请先登录再绑定第三方账号' });
          const u = social.startUrl(startM[1], { mode: bind ? 'bind' : 'login', userId: bind ? mSelf.id : '', origin: reqOrigin(req) });
          return json(res, 200, { url: u });
        } catch (e) { return json(res, e.status || 400, { error: e.message }); }
      }
      const cbM = p.match(/^\/api\/portal\/social\/([a-z]+)\/callback$/);
      if (cbM && req.method === 'GET') {
        const out = await social.callback(cbM[1], { code: url.searchParams.get('code'), state: url.searchParams.get('state'), error: url.searchParams.get('error') }, reqOrigin(req));
        res.writeHead(302, { Location: out.redirect }); return res.end();
      }
      if (p === '/api/portal/social/login' && req.method === 'POST') {
        const b = await body(req), ip = portalClientIp(req);
        try { loginGuard().check('', ip); } catch (e) { return guardJson(res, e); }
        // Peek (don't consume) so a pending second factor can be retried with the same ticket.
        let tk; try { tk = social.peekTicket(b.ticket); } catch (e) { return json(res, e.status || 400, { error: e.message }); }
        if (tk.mode !== 'login') { social.dropTicket(b.ticket); return json(res, 400, { error: '第三方登录已过期，请重试' }); }
        const uid = social.resolve(tk.provider, tk.subject);
        const method = 'social:' + tk.provider;
        if (!uid) { social.dropTicket(b.ticket); portalGuardRecord(req, b, tk.email || tk.provider, false, 'social-unbound', method); return json(res, 403, { error: '这个第三方账号还没有绑定到任何账号，请先用账号密码登录后在设置里绑定' }); }
        const user = reg.prepare('SELECT * FROM users WHERE id = ?').get(uid);
        if (!user || user.maintenance) { social.dropTicket(b.ticket); return json(res, 403, { error: '账号不存在或不可用' }); }
        const gate = secondGate(req, user, b, 'social');
        if (gate.fail) { if (gate.badCode) portalGuardRecord(req, b, user.username, false, 'otp', method); return json(res, gate.status, gate.body); }
        social.dropTicket(b.ticket);  // success — spend it now
        return finishPortalLogin(res, user, b, portalGuardRecord(req, b, user.username, true, '', method), { mustSetup2fa: gate.forceSetup });
      }
      if (p === '/api/portal/social' && req.method === 'GET') {
        if (!mSelf) return json(res, 401, { error: '登录已失效' });
        return json(res, 200, { bindings: social.listFor(mSelf.id), hasSecond: factors.hasSecond(mSelf.id) });
      }
      if (p === '/api/portal/social/bind' && req.method === 'POST') {
        if (!mSelf) return json(res, 401, { error: '登录已失效' });
        const b = await body(req);
        // Linking forces 2FA: the account must already have a second factor (see auth-policy.canLinkSocial).
        if (!AUTHPOL.canLinkSocial(factors.hasSecond(mSelf.id))) return json(res, 400, { error: '绑定第三方账号前，请先启用两步验证或通行金钥', need2fa: true });
        let tk; try { tk = social.takeTicket(b.ticket); } catch (e) { return json(res, e.status || 400, { error: e.message }); }
        try { const list = social.bind(mSelf.id, tk.provider, tk.subject, tk.email); return json(res, 200, { ok: true, bindings: list }); }
        catch (e) { return json(res, e.status || 400, { error: e.message }); }
      }
      if (p === '/api/portal/social/unbind' && req.method === 'POST') {
        if (!mSelf) return json(res, 401, { error: '登录已失效' });
        const b = await body(req);
        return json(res, 200, { ok: true, bindings: social.unbind(mSelf.id, String(b.provider || '')) });
      }
      if (p === '/api/portal/social/config' && (req.method === 'GET' || req.method === 'PUT')) {
        if (!mSelf || !mSelf.admin) return json(res, 403, { error: '需要管理员权限' });
        if (req.method === 'GET') return json(res, 200, social.adminConf());
        const b = await body(req); return json(res, 200, social.saveConf(b));
      }
      return json(res, 404, { error: '接口不存在' });
    }
    // Fork: hidden hardware-key maintenance account. Enrol from the server (loopback) or a one-time
    // data/maint-enroll file, or while already signed in with a maintenance key; manage from loopback or
    // signed in as maintenance. Hidden otherwise (404).
    if (p.startsWith('/api/portal/maintenance')) {
      const ip = portalClientIp(req), asMaint = sess && sess.user_id === MAINTMOD.MAINT_ID, rp = AUTHF.rpFrom(req.headers);
      if (p === '/api/portal/maintenance' && req.method === 'GET') {
        if (!maint.mayManage(ip, asMaint)) return json(res, 404, { error: '接口不存在' });
        return json(res, 200, { keys: maintKeys(), enrollOpen: maint.mayEnroll(ip, asMaint), count: maint.countKeys() });
      }
      if (p === '/api/portal/maintenance/enroll/options' && req.method === 'POST') {
        if (!maint.mayEnroll(ip, asMaint)) return json(res, 403, { error: '只能在服务器本机，或放入一次性登记文件后登记安全金钥' });
        maint.ensureRow();
        try { return json(res, 200, factors.handle('POST', '/api/auth/passkey/register/options', {}, { userId: MAINTMOD.MAINT_ID, username: MAINTMOD.MAINT_USERNAME, name: MAINTMOD.MAINT_NAME }, rp)); }
        catch (e) { return json(res, e.status || 400, { error: e.message }); }
      }
      if (p === '/api/portal/maintenance/enroll' && req.method === 'POST') {
        const viaFile = !asMaint && !maint.isLoopback(ip) && maint.enrollFileOpen();
        if (!maint.mayEnroll(ip, asMaint)) return json(res, 403, { error: '只能在服务器本机，或放入一次性登记文件后登记安全金钥' });
        maint.ensureRow();
        const b = await body(req);
        try { const r = factors.handle('POST', '/api/auth/passkey/register', { credential: b.credential, name: b.name || '安全金钥' }, { userId: MAINTMOD.MAINT_ID, username: MAINTMOD.MAINT_USERNAME, name: MAINTMOD.MAINT_NAME }, rp); maint.enrolled(viaFile); log('登记维护安全金钥', 'ip', ip); return json(res, 200, { keys: maintKeys() }); }
        catch (e) { return json(res, e.status || 400, { error: e.message }); }
      }
      const km = p.match(/^\/api\/portal\/maintenance\/key\/([\w-]+)$/);
      if (km && req.method === 'DELETE') {
        if (!maint.mayManage(ip, asMaint)) return json(res, 404, { error: '接口不存在' });
        if (maint.countKeys() <= 1 && !maint.isLoopback(ip)) return json(res, 400, { error: '这是最后一把金钥，请在服务器本机删除，避免把自己锁在外面' });
        reg.prepare("DELETE FROM auth_factors WHERE id = ? AND user_id = ? AND kind = 'passkey'").run(km[1], MAINTMOD.MAINT_ID);
        log('删除维护安全金钥', 'ip', ip);
        return json(res, 200, { keys: maintKeys() });
      }
      if (p === '/api/portal/maintenance' && req.method === 'DELETE') {
        if (!maint.isLoopback(ip)) return json(res, 403, { error: '只能在服务器本机清除所有维护金钥' });
        reg.prepare("DELETE FROM auth_factors WHERE user_id = ? AND kind = 'passkey'").run(MAINTMOD.MAINT_ID);
        log('清除所有维护安全金钥');
        return json(res, 200, { keys: [] });
      }
      // Fork: the maintenance admin caps which modules a company may use; the normal admin can never exceed it.
      // Stored in the company itself and enforced there; the portal reaches it with the shared secret.
      if (p === '/api/portal/maintenance/module-cap' && (req.method === 'GET' || req.method === 'PUT')) {
        if (!maint.mayManage(ip, asMaint)) return json(res, 404, { error: '接口不存在' });
        const c = companyByCode(url.searchParams.get('company') || '');
        if (!c) return json(res, 404, { error: '公司不存在或已停用' });
        startCompany(c);
        if (!await waitCompany(c.port)) return json(res, 503, { error: '账套服务暂不可用' });
        const call = (method, bodyObj) => new Promise((resolve, reject) => {
          const data = bodyObj === undefined ? null : Buffer.from(JSON.stringify(bodyObj));
          const r = http.request({ host: '127.0.0.1', port: c.port, path: '/api/module-cap', method,
            headers: { 'content-type': 'application/json', 'x-xerp-portal-secret': PORTAL_SECRET, ...(data ? { 'content-length': data.length } : {}) } },
            rr => { const ch = []; rr.on('data', x => ch.push(x)); rr.on('end', () => { let j = {}; try { j = JSON.parse(Buffer.concat(ch)); } catch {} resolve({ status: rr.statusCode, data: j }); }); });
          r.on('error', reject); if (data) r.write(data); r.end();
        });
        try {
          if (req.method === 'GET') { const r = await call('GET'); return json(res, r.status, r.data); }
          const b = await body(req);
          const r = await call('PUT', { modules: Array.isArray(b.modules) ? b.modules : [] });
          if (r.status === 200) log('设置账套模块上限', c.code, (b.modules || []).join('、') || '（取消限制）');
          return json(res, r.status, r.data);
        } catch (e) { return json(res, 500, { error: '账套服务暂不可用' }); }
      }
      return json(res, 404, { error: '接口不存在' });
    }
    if (p.startsWith('/api/auth/')) return portalAuthFactors(req, res, p, sess);
    // Fork: sign-in records (admins: everyone; others: their own) and sign-in protection settings (global admins).
    if (p === '/api/portal/login-log' && req.method === 'GET') {
      if (!sess) return json(res, 401, { error: '登录已失效' });
      const me = reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id), q = Object.fromEntries(url.searchParams);
      return json(res, 200, loginGuard().list({ ...q, username: me.admin ? q.username : me.username }));
    }
    if (p === '/api/portal/brand' && (req.method === 'GET' || req.method === 'PUT')) {
      if (req.method === 'GET') return json(res, 200, brand.read());
      if (!sess) return json(res, 401, { error: '登录已失效' });
      const me = reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id);
      if (!me.admin) return json(res, 403, { error: '需要全局管理员权限' });
      if (process.env.XERP_DEMO === '1') return json(res, 403, { error: '演示环境不能修改' });
      try { const r = brand.save(await body(req)); log('修改品牌与登录页', me.username); return json(res, 200, r); } catch (e) { return json(res, e.status || 400, { error: e.message }); }
    }
    if ((p === '/api/portal/update' && req.method === 'GET') || (p === '/api/portal/update/install' && req.method === 'POST')) {
      const me = sess && reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id);
      if (!me) return json(res, 401, { error: '登录已失效' });
      if (!me.admin) return json(res, 403, { error: '需要全局管理员权限' });
      if (req.method === 'GET') {
        const st = selfUpdate.status();
        if (url.searchParams.get('check') === '1' && st.supported) { try { Object.assign(st, await selfUpdate.check()); } catch (e) { st.checkError = e.message; } }
        return json(res, 200, st);
      }
      // Replacing the program is asked for with the password again, so an unattended or stolen session cannot do it.
      const b = await body(req), key = 'update|' + me.id;
      if (!checkPortalLoginLimit(key, LOGIN_LIMIT)) return json(res, 429, { error: '密码错误次数过多，请 15 分钟后再试' });
      const a = Buffer.from(hashPwd(String(b.password || ''), me.salt).hash, 'hex'), h = Buffer.from(me.hash || '', 'hex');
      if (a.length !== h.length || !crypto.timingSafeEqual(a, h)) { recordPortalLoginFail(key); return json(res, 403, { error: '密码不正确' }); }
      loginFails.delete(key);
      try { return json(res, 200, await selfUpdate.install(String(b.version || ''), me.username)); }
      catch (e) { log('一键更新未执行：' + e.message); return json(res, 409, { error: e.message }); }
    }
    if (p === '/api/portal/login-guard' && (req.method === 'GET' || req.method === 'PUT')) {
      if (!sess) return json(res, 401, { error: '登录已失效' });
      const me = reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id);
      if (!me.admin) return json(res, 403, { error: '需要全局管理员权限' });
      if (req.method === 'GET') return json(res, 200, loginGuard().publicConf());
      if (process.env.XERP_DEMO === '1') return json(res, 403, { error: '演示环境不能修改' });
      try { const r = loginGuard().saveConf(await body(req)); log('修改登录防护设置', me.username); return json(res, 200, r); } catch (e) { return guardJson(res, e); }
    }
    if (p === '/api/portal/open-api/logs' && req.method === 'GET') {
      if (!sess) return json(res, 401, { error: '登录已失效' });
      const user = reg.prepare('SELECT admin FROM users WHERE id=?').get(sess.user_id);
      if (!user?.admin) return json(res, 403, { error: '需要全局管理员权限' });
      return json(res, 200, reg.prepare('SELECT * FROM open_api_gateway_calls ORDER BY id DESC LIMIT 200').all());
    }
    if (p === '/api/portal/accounting/report' && req.method === 'GET') {
      if (!sess) return json(res,401,{error:'登录已失效'});
      const user=reg.prepare('SELECT * FROM users WHERE id=?').get(sess.user_id),codes=[...new Set((url.searchParams.get('companies')||'').split(',').filter(Boolean))],bookCode=url.searchParams.get('bookCode')||'';
      if(!codes.length||codes.length>20||!bookCode)return json(res,400,{error:'请选择 1～20 个公司及相同账簿编码'});
      const targets=[];for(const code of codes){const c=companyByCode(code);if(!c)return json(res,404,{error:'公司不存在或已停用，请核对公司代码或联系管理员启用'});const member=memberOf(user.id,c.id);if(!user.admin&&!member)return json(res,403,{error:'无权读取所选公司'});targets.push({c,member});}
      const rows=[];for(const {c,member} of targets){let token;try{
        if(!await waitCompany(c.port))throw new Error('账套服务暂不可用');
        const cu=ensureCompanyUser(c,user,member?.role||'admin');token=mintCompanyToken(c,cu.id);
        const read=async path=>{const response=await fetch('http://127.0.0.1:'+c.port+path,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(10000)});const result=await response.json();if(!response.ok)throw new Error(result.error||'无权读取财务账簿');return result;};
        const books=await read('/api/accounting/books'),book=books.find(b=>b.code===bookCode);if(!book)throw new Error('该公司没有对应账簿');
        const query=new URLSearchParams();for(const k of ['from','to'])if(url.searchParams.get(k))query.set(k,url.searchParams.get(k));
        const report=await read('/api/accounting/books/'+encodeURIComponent(book.id)+'/report?'+query);rows.push({company:c.code,name:c.name,bookCode,report});
      }catch(error){rows.push({company:c.code,name:c.name,error:error.message});}finally{if(token)revokeCompanyToken(c,token);}}
      return json(res,200,{bookCode,rows,incomplete:rows.some(r=>r.error||r.report?.pending||r.report?.errors||r.report?.unprocessed),consolidated:false});
    }
    if (p === '/api/portal/switch' && req.method === 'POST') {
      if (!sess) return json(res, 401, { error: '登录已失效' });
      const b = await body(req);
      const user = reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id);
      const c = companyByCode(String(b.company || ''));
      if (!c) return json(res, 404, { error: '公司不存在' });
      const m = memberOf(user.id, c.id);
      if (!m && !user.admin) return json(res, 403, { error: '这个账号没有加入该公司' });
      const oldCompany = companyById(sess.company_id);
      if (oldCompany) revokeCompanyToken(oldCompany, sess.company_token);
      const cu = ensureCompanyUser(c, user, m ? m.role : 'admin');
      const ct = mintCompanyToken(c, cu.id);
      reg.prepare('UPDATE sessions SET company_id = ?, company_token = ? WHERE token = ?').run(c.id, ct, sess.token);
      const out = loginPayload(user, c);
      out.token = sess.token;
      return json(res, 200, out);
    }
    if (p === '/api/portal/logout' && req.method === 'POST') {
      if (sess) {
        revokeCompanyToken(companyById(sess.company_id), sess.company_token);
        reg.prepare('DELETE FROM sessions WHERE token = ?').run(sess.token);
      }
      return json(res, 200, { ok: true });
    }
    if (p === '/api/portal/companies' && req.method === 'GET') {
      if (!sess) return json(res, 401, { error: '登录已失效' });
      const me = reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id);
      const mine = memberOf(me.id, sess.company_id);
      if (!me.admin && (!mine || mine.role !== 'admin')) return json(res, 403, { error: '只有管理员能管理公司' });
      const allCos = reg.prepare('SELECT id, code, name, enabled, created FROM companies ORDER BY created').all();
      const visible = me.admin ? allCos : allCos.filter(c => canManage(me, c.id));
      return json(res, 200, { companies: visible });
    }
    if (p === '/api/portal/companies' && req.method === 'POST') {
      if (!sess) return json(res, 401, { error: '登录已失效' });
      const me = reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id);
      const mine = memberOf(me.id, sess.company_id);
      if (!me.admin && (!mine || mine.role !== 'admin')) return json(res, 403, { error: '只有管理员能新建公司' });
      const b = await body(req);
      const name = String(b.name || '').trim(), code = String(b.code || '').trim().toLowerCase();
      if (!name) return json(res, 400, { error: '请填写公司名称' });
      if (!/^[a-z0-9_-]{2,20}$/.test(code)) return json(res, 400, { error: '公司编码只能是 2-20 位字母、数字、- 或 _' });
      if (companyByCode(code) || reg.prepare('SELECT 1 FROM companies WHERE code = ?').get(code)) return json(res, 409, { error: '公司编码已存在' });
      const id = uid('co'), dir = path.join(DATA_DIR, 'companies', code), port = await nextPort();
      reg.prepare('INSERT INTO companies (id, code, name, dir, port, enabled, created) VALUES (?,?,?,?,?,?,?)').run(id, code, name, dir, port, 1, new Date().toISOString());
      const c = companyById(id);
      initCompany(c);
      syncCompanyNameToDb(c, name);
      reg.prepare('INSERT INTO members (user_id, company_id, role) VALUES (?,?,?)').run(me.id, id, 'admin');
      startCompany(c);
      if (!await waitCompany(c.port)) return json(res, 500, { error: '新公司已创建，但账套服务启动失败，请查看服务器日志' });
      return json(res, 200, { ok: true, company: { id, code, name }, companies: memberships(me.id).map(x => ({ code: x.code, name: x.name })) });
    }
    const coMatch = /^\/api\/portal\/companies\/([a-z0-9_-]{2,20})$/.exec(p);
    if (coMatch && req.method === 'PUT') {
      if (!sess) return json(res, 401, { error: '登录已失效' });
      const me = reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id);
      const c = reg.prepare('SELECT * FROM companies WHERE code = ?').get(coMatch[1]);
      if (!c) return json(res, 404, { error: '公司不存在' });
      if (!canManage(me, c.id)) return json(res, 403, { error: '只有管理员能管理公司' });
      const b = await body(req);
      const nextName = b.name != null ? String(b.name).trim().slice(0, 40) : c.name;
      if (!nextName) return json(res, 400, { error: '公司名称不能为空' });
      const nextEnabled = b.enabled != null ? (b.enabled ? 1 : 0) : c.enabled;
      if (c.code === 'default' && !nextEnabled) return json(res, 400, { error: '默认公司不能停用' });
      if (c.id === sess.company_id && !nextEnabled) return json(res, 400, { error: '不能停用当前正在使用的公司，请先切换到其他公司' });
      reg.prepare('UPDATE companies SET name = ?, enabled = ? WHERE id = ?').run(nextName, nextEnabled, c.id);
      const updated = companyById(c.id);
      syncCompanyNameToDb(updated, nextName);
      if (c.enabled && !nextEnabled) {
        reg.prepare('DELETE FROM sessions WHERE company_id = ?').run(c.id);
        await stopCompany(updated);
      } else if (!c.enabled && nextEnabled) {
        const port = await nextPort(updated.id, updated.port);
        if (port !== updated.port) {
          reg.prepare('UPDATE companies SET port = ? WHERE id = ?').run(port, updated.id);
          updated.port = port;
        }
        startCompany(updated);
        if (!await waitCompany(updated.port)) return json(res, 500, { error: '公司已启用，但账套服务启动失败' });
      }
      return json(res, 200, { ok: true, companies: memberships(me.id).map(x => ({ code: x.code, name: x.name })) });
    }
    if (coMatch && req.method === 'DELETE') {
      if (!sess) return json(res, 401, { error: '登录已失效' });
      const me = reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id);
      const c = reg.prepare('SELECT * FROM companies WHERE code = ?').get(coMatch[1]);
      if (!c) return json(res, 404, { error: '公司不存在' });
      if (!me.admin && !canManage(me, c.id)) return json(res, 403, { error: '只有管理员能删除公司' });
      if (c.code === 'default') return json(res, 400, { error: '默认公司不能删除' });
      if (c.id === sess.company_id) return json(res, 400, { error: '不能删除当前正在使用的公司，请先切换到其他公司' });
      reg.prepare('UPDATE companies SET enabled = 0 WHERE id = ?').run(c.id);
      reg.prepare('DELETE FROM sessions WHERE company_id = ?').run(c.id);
      reg.prepare('DELETE FROM members WHERE company_id = ?').run(c.id);
      await stopCompany(c);
      reg.prepare('DELETE FROM companies WHERE id = ?').run(c.id);
      const safeBase = path.resolve(DATA_DIR, 'companies') + path.sep;
      const targetDir = path.resolve(c.dir);
      if (targetDir.startsWith(safeBase)) {
        try { fs.rmSync(targetDir, { recursive: true, force: true }); } catch (e) {}
      }
      return json(res, 200, { ok: true, companies: memberships(me.id).map(x => ({ code: x.code, name: x.name })) });
    }
    if (p === '/api/portal/users' && req.method === 'GET') {
      if (!sess) return json(res, 401, { error: '登录已失效' });
      const me = reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id);
      const mine = memberOf(me.id, sess.company_id);
      if (!me.admin && (!mine || mine.role !== 'admin')) return json(res, 403, { error: '只有管理员能查看全局成员' });
      const manageableCos = reg.prepare('SELECT * FROM companies ORDER BY created').all().filter(c => canManage(me, c.id));
      const companyRoles = {}, companyUsersMap = {};
      for (const c of manageableCos) {
        try { syncCompanyUsers(c, false); } catch (e) {}
        const info = companyRolesAndUsers(c);
        companyRoles[c.code] = info.roles;
        companyUsersMap[c.code] = info.usersByName;
      }
      const users = reg.prepare('SELECT id, username, name, admin FROM users ORDER BY created').all();
      const mems = reg.prepare('SELECT m.user_id, m.company_id, c.code, m.role FROM members m JOIN companies c ON c.id = m.company_id').all();
      const byU = {};
      for (const m of mems) {
        if (!canManage(me, m.company_id)) continue;
        (byU[m.user_id] ||= {})[m.code] = m.role;
      }
      const visibleUsers = me.admin ? users : users.filter(u => u.id === me.id || Object.keys(byU[u.id] || {}).length > 0);
      return json(res, 200, {
        companyRoles,
        users: visibleUsers.map(u => {
          const companies = byU[u.id] || {};
          const companyRoleIds = {}, companyRoleNames = {};
          for (const [code, r] of Object.entries(companies)) {
            const cu = (companyUsersMap[code] || {})[u.username];
            companyRoleIds[code] = cu ? cu.roleId : (r === 'admin' ? '__admin__' : '');
            companyRoleNames[code] = cu ? cu.roleName : (r === 'admin' ? ADMIN_ROLE_NAME : '普通用户');
          }
          return { username: u.username, name: u.name || u.username, admin: !!u.admin, companies, companyRoleIds, companyRoleNames };
        }),
      });
    }
    if (p === '/api/portal/members/batch' && req.method === 'POST') {
      if (!sess) return json(res, 401, { error: '登录已失效' });
      const me = reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id);
      const mine = memberOf(me.id, sess.company_id);
      if (!me.admin && (!mine || mine.role !== 'admin')) return json(res, 403, { error: '只有管理员能分配账套权限' });
      const b = await body(req);
      const username = String(b.username || '').trim();
      if (!/^[a-zA-Z0-9_.-]{2,32}$/.test(username) || username === MAINTMOD.MAINT_USERNAME) return json(res, 400, { error: '用户名只能是 2-32 位字母、数字、. _ -' });
      let user = userByName(username);
      const isNewUser = !user;
      const newPwd = String(b.password || '');
      if (isNewUser) {
        if (newPwd.length < MIN_PWD_LEN) return json(res, 400, { error: `新账号需要设置至少 ${MIN_PWD_LEN} 位密码` });
      }
      if (newPwd && pwdProblem(newPwd)) return json(res, 400, { error: pwdProblem(newPwd) });
      const roleMode = b.role === 'admin' ? 'admin' : b.role === 'user' ? 'user' : 'keep';
      const companyRoleMap = b.companyRoles && typeof b.companyRoles === 'object' ? b.companyRoles : {};
      const wantCodes = new Set(Array.isArray(b.companies) ? b.companies.map(x => String(x || '').trim()) : []);
      const allCos = reg.prepare('SELECT * FROM companies').all().filter(c => canManage(me, c.id));
      const plan = [];
      for (const c of allCos) {
        const prev = user ? memberOf(user.id, c.id) : null;
        const want = wantCodes.has(c.code);
        if (want) {
          const rawRoleId = companyRoleMap[c.code] != null ? String(companyRoleMap[c.code]).trim() : '';
          let targetRole = roleMode === 'keep' ? (prev ? prev.role : 'user') : roleMode;
          let targetRoleId = null;
          if (rawRoleId === '__admin__') {
            targetRole = 'admin';
          } else if (rawRoleId) {
            targetRole = 'user';
            targetRoleId = rawRoleId;
          }
          if (prev && prev.role === 'admin' && targetRole !== 'admin') {
            const admins = reg.prepare("SELECT COUNT(*) AS n FROM members WHERE company_id = ? AND role = 'admin'").get(c.id).n;
            if (admins <= 1) return json(res, 400, { error: `公司「${c.name}」至少要保留一个管理员` });
          }
          plan.push({ c, action: 'upsert', targetRole, targetRoleId, demoted: !!(prev && prev.role === 'admin' && targetRole !== 'admin') });
        } else if (prev) {
          if (prev.role === 'admin') {
            const admins = reg.prepare("SELECT COUNT(*) AS n FROM members WHERE company_id = ? AND role = 'admin'").get(c.id).n;
            if (admins <= 1) return json(res, 400, { error: `公司「${c.name}」至少要保留一个管理员` });
          }
          plan.push({ c, action: 'remove' });
        }
      }
      reg.exec('BEGIN IMMEDIATE');
      try {
        if (isNewUser) {
          const hp = hashPwd(String(b.password || ''));
          reg.prepare('INSERT INTO users (id, username, name, salt, hash, admin, created) VALUES (?,?,?,?,?,0,?)')
            .run(uid('gu'), username, String(b.name || '').trim() || username, hp.salt, hp.hash, new Date().toISOString());
          user = userByName(username);
        }
        for (const step of plan) {
          if (step.action === 'upsert') {
            reg.prepare('INSERT INTO members (user_id, company_id, role) VALUES (?,?,?) ON CONFLICT(user_id, company_id) DO UPDATE SET role = excluded.role').run(user.id, step.c.id, step.targetRole);
            if (step.demoted) reg.prepare('DELETE FROM sessions WHERE user_id = ? AND company_id = ?').run(user.id, step.c.id);
          } else {
            reg.prepare('DELETE FROM members WHERE user_id = ? AND company_id = ?').run(user.id, step.c.id);
            reg.prepare('DELETE FROM sessions WHERE user_id = ? AND company_id = ?').run(user.id, step.c.id);
          }
        }
        reg.exec('COMMIT');
      } catch (e) {
        try { reg.exec('ROLLBACK'); } catch (x) {}
        throw e;
      }
      for (const step of plan) {
        if (step.action === 'upsert') syncCompanyMember(step.c, user, step.targetRole, { revoke: step.demoted, roleId: step.targetRoleId });
        else syncCompanyMember(step.c, user, 'user', { disable: true, revoke: true });
      }
      if (!isNewUser && newPwd) { const err = setAccountPassword(me, user, newPwd); if (err) return json(res, 403, { error: err }); return json(res, 200, { ok: true, passwordChanged: true }); }
      return json(res, 200, { ok: true });
    }
    if (p === '/api/portal/members' && req.method === 'GET') {
      if (!sess) return json(res, 401, { error: '登录已失效' });
      const me = reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id);
      const c = companyByCode(String(url.searchParams.get('company') || ''));
      if (!c) return json(res, 404, { error: '公司不存在' });
      if (!canManage(me, c.id)) return json(res, 403, { error: '只有管理员能管理成员' });
      try { syncCompanyUsers(c, false); } catch (e) {}
      const info = companyRolesAndUsers(c);
      const rows = reg.prepare('SELECT u.username, u.name, m.role FROM members m JOIN users u ON u.id = m.user_id WHERE m.company_id = ? ORDER BY m.rowid').all(c.id);
      const enriched = rows.map(r => {
        const cu = info.usersByName[r.username];
        return {
          username: r.username,
          name: (cu && cu.name) || r.name || r.username,
          role: r.role,
          roleId: cu ? cu.roleId : (r.role === 'admin' ? '__admin__' : ''),
          roleName: cu ? cu.roleName : (r.role === 'admin' ? ADMIN_ROLE_NAME : '普通用户'),
        };
      });
      return json(res, 200, { members: enriched, roles: info.roles });
    }
    if (p === '/api/portal/members' && req.method === 'POST') {
      if (!sess) return json(res, 401, { error: '登录已失效' });
      const me = reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id);
      const b = await body(req);
      const c = companyByCode(String(b.company || ''));
      if (!c) return json(res, 404, { error: '公司不存在' });
      if (!canManage(me, c.id)) return json(res, 403, { error: '只有管理员能管理成员' });
      const username = String(b.username || '').trim();
      if (!/^[a-zA-Z0-9_.-]{2,32}$/.test(username) || username === MAINTMOD.MAINT_USERNAME) return json(res, 400, { error: '用户名只能是 2-32 位字母、数字、. _ -' });
      let user = userByName(username);
      const newPwd = String(b.password || ''), existed = !!user;
      if (newPwd && pwdProblem(newPwd)) return json(res, 400, { error: pwdProblem(newPwd) });
      if (!user) {
        const pwd = newPwd;
        if (pwd.length < MIN_PWD_LEN) return json(res, 400, { error: `新账号需要设置至少 ${MIN_PWD_LEN} 位密码` });
        const p = hashPwd(pwd);
        reg.prepare('INSERT INTO users (id, username, name, salt, hash, admin, created) VALUES (?,?,?,?,?,0,?)')
          .run(uid('gu'), username, String(b.name || '').trim() || username, p.salt, p.hash, new Date().toISOString());
        user = userByName(username);
      }
      const rawRoleId = b.roleId != null ? String(b.roleId).trim() : '';
      const role = (rawRoleId === '__admin__' || b.role === 'admin') ? 'admin' : 'user';
      const roleId = role === 'admin' ? null : (rawRoleId || null);
      const prev = memberOf(user.id, c.id);
      if (prev && prev.role === 'admin' && role !== 'admin') {
        const admins = reg.prepare("SELECT COUNT(*) AS n FROM members WHERE company_id = ? AND role = 'admin'").get(c.id).n;
        if (admins <= 1) return json(res, 400, { error: '公司至少要保留一个管理员' });
      }
      reg.prepare('INSERT INTO members (user_id, company_id, role) VALUES (?,?,?) ON CONFLICT(user_id, company_id) DO UPDATE SET role = excluded.role').run(user.id, c.id, role);
      const demoted = !!(prev && prev.role === 'admin' && role !== 'admin');
      syncCompanyMember(c, user, role, { revoke: demoted, roleId });
      if (demoted) reg.prepare('DELETE FROM sessions WHERE user_id = ? AND company_id = ?').run(user.id, c.id);
      if (existed && newPwd) { const err = setAccountPassword(me, user, newPwd); if (err) return json(res, 403, { error: err }); return json(res, 200, { ok: true, passwordChanged: true }); }
      return json(res, 200, { ok: true });
    }
    if (p === '/api/portal/members' && req.method === 'DELETE') {
      if (!sess) return json(res, 401, { error: '登录已失效' });
      const me = reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id);
      const c = companyByCode(String(url.searchParams.get('company') || ''));
      if (!c) return json(res, 404, { error: '公司不存在' });
      if (!canManage(me, c.id)) return json(res, 403, { error: '只有管理员能管理成员' });
      const u = userByName(String(url.searchParams.get('username') || ''));
      if (!u) return json(res, 404, { error: '账号不存在' });
      const target = memberOf(u.id, c.id);
      if (target && target.role === 'admin') {
        const admins = reg.prepare("SELECT COUNT(*) AS n FROM members WHERE company_id = ? AND role = 'admin'").get(c.id).n;
        if (admins <= 1) return json(res, 400, { error: '公司至少要保留一个管理员' });
      }
      reg.prepare('DELETE FROM members WHERE user_id = ? AND company_id = ?').run(u.id, c.id);
      reg.prepare('DELETE FROM sessions WHERE user_id = ? AND company_id = ?').run(u.id, c.id);
      syncCompanyMember(c, u, 'user', { disable: true, revoke: true });
      return json(res, 200, { ok: true });
    }
    const mPubShort = /^\/(r|q)\/([^/]+)\/([^/]+)(\/.*)?$/.exec(p);
    if (mPubShort) {
      const kind = mPubShort[1], cCode = decodeURIComponent(mPubShort[2]), tok = mPubShort[3], rest = mPubShort[4] || '';
      const target = companyByCode(cCode);
      if (!target || !target.enabled) {
        const msg = LINK_GONE;
        if ((req.headers.accept || '').includes('application/json') || url.searchParams.get('format') === 'json') return json(res, 404, { error: msg });
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(`<!doctype html><meta charset="utf-8"><title>404</title><p style="font-family:system-ui;padding:24px">${msg}</p>`);
      }
      const mappedPath = kind === 'r' ? `/api/public/repair-intake/${tok}${rest}` : `/api/public/quote/${tok}${rest}`;
      req.url = mappedPath + url.search;
      return proxy(req, res, target, null, null, { 'x-xerp-company-code': target.code });
    }
    const company = sess ? companyById(sess.company_id) : null;
    if (p.startsWith('/api/')) {
      const mPubScoped = /^\/api\/public\/c\/([^/]+)(\/.*)$/.exec(p);
      if (mPubScoped) {
        const cCode = decodeURIComponent(mPubScoped[1]);
        const target = companyByCode(cCode);
        if (!target || !target.enabled) return json(res, 404, { error: LINK_GONE });
        req.url = '/api/public' + mPubScoped[2] + url.search;
        return proxy(req, res, target, null, null, { 'x-xerp-company-code': target.code });
      }
      if (p.startsWith('/api/public/') && url.searchParams.has('c')) {
        const cCode = String(url.searchParams.get('c') || '').trim();
        const target = cCode ? companyByCode(cCode) : null;
        if (!target || !target.enabled) return json(res, 404, { error: '账套不存在或已停用' });
        return proxy(req, res, target, null, null, { 'x-xerp-company-code': target.code });
      }
      if (p === '/api/ping' || p.startsWith('/api/public/')) return proxy(req, res, company || ensureDefaultCompany(), null);
      if (p.startsWith('/api/plugin/') || p === '/api/ecommerce/plugin-ping' || p === '/api/ecommerce/plugin-import') {
        const hAuth = String(req.headers.authorization || '');
        const rawTok = String(req.headers['x-plugin-token'] || (hAuth.startsWith('Bearer xerp_pt_') ? hAuth.slice(7) : '')).trim();
        let target = company || ensureDefaultCompany();
        if (rawTok.startsWith('xerp_pt_')) {
          const h = crypto.createHash('sha256').update(rawTok).digest('hex');
          for (const c of reg.prepare('SELECT * FROM companies WHERE enabled = 1').all()) {
            if (!fs.existsSync(path.join(c.dir, 'erp.db'))) continue;
            const db = companyDb(c);
            try {
              const row = db.prepare("SELECT value FROM meta WHERE key = 'settings'").get();
              const s = row ? JSON.parse(row.value) : {};
              if (Array.isArray(s.pluginTokens) && s.pluginTokens.some(t => !t.revoked && t.hash === h)) { target = c; break; }
            } catch {} finally { db.close(); }
          }
        }
        return proxy(req, res, target, null);
      }
      if (!sess || !company) return json(res, 401, { error: '登录已失效，请重新登录' });
      if(req.headers['x-xerp-company'] && req.headers['x-xerp-company']!==encodeURIComponent(company.code))
        return json(res,409,{error:'其他页面已切换公司，请刷新并确认当前公司后重试'});
      const me = reg.prepare('SELECT * FROM users WHERE id = ?').get(sess.user_id);
      const m = me && memberOf(me.id, company.id);
      if (!me || (!m && !me.admin)) {
        revokeCompanyToken(company, sess.company_token);
        reg.prepare('DELETE FROM sessions WHERE token = ?').run(sess.token);
        return json(res, 401, { error: '登录已失效，请重新登录' });
      }
      if (p === '/api/settings/network' && (req.method === 'GET' || req.method === 'PUT')) {
        if (!me.admin) return json(res, 403, { error: '仅全局管理员可查看或修改网络监听设置' });
        if (req.method === 'GET') return json(res, 200, portalNetworkStatus());
        const b = await body(req);
        if (typeof b.allowPublicIpv6 !== 'boolean') return json(res, 400, { error: 'allowPublicIpv6 必须是布尔值' });
        setPortalMeta('allowPublicIpv6', b.allowPublicIpv6 ? '1' : '0');
        log('管理员 ' + me.username + (b.allowPublicIpv6 ? ' 开启了公网 IPv6 监听（重启后生效）' : ' 关闭了公网 IPv6 监听（重启后生效）'));
        return json(res, 200, { ok: true, ...portalNetworkStatus() });
      }
      const syncAuth = req.method !== 'GET' && (p === '/api/users' || p.startsWith('/api/users/') || p === '/api/password' || (req.method==='DELETE'&&p.startsWith('/api/employees/')&&url.searchParams.get('delUser')==='1'));
      if (req.method === 'POST' && p === '/api/users') {
        const b = await body(req);
        const newUname = String(b.username || '').trim();
        const existingG = newUname ? userByName(newUname) : null;
        if (!me.admin && existingG && (existingG.admin || !memberOf(existingG.id, company.id))) {
          return json(res, 409, { error: '该用户名已存在于其他账套，请更换用户名或联系全局管理员添加成员' });
        }
        const rawBuf = Buffer.from(JSON.stringify(b), 'utf8');
        const headers = { ...req.headers, host: '127.0.0.1:' + company.port, authorization: 'Bearer ' + sess.company_token, 'content-type': 'application/json', 'content-length': String(rawBuf.length) };
        const pr = http.request({ host: '127.0.0.1', port: company.port, path: req.url, method: req.method, headers }, r => {
          if (r.statusCode >= 200 && r.statusCode < 300) { try { syncCompanyUsers(company, true, me, newUname); } catch (e) {} }
          res.writeHead(r.statusCode || 502, r.headers);
          r.pipe(res);
        });
        pr.on('error', () => { if (!res.headersSent) json(res, 502, { error: '账套服务未启动，请稍后重试' }); else res.end(); });
        return pr.end(rawBuf);
      }
      let targetUname = null;
      if (syncAuth) {
        if (p === '/api/password') targetUname = me.username;
        else if (p.startsWith('/api/users/')) {
          const uidSeg = decodeURIComponent(p.split('/')[3] || '');
          try {
            const cdb = companyDb(company);
            try { const row = cdb.prepare('SELECT username FROM users WHERE id = ?').get(uidSeg); if (row) targetUname = row.username; }
            finally { cdb.close(); }
          } catch (e) {}
        }
      }
      const syncSettings = req.method === 'PUT' && p === '/api/settings';
      const onOk = (syncAuth || syncSettings) ? () => {
        if (syncAuth) syncCompanyUsers(company, true, me, targetUname, sess.token);
        if (syncSettings) syncCompanyNameFromDb(company);
      } : null;
      return proxy(req, res, company, sess.company_token, onOk);
    }
    return proxy(req, res, ensureDefaultCompany(), null);
  } catch (e) {
    json(res, 500, { error: e.message || '服务器错误' });
  }
});

function resetAdminPassword(pwd) {
  if (!pwd || pwd.length < MIN_PWD_LEN) throw Error(`管理员密码长度不足（当前安全策略要求至少 ${MIN_PWD_LEN} 位），已保留初始化文件`);
  const p = hashPwd(pwd);
  const adm = userByName('admin');
  let changed = false, failed=false;
  if (adm) {
    reg.prepare('UPDATE users SET salt = ?, hash = ? WHERE id = ?').run(p.salt, p.hash, adm.id);
    reg.prepare('DELETE FROM sessions WHERE user_id = ?').run(adm.id);
    changed = true;
  }
  for (const c of reg.prepare('SELECT * FROM companies WHERE enabled = 1').all()) {
    if (!fs.existsSync(path.join(c.dir, 'erp.db'))) continue;
    const db = companyDb(c);
    try {
      const row = db.prepare("SELECT id FROM users WHERE username = 'admin' AND disabled = 0").get();
      if (row) {
        db.prepare('UPDATE users SET salt = ?, hash = ? WHERE id = ?').run(p.salt, p.hash, row.id);
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
        changed = true;
      }
    } catch (e) { failed=true; log('重置账套管理员密码失败', c.code, e.message); }
    finally { db.close(); }
  }
  if(failed||!changed)throw Error('管理员密码未完全更新，请核对日志后重试，初始化文件已保留');
  if (changed) log('已按安装向导重置管理员 admin 密码');
}

async function boot() {
  const def = migrateDefaultCompanyName(ensureDefaultCompany());
  let adminPwd = '', pwdReadErr = false;
  const pwdFiles = [arg('admin-password-file'), path.join(DATA_DIR, 'admin-password'), path.join(DATA_DIR, 'admin-password.txt')];
  for (const f of pwdFiles) {
    if (f && fs.existsSync(f)) {
      try { adminPwd = fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '').replace(/[\r\n]+$/, ''); }
      catch (e) { pwdReadErr = true; log('读取管理员初始密码文件失败', f, e.message); }
      break;
    }
  }
  if(pwdReadErr||(adminPwd.length<MIN_PWD_LEN&&pwdFiles.some(f=>f&&fs.existsSync(f)))){
    log(`管理员密码文件无效（当前安全策略要求至少 ${MIN_PWD_LEN} 位），已保留密码文件并停止启动`);
    // Provide diagnostics without initializing any database or enabling login.
    setupBlocked=true;
    return listenPortal();
  }
  const initOk = initCompany(def, adminPwd);
  if(!initOk)throw Error('默认账套初始化失败，已保留密码文件');
  migrateDefaultUsers(def);
  if (adminPwd.length >= MIN_PWD_LEN) resetAdminPassword(adminPwd);
  if (!pwdReadErr && initOk) {
    for (const f of pwdFiles) { try { if (f && fs.existsSync(f)) fs.unlinkSync(f); } catch (e) {} }
  }
  for (const c of reg.prepare('SELECT * FROM companies WHERE enabled = 1').all()) {
    if (c.id !== def.id) initCompany(c);
    if (!fs.existsSync(path.join(c.dir, 'erp.db'))) continue;
    const port = await nextPort(c.id, c.port);
    if (port !== c.port) {
      reg.prepare('UPDATE companies SET port = ? WHERE id = ?').run(port, c.id);
      c.port = port;
    }
    startCompany(c);
    await waitCompany(c.port);
    syncCompanyUsers(c, false);
  }
  listenPortal();
}
function listenPortal(){
  // 默认仅监听 IPv4（0.0.0.0），不暴露公网 IPv6；仅在管理员显式开启或指定 --host/ERP_HOST 时监听 ::
  let listenHost = EXPLICIT_HOST || (getAllowPublicIpv6() ? '::' : '0.0.0.0');
  activeListenHost = listenHost;
  server.on('error', e => {
    if (!EXPLICIT_HOST && listenHost === '::' && ['EAFNOSUPPORT', 'EADDRNOTAVAIL', 'EINVAL'].includes(e.code)) {
      log('本机没有启用 IPv6，网关改为只监听 IPv4');
      listenHost = '0.0.0.0';
      activeListenHost = listenHost;
      return server.listen(PORT, listenHost);
    }
    log(e.code === 'EADDRINUSE' ? `启动失败：网关端口 ${PORT} 已被占用` : '启动失败：' + e.message);
    process.exit(1);
  });
  server.listen(PORT, listenHost, () => {
    activeListenHost = listenHost;
    log('x.erp 网关已启动（' + (listenHost === '::' ? 'IPv4/IPv6 双栈，公网 IPv6 已开启' : '仅 IPv4 ' + listenHost + '，公网 IPv6 已关闭') + '），端口 ' + PORT + '，账套端口从 ' + BASE_PORT + ' 起');
    // Fork: the company server that made the first password runs before its output is relayed, so show it here.
    selfUpdate.listening().catch(e => log('更新检查失败：' + e.message));
    try { const pw = fs.readFileSync(path.join(DATA_DIR, 'initial-admin-password.txt'), 'utf8').trim(); if (pw) log('管理员初始密码：账号 admin，密码 ' + pw + '（首次登录后须修改，修改后自动删除）'); } catch { /* none */ }
  });
}
const shutdownPortal = () => {
  if (stopping) return;
  log('网关停止');
  stopChildren();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
};
selfUpdate.onStop(shutdownPortal);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  try { process.on(sig, shutdownPortal); } catch (e) {}
}
boot().catch(e => { log('启动失败：' + e.message); process.exit(1); });
