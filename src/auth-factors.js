'use strict';
// Sign-in factors (fork addition, see AGENTS.md): authenticator-app codes (TOTP, RFC 6238) with
// one-time recovery codes, and passkeys (WebAuthn, passwordless). Built-ins only.
// The company server and the portal each keep factors for their own users in their own database.
//
// Passkeys: the relying party id is the host name the browser used. Browsers allow passkeys only in a
// secure context with a domain name (HTTPS, or http://localhost), never on a bare IP address.
// Attestation is not checked ("none"); registration and sign-in require user verification.
const crypto = require('crypto');

class FactorError extends Error { constructor(message, status = 400, extra = null) { super(message); this.status = status; if (extra) this.extra = extra; } }

/* ---------- encoding ---------- */
const b64u = b => Buffer.from(b).toString('base64url');
const fromB64u = s => Buffer.from(String(s || ''), 'base64url');
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf) { let bits = 0, v = 0, out = ''; for (const x of buf) { v = (v << 8) | x; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } } if (bits) out += B32[(v << (5 - bits)) & 31]; return out; }
function fromBase32(s) { let bits = 0, v = 0; const out = []; for (const c of String(s).toUpperCase().replace(/[^A-Z2-7]/g, '')) { v = (v << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); }

/* ---------- TOTP ---------- */
function hotp(secret, counter) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', secret).update(msg).digest(), o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, '0');
}
// Returns the matching time step (±1 step of 30 s), or -1.
function totpStep(secret, code, now = Date.now()) {
  const c = String(code || '').replace(/\s/g, ''); if (!/^\d{6}$/.test(c)) return -1;
  const t = Math.floor(now / 30000);
  for (const d of [0, -1, 1]) { const a = Buffer.from(hotp(secret, t + d)), b = Buffer.from(c); if (crypto.timingSafeEqual(a, b)) return t + d; }
  return -1;
}

/* ---------- CBOR (the subset WebAuthn uses) ---------- */
function cbor(buf, pos = 0) {
  const ib = buf[pos++], major = ib >> 5, info = ib & 31;
  let len = info;
  if (info === 24) len = buf[pos++];
  else if (info === 25) { len = buf.readUInt16BE(pos); pos += 2; }
  else if (info === 26) { len = buf.readUInt32BE(pos); pos += 4; }
  else if (info === 27) { len = Number(buf.readBigUInt64BE(pos)); pos += 8; }
  else if (info > 27) throw new FactorError('通行金钥数据格式不正确');
  switch (major) {
    case 0: return [len, pos];
    case 1: return [-1 - len, pos];
    case 2: return [buf.subarray(pos, pos + len), pos + len];
    case 3: return [buf.subarray(pos, pos + len).toString('utf8'), pos + len];
    case 4: { const a = []; for (let i = 0; i < len; i++) { let v; [v, pos] = cbor(buf, pos); a.push(v); } return [a, pos]; }
    case 5: { const m = new Map(); for (let i = 0; i < len; i++) { let k, v; [k, pos] = cbor(buf, pos); [v, pos] = cbor(buf, pos); m.set(k, v); } return [m, pos]; }
    case 7: return [info === 20 ? false : info === 21 ? true : null, pos];
    default: throw new FactorError('通行金钥数据格式不正确');
  }
}
// COSE public key -> { jwk, alg } for crypto.verify.
function coseKey(m) {
  const kty = m.get(1), alg = m.get(3);
  if (kty === 2 && m.get(-1) === 1) return { alg: alg || -7, jwk: { kty: 'EC', crv: 'P-256', x: b64u(m.get(-2)), y: b64u(m.get(-3)) } };
  if (kty === 3) return { alg: alg || -257, jwk: { kty: 'RSA', n: b64u(m.get(-1)), e: b64u(m.get(-2)) } };
  if (kty === 1 && m.get(-1) === 6) return { alg: -8, jwk: { kty: 'OKP', crv: 'Ed25519', x: b64u(m.get(-2)) } };
  throw new FactorError('不支持这种通行金钥（仅支持 ES256、RS256、Ed25519）');
}
function parseAuthData(a) {
  if (a.length < 37) throw new FactorError('通行金钥数据格式不正确');
  const out = { rpIdHash: a.subarray(0, 32), flags: a[32], signCount: a.readUInt32BE(33) };
  if (out.flags & 0x40) {
    const idLen = a.readUInt16BE(53);
    out.credId = a.subarray(55, 55 + idLen);
    out.cose = cbor(a, 55 + idLen)[0];
  }
  return out;
}

