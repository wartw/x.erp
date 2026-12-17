'use strict';
// Off-site backups (fork addition, see AGENTS.md): copies of the daily database snapshot to an external
// folder (e.g. a Docker volume mounted at /backup), to S3-compatible object storage (AWS S3, MinIO,
// Cloudflare R2, Backblaze B2, ...) and to WebDAV drives (Nextcloud, NAS WebDAV, Jianguoyun, Alist, ...),
// plus listing and fetching them back for restore. S3 and WebDAV copies are always encrypted.
// Only Node.js built-ins are used; S3 requests are signed with AWS Signature V4.
//
// Encrypted file format (.xbk): "XERPBAK1" | salt (16) | iv (12) | AES-256-GCM(gzip(database)) | tag (16)
// The key is scrypt(passphrase, salt). Files sent to S3 are always encrypted; external-folder copies
// are encrypted whenever a passphrase is configured (the database holds the S3 secret).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const http = require('http');
const https = require('https');
const { pipeline } = require('stream/promises');

const MAGIC = Buffer.from('XERPBAK1');
const HEAD = MAGIC.length + 16 + 12, TAG = 16;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 };
// Names this module creates; listing, retention and restore only ever touch these.
const NAME_RE = /^erp-(\d{8})-(\d{6})\.(db|xbk)$/;

const deriveKey = (pass, salt) => new Promise((resolve, reject) => crypto.scrypt(String(pass), salt, 32, SCRYPT, (e, k) => e ? reject(e) : resolve(k)));

async function encryptFile(src, dst, pass) {
  if (!pass) throw new Error('missing passphrase');
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), key = await deriveKey(pass, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  fs.writeFileSync(dst, Buffer.concat([MAGIC, salt, iv]));
  await pipeline(fs.createReadStream(src), zlib.createGzip({ level: 6 }), cipher, fs.createWriteStream(dst, { flags: 'a' }));
  fs.appendFileSync(dst, cipher.getAuthTag());
  return dst;
}
const isEncrypted = file => {
  const fd = fs.openSync(file, 'r');
  try { const b = Buffer.alloc(MAGIC.length); fs.readSync(fd, b, 0, b.length, 0); return b.equals(MAGIC); } finally { fs.closeSync(fd); }
};
async function decryptFile(src, dst, pass) {
  const size = fs.statSync(src).size;
  if (size < HEAD + TAG || !isEncrypted(src)) throw new BackupError('不是 x.erp 加密备份文件');
  if (!pass) throw new BackupError('请输入备份加密密码');
  const fd = fs.openSync(src, 'r'), head = Buffer.alloc(HEAD), tag = Buffer.alloc(TAG);
  try { fs.readSync(fd, head, 0, HEAD, 0); fs.readSync(fd, tag, 0, TAG, size - TAG); } finally { fs.closeSync(fd); }
  const key = await deriveKey(pass, head.subarray(8, 24));
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, head.subarray(24, 36));
  decipher.setAuthTag(tag);
  try {
    await pipeline(fs.createReadStream(src, { start: HEAD, end: size - TAG - 1 }), decipher, zlib.createGunzip(), fs.createWriteStream(dst));
  } catch (e) {
    fs.rmSync(dst, { force: true });
    throw new BackupError('备份密码错误或文件已损坏');
  }
  return dst;
}
class BackupError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

/* ---------- S3 (Signature V4) ---------- */
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const sha256hex = b => crypto.createHash('sha256').update(b).digest('hex');
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
const EMPTY = sha256hex('');

