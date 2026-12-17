// Fork: Google/LINE/Facebook bind-only sign-in + the second-factor policy (unverified device needs 2FA;
// admins are forced to set one up; linking a social account requires 2FA first).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
const require = createRequire(import.meta.url);
const POL = require('../src/auth-policy.js');
const SOCIAL = require('../src/social-login.js');
const AUTHF = require('../src/auth-factors.js');

const jwt = payload => 'h.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.s';
const stateOf = url => new URL(url).searchParams.get('state');

test('auth-policy: device trust, admin force-setup, social always needs 2FA', () => {
  // Verified device: never prompts, whatever the method.
  assert.deepEqual(POL.decide({ method: 'password', isAdmin: true, hasSecond: true, deviceVerified: true }), { need: false, forceSetup: false });
  assert.deepEqual(POL.decide({ method: 'social', isAdmin: false, hasSecond: true, deviceVerified: true }), { need: false, forceSetup: false });
  // Password, unverified: need a factor if one exists.
  assert.deepEqual(POL.decide({ method: 'password', isAdmin: false, hasSecond: true, deviceVerified: false }), { need: true, forceSetup: false });
  // Password, unverified, no factor: admin is forced to set up; a normal user is let through.
  assert.deepEqual(POL.decide({ method: 'password', isAdmin: true, hasSecond: false, deviceVerified: false }), { need: false, forceSetup: true });
  assert.deepEqual(POL.decide({ method: 'password', isAdmin: false, hasSecond: false, deviceVerified: false }), { need: false, forceSetup: false });
  // Social, unverified: always needs 2FA; without one it must be set up.
  assert.deepEqual(POL.decide({ method: 'social', isAdmin: false, hasSecond: true, deviceVerified: false }), { need: true, forceSetup: false });
  assert.deepEqual(POL.decide({ method: 'social', isAdmin: false, hasSecond: false, deviceVerified: false }), { need: false, forceSetup: true });
  assert.equal(POL.canLinkSocial(true), true);
  assert.equal(POL.canLinkSocial(false), false);
});

