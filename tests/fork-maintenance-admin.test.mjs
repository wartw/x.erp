// Fork: hidden hardware-key maintenance account — no password, YubiKey (WebAuthn) only, enrol from the server
// (loopback) or a one-time file; several keys; hidden from account lists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
const M = createRequire(import.meta.url)('../src/maintenance-admin.js');

// --- a software security key (same shape as the auth-factors test) ---
function cborEnc(v) {
  const head = (major, n) => n < 24 ? Buffer.from([major << 5 | n]) : n < 256 ? Buffer.from([major << 5 | 24, n]) : (() => { const b = Buffer.alloc(3); b[0] = major << 5 | 25; b.writeUInt16BE(n, 1); return b; })();
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') { const b = Buffer.from(v); return Buffer.concat([head(3, b.length), b]); }
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cborEnc(k), cborEnc(x)])]);
  throw new Error('cbor');
}
function key(rpId, origin, userId) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' }), credId = crypto.randomBytes(16), rpHash = crypto.createHash('sha256').update(rpId).digest();
  let count = 0; const b64 = b => Buffer.from(b).toString('base64url');
  return {
    create(challenge) {
      const cose = cborEnc(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
      const len = Buffer.alloc(2); len.writeUInt16BE(credId.length);
      const authData = Buffer.concat([rpHash, Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), len, credId, cose]);
      return { id: b64(credId), response: { clientDataJSON: b64(JSON.stringify({ type: 'webauthn.create', challenge, origin })), attestationObject: b64(cborEnc(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]))) } };
    },
    get(challenge) {
      count++; const c = Buffer.alloc(4); c.writeUInt32BE(count);
      const authData = Buffer.concat([rpHash, Buffer.from([0x05]), c]), clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin }));
      const sig = crypto.sign('sha256', Buffer.concat([authData, crypto.createHash('sha256').update(clientData).digest()]), privateKey);
      return { id: b64(credId), response: { clientDataJSON: b64(clientData), authenticatorData: b64(authData), signature: b64(sig), userHandle: b64(userId) } };
    }
  };
}

test('gating: loopback or enrolment file may enrol; only loopback or signed-in-as-maint may manage', () => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'maint-'));
  const m = M.createMaintenanceAdmin({ dataDir: dir, factors: {}, ensureRow: () => {}, countKeys: () => 0 });
  assert.equal(m.mayEnroll('203.0.113.9', false), false, 'remote cannot enrol');
  assert.equal(m.mayEnroll('127.0.0.1', false), true, 'loopback can enrol');
  fs.writeFileSync(m.enrollFile, '');
  assert.equal(m.mayEnroll('203.0.113.9', false), true, 'enrolment file opens it');
  assert.equal(m.mayManage('203.0.113.9', false), false, 'remote cannot manage');
  assert.equal(m.mayManage('203.0.113.9', true), true, 'signed-in maint can manage');
  m.consumeEnrollFile(); assert.equal(m.enrollFileOpen(), false);
});

test('portal: enrol a key (loopback), passkey sign-in as global admin, password login blocked, hidden', async t => {
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start('portal'); t.after(() => h.close());
  // The WebAuthn relying-party id must be a host name; node:http (unlike fetch) lets us set the Host header.
  const rpId = 'erp.example.com', ORIGIN = 'https://erp.example.com';
  const req = (method, p, body, token) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const r = http.request(h.base + p, { method, headers: { 'Content-Type': 'application/json', Host: rpId, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Length': data.length } : {}) } }, res => {
      const c = []; res.on('data', x => c.push(x)); res.on('end', () => { let j = {}; try { j = JSON.parse(Buffer.concat(c)); } catch {} resolve({ status: res.statusCode, data: j }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  // Status reachable from loopback; no keys yet.
  const st0 = (await req('GET', '/api/portal/maintenance')).data;
  assert.equal(st0.count, 0); assert.equal(st0.enrollOpen, true);

  const yk = key(rpId, ORIGIN, 'maint');
  const o = (await req('POST', '/api/portal/maintenance/enroll/options', {})).data;
  assert.ok(o.challenge && o.rp.id === rpId);
  const enroll = await req('POST', '/api/portal/maintenance/enroll', { name: '维护 YubiKey A', credential: yk.create(o.challenge) });
  assert.equal(enroll.status, 200, JSON.stringify(enroll.data));
  assert.equal(enroll.data.keys.length, 1);

  // A second key.
  const yk2 = key(rpId, ORIGIN, 'maint');
  const o2 = (await req('POST', '/api/portal/maintenance/enroll/options', {})).data;
  await req('POST', '/api/portal/maintenance/enroll', { name: '维护 YubiKey B', credential: yk2.create(o2.challenge) });
  assert.equal((await req('GET', '/api/portal/maintenance')).data.keys.length, 2);

  // Sign in with the key, as a global admin (default company).
  const lo = (await req('POST', '/api/auth/passkey/login/options', {})).data;
  const li = await req('POST', '/api/auth/passkey/login', { credential: yk.get(lo.challenge), company: 'default' });
  assert.equal(li.status, 200, JSON.stringify(li.data));
  assert.equal(li.data.user.admin, true); assert.ok(li.data.token);

  // Password sign-in for the maintenance account is refused.
  const pw = await req('POST', '/api/portal/login', { username: '__maintenance__', password: 'whatever', company: 'default' });
  assert.equal(pw.status, 403);
  assert.match(pw.data.error, /安全金钥/);

  // Hidden from the member list and not creatable as a normal account.
  assert.equal((await req('POST', '/api/portal/members', { company: 'default', username: '__maintenance__', name: 'x', role: 'user', password: 'abcdef12' }, h.token)).status, 400, 'reserved name cannot be created');
  const members = (await req('GET', '/api/portal/members?company=default', undefined, h.token)).data;
  assert.ok(!(members.members || []).some(x => x.username === '__maintenance__'), 'maintenance account is hidden from members');

  // Remove a key; the whole account can be cleared from loopback.
  const keys = (await req('GET', '/api/portal/maintenance')).data.keys;
  const del = await req('DELETE', '/api/portal/maintenance/key/' + keys[0].id);
  assert.equal(del.status, 200); assert.equal(del.data.keys.length, 1);
  const clr = await req('DELETE', '/api/portal/maintenance');
  assert.equal(clr.status, 200); assert.equal(clr.data.keys.length, 0);
});