function s3Target(cfg, key, query) {
  const u = new URL(cfg.endpoint);
  if (!/^https?:$/.test(u.protocol)) throw new BackupError('S3 地址必须以 http:// 或 https:// 开头');
  const bucket = cfg.bucket, pathStyle = cfg.pathStyle !== false;
  const host = pathStyle ? u.host : bucket + '.' + u.host;
  const base = (u.pathname || '/').replace(/\/+$/, '');
  const objectPath = (pathStyle ? '/' + bucket : '') + (key ? '/' + key : '/');
  const canonicalUri = (base + objectPath).split('/').map(enc).join('/') || '/';
  const qs = Object.keys(query || {}).sort().map(k => enc(k) + '=' + enc(String(query[k]))).join('&');
  return { protocol: u.protocol, host, hostname: pathStyle ? u.hostname : bucket + '.' + u.hostname, port: u.port, canonicalUri, qs };
}
function s3Sign(cfg, method, t, payloadHash, now = new Date()) {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, ''), day = amzDate.slice(0, 8);
  const region = cfg.region || 'us-east-1', scope = `${day}/${region}/s3/aws4_request`;
  const headers = { host: t.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const names = Object.keys(headers).sort();
  const canonical = [method, t.canonicalUri, t.qs, names.map(n => n + ':' + headers[n] + '\n').join(''), names.join(';'), payloadHash].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonical)].join('\n');
  const kSign = hmac(hmac(hmac(hmac('AWS4' + cfg.secretKey, day), region), 's3'), 'aws4_request');
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${crypto.createHmac('sha256', kSign).update(toSign).digest('hex')}`;
  return headers;
}
// One S3 request. `file` streams a request body from disk; `out` streams a 2xx response body to disk.
function s3Request(cfg, method, key, { query, file, out, timeout = 10 * 60e3 } = {}) {
  const t = s3Target(cfg, key, query);
  const headers = s3Sign(cfg, method, t, file ? 'UNSIGNED-PAYLOAD' : EMPTY);
  if (file) headers['content-length'] = fs.statSync(file).size;
  const lib = t.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request({ method, hostname: t.hostname, port: t.port || undefined, path: t.canonicalUri + (t.qs ? '?' + t.qs : ''), headers, timeout }, res => {
      if (out && res.statusCode >= 200 && res.statusCode < 300) {
        pipeline(res, fs.createWriteStream(out)).then(() => resolve({ status: res.statusCode, body: Buffer.alloc(0) }), reject);
        return;
      }
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        if (res.statusCode >= 300) {
          const code = /<Code>([^<]*)<\/Code>/.exec(body)?.[1] || '', msg = /<Message>([^<]*)<\/Message>/.exec(body)?.[1] || '';
          return reject(new BackupError(`S3 返回 ${res.statusCode}${code ? ' ' + code : ''}${msg ? '：' + msg : ''}`, 502));
        }
        resolve({ status: res.statusCode, body });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new BackupError('连接 S3 超时', 504)));
    req.on('error', e => reject(e instanceof BackupError ? e : new BackupError('无法连接 S3：' + e.message, 502)));
    if (file) fs.createReadStream(file).on('error', e => req.destroy(e)).pipe(req); else req.end();
  });
}
const xmlText = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
async function s3List(cfg, prefix) {
  const items = []; let token = '';
  for (let page = 0; page < 100; page++) {
    const query = { 'list-type': 2, prefix, ...(token ? { 'continuation-token': token } : {}) };
    const xml = (await s3Request(cfg, 'GET', '', { query, timeout: 60e3 })).body.toString('utf8');
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const key = xmlText(/<Key>([\s\S]*?)<\/Key>/.exec(m[1])?.[1] || '');
      items.push({ key, size: +(/<Size>(\d+)<\/Size>/.exec(m[1])?.[1] || 0), modifiedAt: /<LastModified>([^<]*)<\/LastModified>/.exec(m[1])?.[1] || '' });
    }
    if (!/<IsTruncated>true<\/IsTruncated>/.test(xml)) break;
    token = xmlText(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1] || '');
    if (!token) break;
  }
  return items;
}

/* ---------- WebDAV ---------- */
// Plain http is accepted only for this machine or a private LAN address (a NAS at home): the backup and the
// password travel in the request. Internet drives must use https.
function lanHost(host) {
  host = String(host || '').replace(/^\[|\]$/g, '');
  return host === 'localhost' || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(host) || /^(::1|f[cd][0-9a-f]{2}:|fe80:)/i.test(host) || /\.(local|lan|home\.arpa)$/i.test(host);
}
function davCheckUrl(url) {
  let u; try { u = new URL(url); } catch { throw new BackupError('WebDAV 地址格式不正确'); }
  if (!/^https?:$/.test(u.protocol)) throw new BackupError('WebDAV 地址须以 http:// 或 https:// 开头');
  if (u.protocol === 'http:' && !lanHost(u.hostname)) throw new BackupError('WebDAV 地址要用 https://（明文 http 只允许本机或内网位址）');
  return u;
}
function davTarget(cfg, name) {
  const u = davCheckUrl(cfg.url), base = u.pathname.replace(/\/+$/, '');
  const folder = String(cfg.folder || '').split('/').filter(Boolean).map(enc).join('/');
  const p = base + (folder ? '/' + folder : '') + '/' + (name ? enc(name) : '');
  return { lib: u.protocol === 'https:' ? https : http, hostname: u.hostname, port: u.port || undefined, path: p, folderPath: base + (folder ? '/' + folder + '/' : '/') };
}
// One WebDAV request. `file` streams the body from disk; `out` streams a 2xx response to disk. `ok` lists
// extra statuses that count as success (e.g. 405 for MKCOL on an existing folder, 404 for DELETE).
function davRequest(cfg, method, name, { file, out, body, headers = {}, ok = [], timeout = 10 * 60e3, folder = false } = {}) {
  const t = davTarget(cfg, name), h = { 'User-Agent': 'x.erp', ...headers };
  if (cfg.username || cfg.password) h.Authorization = 'Basic ' + Buffer.from(`${cfg.username}:${cfg.password}`, 'utf8').toString('base64');
  if (file) h['Content-Length'] = fs.statSync(file).size;
  else if (body != null) { body = Buffer.from(body); h['Content-Length'] = body.length; }
  return new Promise((resolve, reject) => {
    const req = t.lib.request({ method, hostname: t.hostname, port: t.port, path: folder ? t.folderPath : t.path, headers: h, timeout }, res => {
      const good = (res.statusCode >= 200 && res.statusCode < 300) || ok.includes(res.statusCode);
      if (out && res.statusCode >= 200 && res.statusCode < 300) { pipeline(res, fs.createWriteStream(out)).then(() => resolve({ status: res.statusCode }), reject); return; }
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (!good) return reject(new BackupError(res.statusCode === 401 || res.statusCode === 403 ? `WebDAV 账号或密码不正确（${res.statusCode}）` : `WebDAV 返回 ${res.statusCode}`, 502));
        resolve({ status: res.statusCode, text });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new BackupError('连接 WebDAV 超时', 504)));
    req.on('error', e => reject(e instanceof BackupError ? e : new BackupError('无法连接 WebDAV：' + e.message, 502)));
    if (file) fs.createReadStream(file).on('error', e => req.destroy(e)).pipe(req); else req.end(body ?? undefined);
  });
}
const davMkcol = cfg => davRequest(cfg, 'MKCOL', '', { folder: true, ok: [405, 301, 302], timeout: 60e3 });
async function davList(cfg) {
  const xml = (await davRequest(cfg, 'PROPFIND', '', { folder: true, headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' }, ok: [404],
    body: '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:getcontentlength/><d:getlastmodified/><d:resourcetype/></d:prop></d:propfind>', timeout: 60e3 })).text || '';
  const items = [];
  for (const m of xml.matchAll(/<(?:[\w-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi)) {
    const href = xmlText(/<(?:[\w-]+:)?href[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?href>/i.exec(m[1])?.[1] || '').trim();
    if (!href || /<(?:[\w-]+:)?collection\b/i.test(m[1])) continue;
    let name = href.replace(/\/+$/, '').split('/').pop(); try { name = decodeURIComponent(name); } catch {}
    const lm = /<(?:[\w-]+:)?getlastmodified[^>]*>([^<]*)</i.exec(m[1])?.[1];
    items.push({ name, size: +(/<(?:[\w-]+:)?getcontentlength[^>]*>(\d+)</i.exec(m[1])?.[1] || 0), modifiedAt: lm ? new Date(lm).toISOString() : '' });
  }
  return items;
}

/* ---------- S3 providers ----------
   Presets fill endpoint, region and addressing style: AWS S3 (regional endpoint, virtual-hosted), Cloudflare R2
   (account endpoint, region "auto"), Vultr Object Storage (location hostname). "custom" keeps what was typed. */
const S3_PROVIDERS = {
  aws: { label: 'AWS S3', regions: ['ap-east-1', 'ap-northeast-1', 'ap-northeast-2', 'ap-northeast-3', 'ap-southeast-1', 'ap-southeast-2', 'ap-south-1', 'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2', 'ca-central-1', 'eu-west-1', 'eu-west-2', 'eu-central-1', 'eu-north-1', 'sa-east-1'] },
  r2: { label: 'Cloudflare R2', jurisdictions: ['', 'eu', 'fedramp'] },
  vultr: { label: 'Vultr Object Storage', hosts: ['sgp1', 'sgp2', 'blr1', 'blr2', 'del1', 'ams1', 'ams2', 'lhr1', 'ewr1', 'ewr2', 'atl1', 'atl2', 'chi3', 'lax1', 'sea1', 'sjc1'] },
  custom: { label: '其他 S3 兼容' }
};
function s3Preset(x) {
  const provider = S3_PROVIDERS[x.provider] ? x.provider : 'custom';
  if (provider === 'aws') {
    const region = S3_PROVIDERS.aws.regions.includes(x.region) ? x.region : 'ap-northeast-1';
    return { provider, region, endpoint: `https://s3.${region}.amazonaws.com`, pathStyle: false };
  }
  if (provider === 'r2') {
    const accountId = String(x.accountId || '').trim().toLowerCase(), j = S3_PROVIDERS.r2.jurisdictions.includes(x.jurisdiction) ? x.jurisdiction : '';
    if (accountId && !/^[0-9a-f]{32}$/.test(accountId)) throw new BackupError('Cloudflare 账户 ID 应为 32 位十六进制');
    return { provider, accountId, jurisdiction: j, region: 'auto', endpoint: accountId ? `https://${accountId}${j ? '.' + j : ''}.r2.cloudflarestorage.com` : '', pathStyle: true };
  }
  if (provider === 'vultr') {
    const host = String(x.vultrHost || '').trim().toLowerCase();
    if (host && !/^[a-z]{3}\d$/.test(host)) throw new BackupError('Vultr 地区不正确');
    return { provider, vultrHost: host, region: 'us-east-1', endpoint: host ? `https://${host}.vultrobjects.com` : '', pathStyle: true };
  }
  return { provider };
}

