// Fork hardening: the public default password admin123 only works from the server itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freePort, root } from './helpers/open-api.mjs';

// Started without an admin password, so the account gets the default; the shared helper cannot be used
// because it logs in with its own password.
async function start(kind, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-defpw-')), port = await freePort();
  const args = [path.join(root, 'src', kind + '.js'), '--data', dir, '--port', String(port), '--host', '127.0.0.1'];
  if (kind === 'portal') args.push('--base-port', String(await freePort()));
  const child = spawn(process.execPath, args, { env: { ...process.env, XERP_NO_DEMO: '1', XERP_DEMO: '', XERP_ADMIN_PASSWORD: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; ; i++) {
    try { if ((await fetch(base + '/api/ping')).ok) break; } catch {}
    if (child.exitCode !== null || i > 200) throw new Error('did not start: ' + logs);
    await new Promise(r => setTimeout(r, 50));
  }
  return { base, close: async () => { if (child.exitCode === null) { const d = new Promise(r => child.once('exit', r)); child.kill(); await d; } fs.rmSync(dir, { recursive: true, force: true }); } };
}

const login = (h, path, headers, password, company = 'default') => fetch(h.base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ username: 'admin', password, company }) });

test('server: admin123 works locally, is refused from another address, a changed password works anywhere', async t => {
  // As a portal child the server trusts the client address the portal forwards.
  const h = await start('server', { XERP_PORTAL_CHILD: '1' }); t.after(() => h.close());
  assert.equal((await login(h, '/api/login', {}, 'admin123')).status, 200, 'local login with the default password');
  const remote = await login(h, '/api/login', { 'X-Xerp-Client-Ip': '192.168.1.50' }, 'admin123');
  assert.equal(remote.status, 403);
  assert.match((await remote.json()).error, /本机登录/);
  assert.equal((await login(h, '/api/login', { 'X-Xerp-Client-Ip': '192.168.1.50' }, 'wrong-pass')).status, 401, 'a wrong password is still just wrong');
  const tok = (await (await login(h, '/api/login', {}, 'admin123')).json()).token;
  const r = await fetch(h.base + '/api/password', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: JSON.stringify({ oldPassword: 'admin123', newPassword: 'new-strong-pass-1' }) });
  assert.equal(r.status, 200, await r.text());
  assert.equal((await login(h, '/api/login', { 'X-Xerp-Client-Ip': '192.168.1.50' }, 'new-strong-pass-1')).status, 200, 'changed password works remotely');
});

test('portal: admin123 is refused from another address behind a trusted proxy', async t => {
  const h = await start('portal', { XERP_TRUST_PROXY: '1' }); t.after(() => h.close());
  assert.equal((await login(h, '/api/portal/login', {}, 'admin123')).status, 200);
  const remote = await login(h, '/api/portal/login', { 'X-Forwarded-For': '203.0.113.9' }, 'admin123');
  assert.equal(remote.status, 403);
  assert.match((await remote.json()).error, /本机登录/);
});