function createAuthFactors({ db, issuer = 'x.erp', verifyPassword }) {
  db.exec(`CREATE TABLE IF NOT EXISTS auth_factors (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, cred_id TEXT, data TEXT NOT NULL, created TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS auth_factors_user ON auth_factors (user_id, kind);
    CREATE UNIQUE INDEX IF NOT EXISTS auth_factors_cred ON auth_factors (cred_id) WHERE cred_id IS NOT NULL;`);
  const Q = {
    of: db.prepare('SELECT * FROM auth_factors WHERE user_id = ? AND kind = ?'),
    byCred: db.prepare("SELECT * FROM auth_factors WHERE kind = 'passkey' AND cred_id = ?"),
    ins: db.prepare('INSERT INTO auth_factors (id, user_id, kind, cred_id, data, created) VALUES (?, ?, ?, ?, ?, ?)'),
    upd: db.prepare('UPDATE auth_factors SET data = ? WHERE id = ?'),
    delKind: db.prepare('DELETE FROM auth_factors WHERE user_id = ? AND kind = ?'),
    delId: db.prepare('DELETE FROM auth_factors WHERE id = ? AND user_id = ?'),
    delUser: db.prepare('DELETE FROM auth_factors WHERE user_id = ?')
  };
  const id = () => crypto.randomBytes(12).toString('hex'), now = () => new Date().toISOString();
  const one = (u, k) => { const r = Q.of.get(u, k); return r ? { ...r, data: JSON.parse(r.data) } : null; };
  const all = (u, k) => Q.of.all(u, k).map(r => ({ ...r, data: JSON.parse(r.data) }));
  const sha = s => crypto.createHash('sha256').update(s).digest('hex');
  const needPassword = (userId, pw) => { if (!verifyPassword(userId, pw)) throw new FactorError('当前密码不正确', 403); };

  function status(userId) {
    return { totp: !!one(userId, 'totp'), recoveryLeft: (one(userId, 'recovery')?.data.codes || []).length,
      passkeys: all(userId, 'passkey').map(p => ({ id: p.id, name: p.data.name, created: p.created, lastUsed: p.data.lastUsed || '' })) };
  }

  /* TOTP */
  function totpSetup(userId, username) {
    if (one(userId, 'totp')) throw new FactorError('已启用两步验证，请先停用再重新设置');
    const secret = base32(crypto.randomBytes(20));
    Q.delKind.run(userId, 'totp-pending');
    Q.ins.run(id(), userId, 'totp-pending', null, JSON.stringify({ secret, exp: Date.now() + 15 * 60e3 }), now());
    const label = encodeURIComponent(issuer + ':' + username);
    return { secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30` };
  }
  function recoveryCodes(userId) {
    const codes = Array.from({ length: 10 }, () => crypto.randomBytes(5).toString('hex').toUpperCase().replace(/(.{5})/, '$1-'));
    Q.delKind.run(userId, 'recovery');
    Q.ins.run(id(), userId, 'recovery', null, JSON.stringify({ codes: codes.map(c => sha(c)) }), now());
    return codes;
  }
  function totpEnable(userId, code) {
    const p = one(userId, 'totp-pending');
    if (!p || p.data.exp < Date.now()) throw new FactorError('设置已过期，请重新开始');
    const step = totpStep(fromBase32(p.data.secret), code);
    if (step < 0) throw new FactorError('验证码不正确，请确认手机时间正确');
    db.exec('BEGIN');
    try {
      Q.delKind.run(userId, 'totp-pending');
      Q.ins.run(id(), userId, 'totp', null, JSON.stringify({ secret: p.data.secret, lastStep: step }), now());
      const codes = recoveryCodes(userId);
      db.exec('COMMIT');
      return { recoveryCodes: codes };
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  function totpDisable(userId, password) {
    needPassword(userId, password);
    Q.delKind.run(userId, 'totp'); Q.delKind.run(userId, 'recovery'); Q.delKind.run(userId, 'totp-pending');
    return status(userId);
  }
  function regenerateRecovery(userId, password) {
    needPassword(userId, password);
    if (!one(userId, 'totp')) throw new FactorError('请先启用两步验证');
    return { recoveryCodes: recoveryCodes(userId) };
  }
  // After a correct password: 'none' (no second factor), 'ok', 'needed' or 'bad'.
  function secondFactor(userId, otp) {
    const t = one(userId, 'totp');
    if (!t) return 'none';
    const c = String(otp || '').trim();
    if (!c) return 'needed';
    if (/^\d{6}$/.test(c.replace(/\s/g, ''))) {
      const step = totpStep(fromBase32(t.data.secret), c);
      if (step < 0 || step <= (t.data.lastStep || 0)) return 'bad';  // a used code cannot be replayed
      Q.upd.run(JSON.stringify({ ...t.data, lastStep: step }), t.id);
      return 'ok';
    }
    const r = one(userId, 'recovery'), h = sha(c.toUpperCase());
    if (r && r.data.codes.includes(h)) { Q.upd.run(JSON.stringify({ codes: r.data.codes.filter(x => x !== h) }), r.id); return 'ok'; }
    return 'bad';
  }
  // Does the account have ANY second factor (TOTP or a passkey)? Used to decide whether 2FA is required.
  function hasSecond(userId) { return !!one(userId, 'totp') || all(userId, 'passkey').length > 0; }
  // A passkey assertion used as a second factor: it must verify AND belong to this very account.
  function secondPasskey(userId, rp, cred) {
    const who = login(rp, cred);              // throws on a bad assertion
    if (who !== userId) throw new FactorError('通行金钥与账号不符', 401);
    return 'ok';
  }

  /* Passkeys */
  const challenges = new Map();
  const newChallenge = (kind, userId) => {
    for (const [k, v] of challenges) if (v.exp < Date.now()) challenges.delete(k);
    if (challenges.size > 1000) challenges.delete(challenges.keys().next().value);
    const c = b64u(crypto.randomBytes(32)); challenges.set(c, { kind, userId, exp: Date.now() + 5 * 60e3 }); return c;
  };
  const takeChallenge = (c, kind) => { const v = challenges.get(c); challenges.delete(c); if (!v || v.kind !== kind || v.exp < Date.now()) throw new FactorError('通行金钥请求已过期，请重试'); return v; };
  // rp: { id: host name, host: Host header } from the request the browser made.
  function checkRp(rp) {
    if (!rp || !rp.id || /^[\d.]+$/.test(rp.id) || rp.id.includes(':')) throw new FactorError('通行金钥需要用网域名称并通过 HTTPS 访问（例如 https://erp.example.com），不能用 IP 地址');
  }
  function checkClient(raw, type, rp) {
    let c; try { c = JSON.parse(fromB64u(raw).toString('utf8')); } catch { throw new FactorError('通行金钥数据格式不正确'); }
    if (c.type !== type) throw new FactorError('通行金钥数据格式不正确');
    let o; try { o = new URL(c.origin); } catch { throw new FactorError('通行金钥来源不正确'); }
    if (o.host !== rp.host || !(o.protocol === 'https:' || o.hostname === 'localhost')) throw new FactorError('通行金钥来源不正确', 403);
    return c;
  }
  function registerOptions(userId, username, displayName, rp) {
    checkRp(rp);
    return {
      challenge: newChallenge('reg', userId), rp: { id: rp.id, name: issuer },
      user: { id: b64u(Buffer.from(userId)), name: username, displayName: displayName || username },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      attestation: 'none', timeout: 300000,
      excludeCredentials: all(userId, 'passkey').map(p => ({ type: 'public-key', id: p.cred_id }))
    };
  }
  function register(userId, rp, cred, name) {
    checkRp(rp);
    const r = cred?.response || {}, c = checkClient(r.clientDataJSON, 'webauthn.create', rp);
    const ch = takeChallenge(c.challenge, 'reg');
    if (ch.userId !== userId) throw new FactorError('通行金钥请求已过期，请重试');
    const att = cbor(fromB64u(r.attestationObject))[0];
    if (!(att instanceof Map)) throw new FactorError('通行金钥数据格式不正确');
    const a = parseAuthData(att.get('authData'));
    if (!a.rpIdHash.equals(crypto.createHash('sha256').update(rp.id).digest())) throw new FactorError('通行金钥网域不符', 403);
    if (!(a.flags & 1) || !(a.flags & 4)) throw new FactorError('需要在设备上完成身份验证（指纹、脸部或 PIN）');
    if (!a.credId) throw new FactorError('通行金钥数据格式不正确');
    const key = coseKey(a.cose), credId = b64u(a.credId);
    if (Q.byCred.get(credId)) throw new FactorError('这个通行金钥已经注册过');
    const label = String(name || '').trim().slice(0, 40) || '通行金钥';
    Q.ins.run(id(), userId, 'passkey', credId, JSON.stringify({ name: label, jwk: key.jwk, alg: key.alg, signCount: a.signCount }), now());
    return status(userId);
  }
  function loginOptions(rp) {
    checkRp(rp);
    return { challenge: newChallenge('login', null), rpId: rp.id, userVerification: 'required', timeout: 300000, allowCredentials: [] };
  }
  // Verifies a passkey sign-in and returns the user id.
  function login(rp, cred) {
    checkRp(rp);
    const r = cred?.response || {}, c = checkClient(r.clientDataJSON, 'webauthn.get', rp);
    takeChallenge(c.challenge, 'login');
    const row = Q.byCred.get(String(cred.id || ''));
    if (!row) throw new FactorError('这个通行金钥没有注册在本系统', 401);
    const p = JSON.parse(row.data), authData = fromB64u(r.authenticatorData), a = parseAuthData(authData);
    if (!a.rpIdHash.equals(crypto.createHash('sha256').update(rp.id).digest())) throw new FactorError('通行金钥网域不符', 403);
    if (!(a.flags & 1) || !(a.flags & 4)) throw new FactorError('需要在设备上完成身份验证（指纹、脸部或 PIN）', 401);
    if (r.userHandle && fromB64u(r.userHandle).toString() !== row.user_id) throw new FactorError('通行金钥与账号不符', 401);
    const data = Buffer.concat([authData, crypto.createHash('sha256').update(fromB64u(r.clientDataJSON)).digest()]);
    const key = crypto.createPublicKey({ key: p.jwk, format: 'jwk' });
    const ok = crypto.verify(p.alg === -8 ? null : 'sha256', data, p.alg === -257 ? { key, padding: crypto.constants.RSA_PKCS1_PADDING } : key, fromB64u(r.signature));
    if (!ok) throw new FactorError('通行金钥验证失败', 401);
    if (a.signCount && p.signCount && a.signCount <= p.signCount) throw new FactorError('通行金钥计数异常，可能被复制，请联系管理员', 401);
    Q.upd.run(JSON.stringify({ ...p, signCount: a.signCount, lastUsed: now() }), row.id);
    return row.user_id;
  }
  function removePasskey(userId, pkId, password) {
    needPassword(userId, password);
    if (!Q.delId.run(String(pkId), userId).changes) throw new FactorError('通行金钥不存在', 404);
    return status(userId);
  }
  // Administrator reset (lost phone): removes every factor of that user.
  const reset = userId => { Q.delUser.run(userId); return { ok: true }; };

  // One entry point for both hosts. `who` = { userId, username, name } or null; `rp` from the request.
  function handle(method, path, body, who, rp) {
    const b = body || {}, need = () => { if (!who) throw new FactorError('登录已过期，请重新登录', 401); return who; };
    if (method === 'GET' && path === '/api/auth/factors') return status(need().userId);
    if (method === 'POST' && path === '/api/auth/totp/setup') { const w = need(); return totpSetup(w.userId, w.username); }
    if (method === 'POST' && path === '/api/auth/totp/enable') return totpEnable(need().userId, b.code);
    if (method === 'POST' && path === '/api/auth/totp/disable') return totpDisable(need().userId, b.password);
    if (method === 'POST' && path === '/api/auth/recovery') return regenerateRecovery(need().userId, b.password);
    if (method === 'POST' && path === '/api/auth/passkey/register/options') { const w = need(); return registerOptions(w.userId, w.username, w.name, rp); }
    if (method === 'POST' && path === '/api/auth/passkey/register') return register(need().userId, rp, b.credential, b.name);
    if (method === 'POST' && path === '/api/auth/passkey/remove') return removePasskey(need().userId, b.id, b.password);
    if (method === 'POST' && path === '/api/auth/passkey/login/options') return loginOptions(rp);
    return undefined;
  }
  return { status, secondFactor, hasSecond, secondPasskey, login, loginOptions, reset, handle, totpStep, FactorError };
}
// Relying party from a request: host name and Host header (the browser's origin must match).
function rpFrom(headers) {
  const host = String(headers?.host || '').trim();
  const name = host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.replace(/:\d+$/, '');
  return { id: name.toLowerCase(), host };
}

module.exports = { createAuthFactors, rpFrom, hotp, base32, fromBase32, cbor, FactorError };