/* ---------- settings ---------- */
const clean = (v, n = 300) => String(v ?? '').trim().slice(0, n);
const days = (v, d) => { const n = Math.round(Number(v)); return n >= 1 && n <= 3650 ? n : d; };
function normalize(input, old = {}, defaults = {}) {
  const i = input || {}, oe = old.ext || {}, os = old.s3 || {}, ie = i.ext || {}, is = i.s3 || {}, ow = old.webdav || {}, iw = i.webdav || {};
  const out = {
    hour: Number.isInteger(+i.hour) && +i.hour >= 0 && +i.hour <= 23 ? +i.hour : (old.hour ?? 2),
    passphrase: i.passphrase ? String(i.passphrase) : (i.clearPassphrase ? '' : old.passphrase || ''),
    ext: { enabled: !!(ie.enabled ?? oe.enabled), dir: clean(ie.dir ?? oe.dir ?? defaults.extDir ?? '', 500), keepDays: days(ie.keepDays ?? oe.keepDays, 30) },
    s3: {
      enabled: !!(is.enabled ?? os.enabled), endpoint: clean(is.endpoint ?? os.endpoint), region: clean(is.region ?? os.region ?? 'us-east-1', 64) || 'us-east-1',
      bucket: clean(is.bucket ?? os.bucket, 128), prefix: clean(is.prefix ?? os.prefix ?? 'x-erp/', 200).replace(/^\/+/, ''),
      accessKey: clean(is.accessKey ?? os.accessKey, 256), secretKey: is.secretKey ? String(is.secretKey) : os.secretKey || '',
      pathStyle: (is.pathStyle ?? os.pathStyle) !== false, keepDays: days(is.keepDays ?? os.keepDays, 90),
      provider: clean(is.provider ?? os.provider ?? 'custom', 20), accountId: clean(is.accountId ?? os.accountId, 64), jurisdiction: clean(is.jurisdiction ?? os.jurisdiction, 16), vultrHost: clean(is.vultrHost ?? os.vultrHost, 16)
    },
    webdav: {
      enabled: !!(iw.enabled ?? ow.enabled), url: clean(iw.url ?? ow.url, 500).replace(/\/+$/, ''), username: clean(iw.username ?? ow.username, 200),
      password: iw.password ? String(iw.password) : ow.password || '', folder: clean(iw.folder ?? ow.folder ?? 'x-erp', 200).replace(/^\/+|\/+$/g, ''),
      keepDays: days(iw.keepDays ?? ow.keepDays, 90)
    }
  };
  Object.assign(out.s3, s3Preset(out.s3));
  if (out.passphrase && out.passphrase.length < 8) throw new BackupError('加密密码至少 8 个字符');
  if (out.ext.enabled) {
    if (!out.ext.dir || !path.isAbsolute(out.ext.dir)) throw new BackupError('外部备份文件夹必须是绝对路径');
  }
  if (out.s3.enabled) {
    if (!out.s3.endpoint || !out.s3.bucket || !out.s3.accessKey || !out.s3.secretKey) throw new BackupError('请填写 S3 地址、存储桶、Access Key 与 Secret Key');
    s3Target(out.s3, '', {});
    if (!out.passphrase) throw new BackupError('上传到 S3 的备份必须加密，请先设置加密密码');
  }
  if (out.webdav.url) davCheckUrl(out.webdav.url);
  if (out.webdav.enabled) {
    if (!out.webdav.url) throw new BackupError('请填写 WebDAV 地址');
    if (!out.passphrase) throw new BackupError('上传到 WebDAV 网盘的备份必须加密，请先设置加密密码');
  }
  if (out.s3.prefix && !out.s3.prefix.endsWith('/')) out.s3.prefix += '/';
  return out;
}
// What the browser may see: no secret key, no passphrase.
const publicView = c => ({ hour: c.hour, passphraseSet: !!c.passphrase, ext: { ...c.ext }, s3: { ...c.s3, secretKey: '', secretKeySet: !!c.s3.secretKey }, webdav: { ...c.webdav, password: '', passwordSet: !!c.webdav.password } });
const TARGETS = ['ext', 's3', 'webdav'];

