// Fork: sign-in records (account, IP, device, fingerprint), attempt limits and Cloudflare Turnstile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
const LG = createRequire(import.meta.url)('../src/login-guard.js');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

test('device names from the User-Agent', () => {
  assert.equal(LG.describeDevice(UA), 'Chrome 131 · Windows');
  assert.equal(LG.describeDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'), 'Safari 17 · iPhone');
  assert.equal(LG.describeDevice('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0'), 'Edge 131 · Windows');
});

async function turnstileMock() {
  const seen = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { const q = new URLSearchParams(b); seen.push(Object.fromEntries(q)); res.end(JSON.stringify({ success: q.get('response') === 'good-token' && q.get('secret') === 'secret-key-123', 'error-codes': [] })); }); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { srv, seen, url: `http://127.0.0.1:${srv.address().port}/siteverify` };
}

for (const kind of ['server', 'portal']) {
  test(`${kind}: records, new-device flag, account lock, Turnstile`, async t => {
    const ts = await turnstileMock(); t.after(() => ts.srv.close());
    const { start } = await import('./helpers/open-api.mjs');
    const h = await start(kind, { env: { XERP_TURNSTILE_URL: ts.url, XERP_RECAPTCHA_URL: ts.url } }); t.after(() => h.close());
    const base = kind === 'portal' ? '/api/portal' : '/api', loginPath = kind === 'portal' ? '/api/portal/login' : '/api/login';
    await h.ok('POST', '/api/users', { username: 'staff7', name: 'staff7', password: 'right-pass-7', roleId: 'r_wh' });
    const login = (password, extra = {}) => fetch(h.base + loginPath, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
      body: JSON.stringify({ username: 'staff7', password, ...(kind === 'portal' ? { company: 'default' } : {}), device: { id: 'device-aaaaaaaaaaaaaaaa', fp: '0123456789abcdef' }, ...extra }) });

    assert.equal((await login('right-pass-7')).status, 200);
    const other = await login('right-pass-7', { device: { id: 'device-bbbbbbbbbbbbbbbb', fp: 'fedcba9876543210' } });
    assert.equal((await other.json()).newDevice, true, 'second device is new');

    const conf = await h.ok('PUT', base + '/login-guard', { maxPerAccount: 3, windowMin: 15, lockMin: 15 });
    assert.equal(conf.maxPerAccount, 3);
    for (let i = 0; i < 3; i++) assert.equal((await login('wrong')).status, 401);
    const locked = await login('right-pass-7');
    assert.equal(locked.status, 429, 'locked even with the right password');
    assert.match((await locked.json()).error, /\d+ 分钟后再试/);

    const log = await h.ok('GET', base + '/login-log?size=20');
    const rows = log.rows;
    assert.ok(rows.some(r => r.ok && r.username === 'staff7' && r.device === 'Chrome 131 · Windows' && r.fingerprint === '0123456789abcdef' && r.deviceId.startsWith('device-a')));
    assert.ok(rows.some(r => r.ok && r.newDevice));
    assert.equal(rows.filter(r => !r.ok && r.reason === 'password').length, 3);
    assert.ok(rows.some(r => !r.ok && r.reason === 'locked'));
    assert.ok(rows.every(r => r.ip), 'IP recorded');

    // Turnstile: shown on the login page, required and checked with Cloudflare.
    assert.equal((await h.admin('PUT', base + '/login-guard', { captchaProvider: 'turnstile', turnstile: { siteKey: '0x4AAAAAAAsitekey' } })).status, 400, 'needs the secret');
    await h.ok('PUT', base + '/login-guard', { maxPerAccount: 5, captchaProvider: 'turnstile', turnstile: { siteKey: '0x4AAAAAAAsitekey', secretKey: 'secret-key-123' } });
    const g = await h.ok('GET', base + '/login-guard');
    assert.equal(g.turnstile.secretKey, undefined); assert.equal(g.turnstile.secretKeySet, true);
    const page = await (await fetch(h.base + (kind === 'portal' ? '/api/portal/info' : '/api/ping'))).json();
    assert.equal(page.turnstileSiteKey, '0x4AAAAAAAsitekey');
    await h.ok('POST', '/api/users', { username: 'staff8', name: 'staff8', password: 'right-pass-8', roleId: 'r_wh' });
    const l8 = extra => fetch(h.base + loginPath, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'staff8', password: 'right-pass-8', ...(kind === 'portal' ? { company: 'default' } : {}), ...extra }) });
    const noTok = await l8({}); assert.equal(noTok.status, 400); assert.equal((await noTok.json()).turnstile, true);
    assert.equal((await l8({ turnstile: 'bad-token' })).status, 400);
    assert.equal((await l8({ turnstile: 'good-token' })).status, 200);
    assert.ok(ts.seen.some(x => x.response === 'good-token' && x.secret === 'secret-key-123' && x.remoteip));

    // Switch the human check to Google reCAPTCHA; the server now checks tokens with Google instead.
    await h.ok('PUT', base + '/login-guard', { captchaProvider: 'recaptcha', recaptcha: { siteKey: '6LcRECAPTCHAsitekey', secretKey: 'secret-key-123' } });
    const page2 = await (await fetch(h.base + (kind === 'portal' ? '/api/portal/info' : '/api/ping'))).json();
    assert.equal(page2.captchaProvider, 'recaptcha'); assert.equal(page2.captchaSiteKey, '6LcRECAPTCHAsitekey'); assert.equal(page2.turnstileSiteKey, undefined);

    // Non-admins only see their own records.
    const tok = await (await l8({ turnstile: 'good-token' })).json();
    const mine = await (await fetch(h.base + base + '/login-log', { headers: { Authorization: 'Bearer ' + tok.token } })).json();
    assert.ok(mine.rows.length && mine.rows.every(r => r.username === 'staff8'));
    assert.equal((await fetch(h.base + base + '/login-guard', { headers: { Authorization: 'Bearer ' + tok.token } })).status, 403);
  });
}
