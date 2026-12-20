'use strict';
// Fork (see AGENTS.md): sign-in records, attempt limits and Cloudflare Turnstile, shared by the portal
// (portal.js, its registry database) and a company server started on its own (server.js).
//
// - Every sign-in attempt is recorded: account, result, method (password / passkey / two-step code), IP,
//   device (from the User-Agent), the browser's device ID and fingerprint, and whether the device is new.
// - Limits come from the records, so they survive restarts. Inside the window: too many failures for one account
//   from one IP, for one account from all IPs together, or from one IP for any accounts, locks further attempts
//   for the lock time. (Locking per account and IP first keeps one person's typos from locking out the others.)
// - Turnstile (optional, off by default, the only outbound call here): the login page shows the widget and the
//   server checks its token with Cloudflare before looking at the password.
const crypto = require('crypto');

// Fork (req 1): default login-record retention is 90 days (admin-configurable 7–3650); records older than
// keepDays are pruned daily (and opportunistically on write), plus a hard cap of 50000 rows.
const DEFAULTS = { maxPerAccount: 8, maxPerAccountAll: 20, maxPerIp: 30, windowMin: 15, lockMin: 15, keepDays: 90, turnstile: { enabled: false, siteKey: '', secretKey: '' } };
const TURNSTILE_URL = () => process.env.XERP_TURNSTILE_URL || 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const RECAPTCHA_URL = () => process.env.XERP_RECAPTCHA_URL || 'https://www.google.com/recaptcha/api/siteverify';
// The human check: Cloudflare Turnstile or Google reCAPTCHA (v2 checkbox). One provider is active at a time.
const CAPTCHA = { turnstile: { url: TURNSTILE_URL, label: 'Turnstile' }, recaptcha: { url: RECAPTCHA_URL, label: 'reCAPTCHA' } };
const int = (v, d, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : d; };

class GuardError extends Error { constructor(message, status = 400, extra) { super(message); this.status = status; this.extra = extra; } }

// "Chrome 131 · Windows", "Safari · iPhone", "x.erp App · Android" ...
function describeDevice(ua) {
  ua = String(ua || '');
  if (!ua) return '';
  const os = /Windows NT/.test(ua) ? 'Windows' : /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : '';
  let br = '';
  if (/XerpApp|x\.erp/i.test(ua)) br = 'x.erp App';
  else if (/Edg\/(\d+)/.test(ua)) br = 'Edge ' + RegExp.$1;
  else if (/OPR\/(\d+)/.test(ua)) br = 'Opera ' + RegExp.$1;
  else if (/SamsungBrowser\/(\d+)/.test(ua)) br = 'Samsung ' + RegExp.$1;
  else if (/Firefox\/(\d+)/.test(ua)) br = 'Firefox ' + RegExp.$1;
  else if (/Chrome\/(\d+)/.test(ua)) br = 'Chrome ' + RegExp.$1;
  else if (/Version\/(\d+)[\d.]* .*Safari/.test(ua)) br = 'Safari ' + RegExp.$1;
  else if (/^(curl|Wget|node|python|Go-http|okhttp)/i.test(ua)) br = ua.split(/[\s/]/)[0];
  return [br || '其他', os].filter(Boolean).join(' · ');
}