// Linux: is `dir` (or a parent) a mount point other than the container root? Used in Docker, where a
// folder that is not mounted from the host lives inside the container and is lost when it is recreated.
function mountedFromHost(dir) {
  try {
    const mounts = fs.readFileSync('/proc/self/mountinfo', 'utf8').split('\n').map(l => l.split(' ')[4]).filter(m => m && m !== '/');
    const d = path.resolve(dir);
    return mounts.some(m => d === m || d.startsWith(m.endsWith('/') ? m : m + '/'));
  } catch { return true; }
}
/* ---------- the service ---------- */
function createOffsite({ dataDir, getMeta, setMeta, log, snapshot, defaultExtDir = '', docker = false, extraFiles = () => [] }) {
  const config = () => normalize(getMeta('offsiteBackup', {}), {}, { extDir: defaultExtDir });
  const status = () => getMeta('offsiteBackupStatus', {});
  const setStatus = (target, s) => setMeta('offsiteBackupStatus', { ...status(), [target]: { ...s, at: new Date().toISOString() } });
  const stamp = d => d.toISOString().replace(/\D/g, '').slice(0, 14).replace(/^(\d{8})(\d{6})$/, '$1-$2');
  const tmpFile = tag => path.join(dataDir, 'offsite-' + tag + '-' + crypto.randomBytes(6).toString('hex'));
  const expired = (name, keepDays, now) => {
    const m = NAME_RE.exec(name); if (!m) return false;
    const t = Date.UTC(+m[1].slice(0, 4), +m[1].slice(4, 6) - 1, +m[1].slice(6, 8));
    return now - t > keepDays * 86400e3;
  };
  let running = null;

  async function shipTo(target, c, plainDb, encFile, name, now) {
    if (target === 'ext') {
      fs.mkdirSync(c.ext.dir, { recursive: true });
      const final = path.join(c.ext.dir, name), part = final + '.part';
      fs.copyFileSync(encFile || plainDb, part); fs.renameSync(part, final);
      for (const n of fs.readdirSync(c.ext.dir)) if (expired(n, c.ext.keepDays, now)) fs.rmSync(path.join(c.ext.dir, n), { force: true });
    } else if (target === 'webdav') {
      await davMkcol(c.webdav);
      await davRequest(c.webdav, 'PUT', name, { file: encFile });
      for (const o of await davList(c.webdav)) if (expired(o.name, c.webdav.keepDays, now)) await davRequest(c.webdav, 'DELETE', o.name, { ok: [404], timeout: 60e3 });
    } else {
      await s3Request(c.s3, 'PUT', c.s3.prefix + name, { file: encFile });
      for (const o of await s3List(c.s3, c.s3.prefix)) {
        const n = o.key.slice(c.s3.prefix.length);
        if (!n.includes('/') && expired(n, c.s3.keepDays, now)) await s3Request(c.s3, 'DELETE', o.key, { timeout: 60e3 });
      }
    }
  }
  // Extra files that change rarely (the yearly archive files): sent again only when their token (or
  // the encryption setting) changed since the last successful send to that target.
  const EXTRA_RE = /^archive-\d{4}$/;
  async function shipExtras(target, c, prev) {
    const out = { ...(prev || {}) }, encrypt = !!c.passphrase;
    for (const f of extraFiles()) {
      if (!EXTRA_RE.test(f.name)) continue;
      const token = f.token + (encrypt ? ':e' : '');
      if (out[f.name] === token) continue;
      const plain = tmpFile('extra') + '.db', enc = encrypt ? tmpFile('extra-enc') : null;
      try {
        f.make(plain);
        if (enc) await encryptFile(plain, enc, c.passphrase);
        const name = f.name + (encrypt ? '.xbk' : '.db'), other = f.name + (encrypt ? '.db' : '.xbk');
        if (target === 'ext') {
          fs.mkdirSync(c.ext.dir, { recursive: true });
          const final = path.join(c.ext.dir, name);
          fs.copyFileSync(enc || plain, final + '.part'); fs.renameSync(final + '.part', final);
          fs.rmSync(path.join(c.ext.dir, other), { force: true });
        } else if (target === 'webdav') {
          await davMkcol(c.webdav);
          await davRequest(c.webdav, 'PUT', name, { file: enc || plain });
          await davRequest(c.webdav, 'DELETE', other, { ok: [404], timeout: 60e3 }).catch(() => {});
        } else {
          await s3Request(c.s3, 'PUT', c.s3.prefix + name, { file: enc || plain });
          await s3Request(c.s3, 'DELETE', c.s3.prefix + other, { timeout: 60e3 }).catch(() => {});
        }
        out[f.name] = token;
      } finally { for (const x of [plain, enc]) if (x) fs.rmSync(x, { force: true }); }
    }
    return out;
  }
  // Fetch an extra file (e.g. archive-2023) back as a plain database, or null when the source has none.
  async function fetchExtra(source, name, passphrase) {
    if (!EXTRA_RE.test(String(name))) throw new BackupError('备份不存在', 404);
    const c = config(), raw = tmpFile('xget'), plain = tmpFile('xplain') + '.db';
    try {
      for (const n of [name + '.xbk', name + '.db']) {
        if (source === 'ext') { const f = path.join(c.ext.dir || '', n); if (!c.ext.dir || !fs.existsSync(f) || !fs.lstatSync(f).isFile()) continue; fs.copyFileSync(f, raw); }
        else if (source === 's3') { try { await s3Request(c.s3, 'GET', c.s3.prefix + n, { out: raw }); } catch (e) { if (/ 404/.test(e.message)) continue; throw e; } }
        else if (source === 'webdav') { try { await davRequest(c.webdav, 'GET', n, { out: raw }); } catch (e) { if (/ 404/.test(e.message)) continue; throw e; } }
        else return null;
        if (isEncrypted(raw)) await decryptFile(raw, plain, passphrase || c.passphrase); else fs.renameSync(raw, plain);
        return plain;
      }
      return null;
    } catch (e) { fs.rmSync(plain, { force: true }); throw e; }
    finally { fs.rmSync(raw, { force: true }); }
  }
  // Ship one snapshot file to every enabled target. Each target records its own result.
  async function ship(snapshotFile, { only } = {}) {
    const c = config(), now = new Date(), targets = TARGETS.filter(t => c[t].enabled && (!only || only === t));
    if (!targets.length) return {};
    const encrypt = !!c.passphrase, name = 'erp-' + stamp(now) + (encrypt ? '.xbk' : '.db');
    const encFile = encrypt ? await encryptFile(snapshotFile, tmpFile('enc'), c.passphrase) : null;
    const result = {};
    try {
      for (const t of targets) {
        try { await shipTo(t, c, snapshotFile, encFile, name, now.getTime()); const archives = await shipExtras(t, c, status()[t]?.archives); setStatus(t, { ok: true, name, date: localDay(now), archives }); result[t] = { ok: true, name }; log(`异地备份完成（${t}）：${name}`); }
        catch (e) { setStatus(t, { ok: false, error: e.message, date: localDay(now), archives: status()[t]?.archives }); result[t] = { ok: false, error: e.message }; log(`异地备份失败（${t}）：${e.message}`); }
      }
    } finally { if (encFile) fs.rmSync(encFile, { force: true }); }
    return result;
  }
  const localDay = d => new Date(d.getTime() - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 10);
  // Hourly tick after the daily local snapshot: ship it once per day, after the configured hour.
  async function tick(dailyFile, now = new Date()) {
    const c = config(), st = status(), day = localDay(now);
    if (now.getHours() < c.hour || !fs.existsSync(dailyFile)) return;
    const due = TARGETS.filter(t => c[t].enabled && st[t]?.date !== day);
    if (!due.length || running) return;
    running = (async () => { for (const t of due) await ship(dailyFile, { only: t }); })().finally(() => { running = null; });
    await running;
  }
  // Manual "back up now": a fresh snapshot of this moment.
  async function runNow() {
    if (running) throw new BackupError('已有备份正在进行，请稍后再试', 409);
    const c = config();
    if (!c.ext.enabled && !c.s3.enabled && !c.webdav.enabled) throw new BackupError('请先启用外部文件夹、S3 或 WebDAV 备份');
    const file = tmpFile('snap') + '.db';
    running = (async () => { try { await snapshot(file); return await ship(file); } finally { for (const x of ['', '-wal', '-shm']) fs.rmSync(file + x, { force: true }); } })().finally(() => { running = null; });
    return running;
  }
  async function list() {
    const c = config(), out = { ext: [], s3: [], webdav: [], errors: {} };
    if (c.ext.enabled || c.ext.dir) {
      try {
        if (c.ext.dir && fs.existsSync(c.ext.dir)) for (const name of fs.readdirSync(c.ext.dir)) {
          if (!NAME_RE.test(name)) continue;
          const s = fs.lstatSync(path.join(c.ext.dir, name));
          if (s.isFile() && !s.isSymbolicLink()) out.ext.push({ name, size: s.size, modifiedAt: s.mtime.toISOString(), encrypted: name.endsWith('.xbk') });
        }
      } catch (e) { out.errors.ext = e.message; }
    }
    if (c.s3.enabled) {
      try {
        for (const o of await s3List(c.s3, c.s3.prefix)) {
          const name = o.key.slice(c.s3.prefix.length);
          if (NAME_RE.test(name)) out.s3.push({ name, size: o.size, modifiedAt: o.modifiedAt, encrypted: name.endsWith('.xbk') });
        }
      } catch (e) { out.errors.s3 = e.message; }
    }
    if (c.webdav.enabled) {
      try { for (const o of await davList(c.webdav)) if (NAME_RE.test(o.name)) out.webdav.push({ ...o, encrypted: o.name.endsWith('.xbk') }); }
      catch (e) { out.errors.webdav = e.message; }
    }
    for (const k of TARGETS) out[k].sort((a, b) => b.name.localeCompare(a.name));
    return out;
  }
  // Fetch a backup into a new plain database file under dataDir and return its path (caller restores and deletes it).
  async function fetchForRestore(source, name, passphrase) {
    if (!NAME_RE.test(String(name || ''))) throw new BackupError('备份不存在', 404);
    const c = config(), raw = tmpFile('get'), plain = tmpFile('restore') + '.db';
    try {
      if (source === 'ext') {
        const f = path.join(c.ext.dir || '', name), s = c.ext.dir && fs.existsSync(f) ? fs.lstatSync(f) : null;
        if (!s || !s.isFile() || s.isSymbolicLink()) throw new BackupError('备份不存在', 404);
        fs.copyFileSync(f, raw);
      } else if (source === 's3') {
        if (!c.s3.enabled) throw new BackupError('未启用 S3 备份');
        await s3Request(c.s3, 'GET', c.s3.prefix + name, { out: raw });
      } else if (source === 'webdav') {
        if (!c.webdav.enabled) throw new BackupError('未启用 WebDAV 备份');
        await davRequest(c.webdav, 'GET', name, { out: raw });
      } else throw new BackupError('备份来源不正确');
      if (isEncrypted(raw)) await decryptFile(raw, plain, passphrase || c.passphrase);
      else fs.renameSync(raw, plain);
      return plain;
    } catch (e) { fs.rmSync(plain, { force: true }); throw e; }
    finally { fs.rmSync(raw, { force: true }); }
  }
  async function testS3(input) {
    const c = normalize(input, getMeta('offsiteBackup', {}), { extDir: defaultExtDir });
    if (!c.s3.endpoint || !c.s3.bucket || !c.s3.accessKey || !c.s3.secretKey) throw new BackupError('请填写 S3 地址、存储桶、Access Key 与 Secret Key');
    const probe = tmpFile('probe'); fs.writeFileSync(probe, 'x.erp ' + new Date().toISOString());
    const key = c.s3.prefix + '.xerp-write-test';
    try { await s3Request(c.s3, 'PUT', key, { file: probe, timeout: 30e3 }); await s3Request(c.s3, 'DELETE', key, { timeout: 30e3 }); await s3List(c.s3, c.s3.prefix); }
    finally { fs.rmSync(probe, { force: true }); }
    return { ok: true };
  }
  async function testWebdav(input) {
    const c = normalize(input, getMeta('offsiteBackup', {}), { extDir: defaultExtDir });
    if (!c.webdav.url) throw new BackupError('请填写 WebDAV 地址');
    const probe = tmpFile('probe'); fs.writeFileSync(probe, 'x.erp ' + new Date().toISOString());
    const name = '.xerp-write-test';
    try { await davMkcol(c.webdav); await davRequest(c.webdav, 'PUT', name, { file: probe, timeout: 30e3 }); await davRequest(c.webdav, 'DELETE', name, { ok: [404], timeout: 30e3 }); await davList(c.webdav); }
    finally { fs.rmSync(probe, { force: true }); }
    return { ok: true };
  }
  function save(input) {
    const c = normalize(input, getMeta('offsiteBackup', {}), { extDir: defaultExtDir });
    if (c.ext.enabled) {
      if (docker && !mountedFromHost(c.ext.dir)) throw new BackupError('Docker 中外部备份文件夹必须挂载到主机（例如 -v ./xerp-backup:/backup），否则重建容器后备份会丢失');
      fs.mkdirSync(c.ext.dir, { recursive: true });
      const probe = path.join(c.ext.dir, '.xerp-write-test');
      try { fs.writeFileSync(probe, 'ok'); fs.rmSync(probe, { force: true }); } catch (e) { throw new BackupError('外部备份文件夹无法写入：' + e.message); }
    }
    setMeta('offsiteBackup', c);
    return view();
  }
  const view = () => { const c = config(); return { ...publicView(c), status: status(), defaultExtDir, docker, extMounted: !docker || !c.ext.dir || mountedFromHost(c.ext.dir), running: !!running }; };
  return { view, save, tick, runNow, list, fetchForRestore, fetchExtra, testS3, testWebdav, BackupError };
}

module.exports = { S3_PROVIDERS, s3Preset, davRequest, davList, davCheckUrl, lanHost, TARGETS, createOffsite, mountedFromHost, encryptFile, decryptFile, isEncrypted, s3Request, s3List, s3Sign, s3Target, normalize, publicView, NAME_RE, BackupError };