test('social-login: config masking, start URL, callback ticket, bind-only resolve', async () => {
  const db = new DatabaseSync(':memory:');
  const calls = [];
  const fetchImpl = async (u, opt) => {
    calls.push({ u: String(u), body: opt && opt.body && opt.body.toString() });
    if (String(u).includes('token')) return { ok: true, json: async () => ({ id_token: jwt({ sub: 'G-1', email: 'a@example.com', name: 'A' }), access_token: 'at' }) };
    return { ok: true, json: async () => ({ id: 'F-1', name: 'Fb', email: 'f@example.com' }) };
  };
  process.env.XERP_GOOGLE_AUTH_URL = 'https://auth.example/g';
  process.env.XERP_GOOGLE_TOKEN_URL = 'https://token.example/g';
  const s = SOCIAL.createSocialLogin({ db, fetchImpl });

  // Disabled by default.
  assert.deepEqual(s.publicConf(), []);
  assert.throws(() => s.startUrl('google', { origin: 'https://erp.example.com' }), /尚未启用|not/);

  // Save config; secret is masked in the admin view, invisible in the public view.
  s.saveConf({ google: { enabled: true, clientId: 'cid', clientSecret: 'topsecret' } });
  assert.match(s.adminConf().google.clientSecret, /^•+$/);
  assert.equal(s.adminConf().google.clientId, 'cid');
  assert.deepEqual(s.publicConf(), [{ id: 'google', label: 'Google' }]);

  // A masked secret on re-save keeps the stored one.
  s.saveConf({ google: { enabled: true, clientId: 'cid2', clientSecret: s.adminConf().google.clientSecret } });
  assert.equal(s.conf().google.clientSecret, 'topsecret');
  assert.equal(s.conf().google.clientId, 'cid2');

  // Start → provider consent URL carrying our client id, redirect_uri and state.
  const url = s.startUrl('google', { mode: 'login', origin: 'https://erp.example.com' });
  assert.ok(url.startsWith('https://auth.example/g?'));
  const q = new URL(url).searchParams;
  assert.equal(q.get('client_id'), 'cid2');
  assert.equal(q.get('redirect_uri'), 'https://erp.example.com/api/portal/social/google/callback');
  assert.ok(q.get('state'));

  // Callback exchanges the code and hands back a one-time ticket.
  const cb = await s.callback('google', { code: 'the-code', state: q.get('state') }, 'https://erp.example.com');
  assert.match(cb.redirect, /#social_ticket=/);
  assert.ok(calls.some(c => c.u === 'https://token.example/g' && /the-code/.test(c.body)), 'code was exchanged at the token endpoint');
  const ticketId = cb.redirect.split('social_ticket=')[1].split('&')[0];
  const tk = s.takeTicket(ticketId);
  assert.equal(tk.provider, 'google'); assert.equal(tk.subject, 'G-1'); assert.equal(tk.mode, 'login');

  // Bind-only: unknown identity resolves to nobody until it is linked.
  assert.equal(s.resolve('google', 'G-1'), null);
  s.bind('user-42', 'google', 'G-1', 'a@example.com');
  assert.equal(s.resolve('google', 'G-1'), 'user-42');
  assert.equal(s.listFor('user-42').length, 1);
  // A second account cannot steal an existing binding.
  assert.throws(() => s.bind('user-99', 'google', 'G-1'), /已经绑定|other/);
  // Unbind removes it.
  s.unbind('user-42', 'google');
  assert.equal(s.resolve('google', 'G-1'), null);

  // A used ticket is single-use.
  assert.throws(() => s.takeTicket(ticketId), /过期|expired/);
  // A denied/invalid callback redirects with an error, not a ticket.
  const bad = await s.callback('google', { state: 'nope', code: 'x' }, 'https://erp.example.com');
  assert.match(bad.redirect, /#social_error=/);
  delete process.env.XERP_GOOGLE_AUTH_URL; delete process.env.XERP_GOOGLE_TOKEN_URL;
});

// --- portal integration: 2FA device trust, admin force-setup, social endpoints ---
async function startPortal(t) {
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start('portal'); t.after(() => h.close());
  const rpId = 'erp.example.com';
  h.req = (method, p, body, token) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const r = http.request(h.base + p, { method, headers: { 'Content-Type': 'application/json', Host: rpId, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Length': data.length } : {}) } }, res => {
      const c = []; res.on('data', x => c.push(x)); res.on('end', () => { let j = {}; try { j = JSON.parse(Buffer.concat(c)); } catch {} resolve({ status: res.statusCode, data: j }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  return h;
}
const totpCode = secret => AUTHF.hotp(AUTHF.fromBase32(secret), Math.floor(Date.now() / 30000));
// A code for the NEXT 30 s step (still within totpStep's ±1 window), so a login code isn't rejected as a
// replay of the code used to enable TOTP in the same window.
const nextCode = secret => AUTHF.hotp(AUTHF.fromBase32(secret), Math.floor(Date.now() / 30000) + 1);

test('portal: admin with no 2FA is flagged to set it up; TOTP then device trust', async t => {
  const h = await startPortal(t);
  const dev = { id: 'dev-A', fp: 'fp-A' };

  // Admin, no second factor, fresh device → login succeeds but is told to set up 2FA.
  const first = await h.req('POST', '/api/portal/login', { username: 'admin', password: 'open-test-123', company: 'default', device: dev });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.mustSetup2fa, true);
  const token = first.data.token;

  // Enable TOTP for admin.
  const setup = await h.req('POST', '/api/auth/totp/setup', {}, token);
  assert.equal(setup.status, 200, JSON.stringify(setup.data));
  const en = await h.req('POST', '/api/auth/totp/enable', { code: totpCode(setup.data.secret) }, token);
  assert.equal(en.status, 200, JSON.stringify(en.data));

  // New device, has TOTP now → must present a code.
  const need = await h.req('POST', '/api/portal/login', { username: 'admin', password: 'open-test-123', company: 'default', device: { id: 'dev-B', fp: 'fp-B' } });
  assert.equal(need.status, 401);
  assert.ok(need.data.needSecond && need.data.needOtp, JSON.stringify(need.data));
  assert.equal(need.data.mustSetup2fa, undefined);

  // Correct code on that new device → in.
  const ok = await h.req('POST', '/api/portal/login', { username: 'admin', password: 'open-test-123', company: 'default', device: { id: 'dev-B', fp: 'fp-B' }, otp: nextCode(setup.data.secret) });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));

  // Same device again, no code → trusted, no prompt.
  const trusted = await h.req('POST', '/api/portal/login', { username: 'admin', password: 'open-test-123', company: 'default', device: { id: 'dev-B', fp: 'fp-B' } });
  assert.equal(trusted.status, 200, JSON.stringify(trusted.data));
  assert.equal(trusted.data.needSecond, undefined);
});

test('portal: social endpoints — admin-only config, bind needs 2FA, unbound refused', async t => {
  const h = await startPortal(t);
  const token = (await h.req('POST', '/api/portal/login', { username: 'admin', password: 'open-test-123', company: 'default', device: { id: 'd', fp: 'f' } })).data.token;

  // Config requires admin.
  assert.equal((await h.req('GET', '/api/portal/social/config')).status, 403);
  const cfg = await h.req('PUT', '/api/portal/social/config', { google: { enabled: true, clientId: 'cid', clientSecret: 'sec' } }, token);
  assert.equal(cfg.status, 200, JSON.stringify(cfg.data));
  assert.match(cfg.data.google.clientSecret, /^•+$/);

  // Enabled provider now shows on the login page.
  const info = await h.req('GET', '/api/portal/info');
  assert.ok((info.data.social || []).some(s => s.id === 'google'), JSON.stringify(info.data.social));

  // A bogus ticket is rejected.
  assert.equal((await h.req('POST', '/api/portal/social/login', { ticket: 'nope', device: { id: 'd', fp: 'f' } })).status, 400);

  // Binding is refused until the account has a second factor (admin here has none yet).
  const noBind = await h.req('POST', '/api/portal/social/bind', { ticket: 'whatever' }, token);
  assert.equal(noBind.status, 400);
  assert.ok(noBind.data.need2fa, JSON.stringify(noBind.data));
});
