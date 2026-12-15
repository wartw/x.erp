// Fork addition: authenticator-app codes (TOTP) with recovery codes, and passkeys (WebAuthn).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { start } from './helpers/open-api.mjs';
const require = createRequire(import.meta.url);
const F = require('../src/auth-factors.js');

test('HOTP / TOTP match RFC 4226 and RFC 6238', () => {
  const secret = Buffer.from('12345678901234567890');
  assert.deepEqual([0, 1, 2, 3, 9].map(c => F.hotp(secret, c)), ['755224', '287082', '359152', '969429', '520489']);
  assert.equal(F.hotp(secret, Math.floor(59 / 30)), '287082', 'RFC 6238 T=59 (94287082, last 6 digits)');
  assert.deepEqual(F.fromBase32(F.base32(secret)), secret);
});

// JSON over http with a chosen Host header (the passkey relying party is the host the browser used).
const call = (h, method, path, body, { token, host } = {}) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const r = http.request(h.base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(host ? { Host: host } : {}), ...(data ? { 'Content-Length': data.length } : {}) } }, res => {
    const c = []; res.on('data', x => c.push(x)); res.on('end', () => { let j = {}; try { j = JSON.parse(Buffer.concat(c)); } catch {} resolve({ status: res.statusCode, data: j }); });
  });
  r.on('error', reject); if (data) r.write(data); r.end();
});
const code = (secret, offset = 0) => F.hotp(F.fromBase32(secret), Math.floor(Date.now() / 30000) + offset);

async function totpFlow(h, loginPath) {
  const st0 = await call(h, 'GET', '/api/auth/factors', undefined, { token: h.token });
  assert.equal(st0.status, 200); assert.equal(st0.data.totp, false);
  const s = (await call(h, 'POST', '/api/auth/totp/setup', {}, { token: h.token })).data;
  assert.match(s.uri, /^otpauth:\/\/totp\/x\.erp%3Aadmin\?secret=[A-Z2-7]+/);
  assert.equal((await call(h, 'POST', '/api/auth/totp/enable', { code: '000000' }, { token: h.token })).status, 400, 'wrong code refused');
  const en = await call(h, 'POST', '/api/auth/totp/enable', { code: code(s.secret) }, { token: h.token });
  assert.equal(en.status, 200); assert.equal(en.data.recoveryCodes.length, 10);
  const login = otp => call(h, 'POST', loginPath, { username: 'admin', password: 'open-test-123', company: 'default', ...(otp ? { otp } : {}) });
  const need = await login();
  assert.equal(need.status, 401); assert.equal(need.data.needOtp, true, 'password alone is not enough');
  assert.equal((await login('123456')).status, 401);
  const next = code(s.secret, 1);
  assert.equal((await login(next)).status, 200, 'current code accepted');
  assert.equal((await login(next)).status, 401, 'a used code cannot be replayed');
  const rc = en.data.recoveryCodes[0];
  assert.equal((await login(rc.toLowerCase())).status, 200, 'recovery code accepted');
  assert.equal((await login(rc)).status, 401, 'a recovery code works once');
  assert.equal((await call(h, 'POST', '/api/auth/totp/disable', { password: 'nope' }, { token: h.token })).status, 403, 'disabling needs the password');
  return s;
}

test('server: authenticator app, recovery codes, admin reset', async t => {
  const h = await start(); t.after(() => h.close());
  await totpFlow(h, '/api/login');
  assert.equal((await call(h, 'POST', '/api/auth/reset', { username: 'admin' }, { token: h.token })).status, 200);
  assert.equal((await call(h, 'POST', '/api/login', { username: 'admin', password: 'open-test-123' })).status, 200, 'after reset the password works alone');
});

test('portal: the portal enforces the second factor and answers /api/auth itself', async t => {
  const h = await start('portal'); t.after(() => h.close());
  await totpFlow(h, '/api/portal/login');
});

/* ---- a software authenticator ---- */
function cborEnc(v) {
  const head = (major, n) => n < 24 ? Buffer.from([major << 5 | n]) : n < 256 ? Buffer.from([major << 5 | 24, n]) : (() => { const b = Buffer.alloc(3); b[0] = major << 5 | 25; b.writeUInt16BE(n, 1); return b; })();
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') { const b = Buffer.from(v); return Buffer.concat([head(3, b.length), b]); }
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cborEnc(k), cborEnc(x)])]);
  throw new Error('cbor');
}
function authenticator(rpId, origin, userId) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' }), credId = crypto.randomBytes(16), rpHash = crypto.createHash('sha256').update(rpId).digest();
  let count = 0;
  const b64 = b => Buffer.from(b).toString('base64url');
  return {
    create(challenge, flags = 0x45) {
      const cose = cborEnc(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
      const len = Buffer.alloc(2); len.writeUInt16BE(credId.length);
      const authData = Buffer.concat([rpHash, Buffer.from([flags]), Buffer.alloc(4), Buffer.alloc(16), len, credId, cose]);
      return { id: b64(credId), response: { clientDataJSON: b64(JSON.stringify({ type: 'webauthn.create', challenge, origin })), attestationObject: b64(cborEnc(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]))) } };
    },
    get(challenge, { repeatCount = false } = {}) {
      if (!repeatCount) count++;
      const c = Buffer.alloc(4); c.writeUInt32BE(count);
      const authData = Buffer.concat([rpHash, Buffer.from([0x05]), c]), clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin }));
      const sig = crypto.sign('sha256', Buffer.concat([authData, crypto.createHash('sha256').update(clientData).digest()]), privateKey);
      return { id: b64(credId), response: { clientDataJSON: b64(clientData), authenticatorData: b64(authData), signature: b64(sig), userHandle: b64(userId) } };
    }
  };
}

