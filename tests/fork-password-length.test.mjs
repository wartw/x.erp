// Fork: passwords up to 256 characters with any symbols work everywhere; a password typed for an existing
// account in the portal member dialogs is applied (it used to be ignored while the dialog said "saved").
import { test } from 'node:test';
import assert from 'node:assert/strict';

const sym = n => ('Zq7#Rt2^Wx%5Yv$Kp9!Lm&Nb*Hc(Gd)Fe-_=+[]{};:,.<>/?|~`' + 'a'.repeat(300)).slice(0, n);

test('company server: 256-character passwords with symbols, 257 refused', async t => {
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start(); t.after(() => h.close());
  const login = (u, p) => fetch(h.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) });
  const r = await h.ok('POST', '/api/users', { username: 'long1', name: 'long1', password: sym(256), roleId: 'r_wh' });
  assert.equal((await login('long1', sym(256))).status, 200);
  assert.equal((await login('long1', sym(255))).status, 401);
  assert.equal((await h.admin('POST', '/api/users', { username: 'long2', name: 'long2', password: sym(257), roleId: 'r_wh' })).status, 400);
  assert.equal((await h.admin('PUT', '/api/users/' + r.id, { name: 'long1', roleId: 'r_wh', password: sym(257) })).status, 400);
  await h.ok('PUT', '/api/users/' + r.id, { name: 'long1', roleId: 'r_wh', password: ' ' + sym(48) + ' ' });
  assert.equal((await login('long1', ' ' + sym(48) + ' ')).status, 200, 'spaces are part of the password');
});

test('portal: a password typed for an existing member is applied everywhere', async t => {
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start('portal'); t.after(() => h.close());
  const plogin = (u, p) => fetch(h.base + '/api/portal/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p, company: 'default' }) });
  await h.ok('POST', '/api/portal/members', { company: 'default', username: 'staff9', name: 'staff9', role: 'user', password: 'first-pass-1' });
  assert.equal((await plogin('staff9', 'first-pass-1')).status, 200);
  const long = sym(200);
  const r = await h.ok('POST', '/api/portal/members', { company: 'default', username: 'staff9', name: 'staff9', role: 'user', password: long });
  assert.equal(r.passwordChanged, true);
  assert.equal((await plogin('staff9', long)).status, 200, 'new password works');
  assert.equal((await plogin('staff9', 'first-pass-1')).status, 401, 'old password no longer works');
  const b = await h.ok('POST', '/api/portal/members/batch', { username: 'staff9', name: 'staff9', role: 'keep', password: sym(256), companies: ['default'] });
  assert.equal(b.passwordChanged, true);
  assert.equal((await plogin('staff9', sym(256))).status, 200);
  assert.equal((await h.admin('POST', '/api/portal/members', { company: 'default', username: 'staff9', role: 'user', password: sym(257) })).status, 400);
});