function createLoginGuard({ db, log = () => {} }) {
  db.exec(`CREATE TABLE IF NOT EXISTS login_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, username TEXT NOT NULL, ok INTEGER NOT NULL,
    reason TEXT NOT NULL DEFAULT '', method TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT '', ua TEXT NOT NULL DEFAULT '', device TEXT NOT NULL DEFAULT '',
    device_id TEXT NOT NULL DEFAULT '', fingerprint TEXT NOT NULL DEFAULT '', new_device INTEGER NOT NULL DEFAULT 0, company TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS login_log_user ON login_log(username, at);
    CREATE INDEX IF NOT EXISTS login_log_ip ON login_log(ip, at);
    CREATE TABLE IF NOT EXISTS login_guard_conf (k TEXT PRIMARY KEY, v TEXT NOT NULL);`);
  const S = {
    conf: db.prepare("SELECT v FROM login_guard_conf WHERE k = 'conf'"),
    setConf: db.prepare("INSERT INTO login_guard_conf (k, v) VALUES ('conf', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v"),
    ins: db.prepare('INSERT INTO login_log (at, username, ok, reason, method, ip, ua, device, device_id, fingerprint, new_device, company) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)'),
    failsUser: db.prepare('SELECT COUNT(*) AS n, MAX(at) AS last FROM login_log WHERE username = ? AND ok = 0 AND reason <> ? AND at > ? AND at > COALESCE((SELECT MAX(at) FROM login_log WHERE username = ? AND ok = 1), \'\')'),
    failsUserIp: db.prepare('SELECT COUNT(*) AS n, MAX(at) AS last FROM login_log WHERE username = ? AND ip = ? AND ok = 0 AND reason <> ? AND at > ? AND at > COALESCE((SELECT MAX(at) FROM login_log WHERE username = ? AND ok = 1), \'\')'),
    failsIp: db.prepare('SELECT COUNT(*) AS n, MAX(at) AS last FROM login_log WHERE ip = ? AND ok = 0 AND reason <> ? AND at > ?'),
    seen: db.prepare("SELECT 1 FROM login_log WHERE username = ? AND ok = 1 AND (device_id = ? OR (fingerprint <> '' AND fingerprint = ?)) LIMIT 1"),
    anyOk: db.prepare('SELECT 1 FROM login_log WHERE username = ? AND ok = 1 LIMIT 1'),
    prune: db.prepare('DELETE FROM login_log WHERE at < ?'),
    cap: db.prepare('DELETE FROM login_log WHERE id <= (SELECT id FROM login_log ORDER BY id DESC LIMIT 1 OFFSET 50000)'),
  };
  const LOCKED = 'locked';
  function conf() {
    let c = {}; try { c = JSON.parse(S.conf.get()?.v || '{}'); } catch (e) {}
    const t = c.turnstile || {}, rc = c.recaptcha || {};
    const provider = ['turnstile', 'recaptcha'].includes(c.captchaProvider) ? c.captchaProvider : (t.enabled ? 'turnstile' : 'none');
    return {
      captchaProvider: provider,
      maxPerAccount: int(c.maxPerAccount, DEFAULTS.maxPerAccount, 1, 100), maxPerAccountAll: int(c.maxPerAccountAll, DEFAULTS.maxPerAccountAll, 1, 1000), maxPerIp: int(c.maxPerIp, DEFAULTS.maxPerIp, 1, 1000),
      windowMin: int(c.windowMin, DEFAULTS.windowMin, 1, 1440), lockMin: int(c.lockMin, DEFAULTS.lockMin, 1, 1440), keepDays: int(c.keepDays, DEFAULTS.keepDays, 7, 3650),
      turnstile: { enabled: provider === 'turnstile', siteKey: String(t.siteKey || ''), secretKey: String(t.secretKey || '') },
      recaptcha: { enabled: provider === 'recaptcha', siteKey: String(rc.siteKey || ''), secretKey: String(rc.secretKey || '') },
    };
  }
  const activeCaptcha = c => c.captchaProvider === 'recaptcha' ? c.recaptcha : c.captchaProvider === 'turnstile' ? c.turnstile : null;
  const mask = x => ({ enabled: x.enabled, siteKey: x.siteKey, secretKeySet: !!x.secretKey });
  const publicConf = () => { const c = conf(); return { ...c, turnstile: mask(c.turnstile), recaptcha: mask(c.recaptcha) }; };
  function saveConf(b = {}) {
    const old = conf(), t = b.turnstile || {}, rc = b.recaptcha || {};
    const keep = (nv, ov, limit) => nv === undefined ? ov : String(nv).trim().slice(0, limit);
    const provider = ['turnstile', 'recaptcha', 'none'].includes(b.captchaProvider) ? b.captchaProvider : old.captchaProvider;
    const next = {
      captchaProvider: provider,
      maxPerAccount: int(b.maxPerAccount, old.maxPerAccount, 1, 100), maxPerAccountAll: int(b.maxPerAccountAll, old.maxPerAccountAll, 1, 1000), maxPerIp: int(b.maxPerIp, old.maxPerIp, 1, 1000),
      windowMin: int(b.windowMin, old.windowMin, 1, 1440), lockMin: int(b.lockMin, old.lockMin, 1, 1440), keepDays: int(b.keepDays, old.keepDays, 7, 3650),
      turnstile: { siteKey: keep(t.siteKey, old.turnstile.siteKey, 100), secretKey: t.secretKey ? String(t.secretKey).trim().slice(0, 400) : old.turnstile.secretKey },
      recaptcha: { siteKey: keep(rc.siteKey, old.recaptcha.siteKey, 100), secretKey: rc.secretKey ? String(rc.secretKey).trim().slice(0, 400) : old.recaptcha.secretKey },
    };
    for (const [k, label] of [['turnstile', 'Turnstile'], ['recaptcha', 'reCAPTCHA']]) {
      if (next[k].siteKey && !/^[\w-]{10,100}$/.test(next[k].siteKey)) throw new GuardError(label + ' Site Key 格式不正确');
      if (provider === k && (!next[k].siteKey || !next[k].secretKey)) throw new GuardError('启用 ' + label + ' 需要填写 Site Key 与 Secret Key');
    }
    S.setConf.run(JSON.stringify(next));
    return publicConf();
  }
  // What the login page needs before signing in.
  const loginPage = () => { const c = conf(), a = activeCaptcha(c); return a && a.siteKey ? { captchaProvider: c.captchaProvider, captchaSiteKey: a.siteKey, ...(c.captchaProvider === 'turnstile' ? { turnstileSiteKey: a.siteKey } : {}) } : {}; };

  const since = min => new Date(Date.now() - min * 60e3).toISOString();
  // Throws 429 while the account or the IP address is locked.
  function check(username, ip) {
    const c = conf(), from = since(c.windowMin), u = String(username || '').toLowerCase();
    const hit = (row, max) => row && row.n >= max ? Math.max(1, Math.ceil((Date.parse(row.last) + c.lockMin * 60e3 - Date.now()) / 60e3)) : 0;
    const waitUI = u && ip ? hit(S.failsUserIp.get(u, String(ip), LOCKED, from, u), c.maxPerAccount) : 0;
    const waitU = u ? hit(S.failsUser.get(u, LOCKED, from, u), c.maxPerAccountAll) : 0, waitI = ip ? hit(S.failsIp.get(String(ip), LOCKED, from), c.maxPerIp) : 0;
    const wait = Math.max(waitUI, waitU, waitI);
    if (wait > 0) throw new GuardError(`登录失败次数过多，请 ${wait} 分钟后再试`, 429, { retryAfterMin: wait });
  }
  async function verifyCaptcha(token, ip) {
    const c = conf(), a = activeCaptcha(c);
    if (!a || !a.secretKey) return true;
    if (!token) throw new GuardError('请先完成人机验证', 400, { turnstile: true });
    let j = null;
    try {
      const r = await fetch(CAPTCHA[c.captchaProvider].url(), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(10000),
        body: new URLSearchParams({ secret: a.secretKey, response: String(token).slice(0, 4096), ...(ip ? { remoteip: String(ip) } : {}), ...(c.captchaProvider === 'turnstile' ? { idempotency_key: crypto.randomUUID() } : {}) }) });
      j = await r.json();
    } catch (e) { log('人机验证失败：' + e.message); throw new GuardError('人机验证服务暂时无法连接，请稍后再试', 503, { turnstile: true }); }
    if (!j || !j.success) throw new GuardError('人机验证未通过，请重试', 400, { turnstile: true, codes: (j && j['error-codes']) || [] });
    return true;
  }
  const verifyTurnstile = verifyCaptcha;  // name kept for existing callers
  function record({ username, ok, reason = '', method = 'password', ip = '', ua = '', deviceId = '', fingerprint = '', company = '' }) {
    try {
      const u = String(username || '').toLowerCase().slice(0, 64), did = String(deviceId || '').replace(/[^\w-]/g, '').slice(0, 64), fp = String(fingerprint || '').replace(/[^\w-]/g, '').slice(0, 64);
      const fresh = ok && u ? (S.anyOk.get(u) && !S.seen.get(u, did || '-', fp) ? 1 : 0) : 0;
      S.ins.run(new Date().toISOString(), u, ok ? 1 : 0, String(reason).slice(0, 40), String(method).slice(0, 20), String(ip).slice(0, 64), String(ua).slice(0, 400), describeDevice(ua), did, fp, fresh, String(company).slice(0, 64));
      if (Math.random() < 0.02) { S.prune.run(since(conf().keepDays * 1440)); S.cap.run(); }
      return { newDevice: !!fresh };
    } catch (e) { log('登录记录写入失败：' + e.message); return { newDevice: false }; }
  }
  // Fork (req 1): prune expired login records once a day so retention is enforced even on quiet servers.
  const pruneOld = () => { try { S.prune.run(since(conf().keepDays * 1440)); S.cap.run(); } catch (e) { log('登录记录清理失败：' + e.message); } };
  try { pruneOld(); const t = setInterval(pruneOld, 24 * 3600e3); if (t.unref) t.unref(); } catch {}
  const lockedAttempt = (username, ip, ua, extra = {}) => record({ username, ok: false, reason: LOCKED, ip, ua, ...extra });
  // Has this account signed in successfully from this device (by device id or fingerprint) before? Used to
  // decide whether a second factor is required: a known device is trusted and skips the 2FA prompt.
  function deviceSeen(username, deviceId, fingerprint) {
    const u = String(username || '').toLowerCase().slice(0, 64);
    const did = String(deviceId || '').replace(/[^\w-]/g, '').slice(0, 64), fp = String(fingerprint || '').replace(/[^\w-]/g, '').slice(0, 64);
    if (!u || (!did && !fp)) return false;
    return !!S.seen.get(u, did || '-', fp);
  }
  function list({ username, q = '', ok, from = '', to = '', page = 1, size = 50 } = {}) {
    const where = [], args = [];
    if (username) { where.push('username = ?'); args.push(String(username).toLowerCase()); }
    if (q) { where.push('(username LIKE ? OR ip LIKE ? OR device LIKE ? OR device_id LIKE ? OR fingerprint LIKE ?)'); const l = '%' + String(q).replace(/[%_]/g, '') + '%'; args.push(l, l, l, l, l); }
    if (ok === '1' || ok === '0') { where.push('ok = ?'); args.push(+ok); }
    if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { where.push('at >= ?'); args.push(from); }
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) { where.push('at < ?'); args.push(new Date(Date.parse(to) + 864e5).toISOString().slice(0, 10)); }
    const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
    size = int(size, 50, 1, 500); page = int(page, 1, 1, 100000);
    const total = db.prepare('SELECT COUNT(*) AS n FROM login_log' + w).get(...args).n;
    const rows = db.prepare('SELECT id, at, username, ok, reason, method, ip, device, ua, device_id AS deviceId, fingerprint, new_device AS newDevice, company FROM login_log' + w + ' ORDER BY id DESC LIMIT ? OFFSET ?').all(...args, size, (page - 1) * size);
    return { total, page, size, rows: rows.map(r => ({ ...r, ok: !!r.ok, newDevice: !!r.newDevice })) };
  }
  return { conf, publicConf, saveConf, loginPage, check, verifyTurnstile, verifyCaptcha, record, lockedAttempt, deviceSeen, list, GuardError };
}

// Values the login page sends about the browser (see deviceInfo() in index.html).
const clientDevice = b => ({ deviceId: String(b?.device?.id || ''), fingerprint: String(b?.device?.fp || '') });

module.exports = { createLoginGuard, describeDevice, clientDevice, GuardError, DEFAULTS };