test('server: passkey registration and passwordless sign-in', async t => {
  const h = await start(); t.after(() => h.close());
  const host = 'erp.example.com', o = { token: h.token, host };
  assert.equal((await call(h, 'POST', '/api/auth/passkey/register/options', {}, { token: h.token, host: '192.168.1.10:8686' })).status, 400, 'bare IP addresses cannot use passkeys');
  const ro = (await call(h, 'POST', '/api/auth/passkey/register/options', {}, o)).data;
  assert.equal(ro.rp.id, host); assert.equal(ro.authenticatorSelection.userVerification, 'required');
  const userId = Buffer.from(ro.user.id, 'base64url').toString();
  const dev = authenticator(host, 'https://' + host, userId);
  const evil = authenticator(host, 'https://evil.example.net', userId);
  assert.equal((await call(h, 'POST', '/api/auth/passkey/register', { name: 'x', credential: evil.create(ro.challenge) }, o)).status, 403, 'wrong origin refused');
  const ro2 = (await call(h, 'POST', '/api/auth/passkey/register/options', {}, o)).data;
  assert.equal((await call(h, 'POST', '/api/auth/passkey/register', { name: 'x', credential: dev.create(ro2.challenge, 0x41) }, o)).status, 400, 'user verification required');
  const ro3 = (await call(h, 'POST', '/api/auth/passkey/register/options', {}, o)).data;
  const reg = await call(h, 'POST', '/api/auth/passkey/register', { name: '公司電腦', credential: dev.create(ro3.challenge) }, o);
  assert.equal(reg.status, 200, JSON.stringify(reg.data)); assert.equal(reg.data.passkeys[0].name, '公司電腦');

  const lo = (await call(h, 'POST', '/api/auth/passkey/login/options', {}, { host })).data;
  const ok = await call(h, 'POST', '/api/auth/passkey/login', { credential: dev.get(lo.challenge) }, { host });
  assert.equal(ok.status, 200, JSON.stringify(ok.data)); assert.ok(ok.data.token); assert.equal(ok.data.user.username, 'admin');
  assert.equal((await call(h, 'GET', '/api/auth/factors', undefined, { token: ok.data.token })).status, 200, 'the session works');
  assert.equal((await call(h, 'POST', '/api/auth/passkey/login', { credential: dev.get(lo.challenge, { repeatCount: true }) }, { host })).status, 400, 'a challenge works once');
  const lo2 = (await call(h, 'POST', '/api/auth/passkey/login/options', {}, { host })).data;
  assert.equal((await call(h, 'POST', '/api/auth/passkey/login', { credential: dev.get(lo2.challenge, { repeatCount: true }) }, { host })).status, 401, 'a cloned authenticator (counter not moving) is refused');
  const lo3 = (await call(h, 'POST', '/api/auth/passkey/login/options', {}, { host })).data;
  const forged = dev.get(lo3.challenge); forged.response.signature = Buffer.alloc(70, 1).toString('base64url');
  assert.equal((await call(h, 'POST', '/api/auth/passkey/login', { credential: forged }, { host })).status, 401, 'bad signature refused');

  const id = reg.data.passkeys[0].id;
  assert.equal((await call(h, 'POST', '/api/auth/passkey/remove', { id, password: 'wrong' }, o)).status, 403);
  assert.equal((await call(h, 'POST', '/api/auth/passkey/remove', { id, password: 'open-test-123' }, o)).data.passkeys.length, 0);
  const lo4 = (await call(h, 'POST', '/api/auth/passkey/login/options', {}, { host })).data;
  assert.equal((await call(h, 'POST', '/api/auth/passkey/login', { credential: dev.get(lo4.challenge) }, { host })).status, 401, 'removed passkey no longer signs in');
});

test('portal: passkey sign-in through the portal', async t => {
  const h = await start('portal'); t.after(() => h.close());
  const host = 'erp.example.com', o = { token: h.token, host };
  const ro = (await call(h, 'POST', '/api/auth/passkey/register/options', {}, o)).data;
  const dev = authenticator(host, 'https://' + host, Buffer.from(ro.user.id, 'base64url').toString());
  assert.equal((await call(h, 'POST', '/api/auth/passkey/register', { name: 'phone', credential: dev.create(ro.challenge) }, o)).status, 200);
  const lo = (await call(h, 'POST', '/api/auth/passkey/login/options', {}, { host })).data;
  const r = await call(h, 'POST', '/api/auth/passkey/login', { credential: dev.get(lo.challenge) }, { host });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.ok(r.data.token && r.data.company, 'a portal session with a company');
});
