// Fork: the maintenance admin (via the portal's shared secret) caps which modules a company may use; the
// normal /api/settings can never exceed that cap. Enforced in the company server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers/open-api.mjs';

const SECRET = 'test-portal-secret-abcdefghijklmnop';

test('module cap: only the portal secret may set it; settings cannot exceed it', async t => {
  const h = await start('server', { env: { XERP_PORTAL_SECRET: SECRET } });
  t.after(() => h.close());
  const capHdr = (method, body, secret) => fetch(h.base + '/api/module-cap', {
    method, headers: { 'Content-Type': 'application/json', ...(secret ? { 'x-xerp-portal-secret': secret } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async r => ({ status: r.status, data: await r.json() }));

  // No secret, or a wrong one → refused.
  assert.equal((await capHdr('GET')).status, 403);
  assert.equal((await capHdr('PUT', { modules: ['inventory'] }, 'wrong-secret-xxxxxxxxxxxxxxxxxxxxxxx')).status, 403);

  // With the secret, set a cap of inventory + products.
  const set = await capHdr('PUT', { modules: ['inventory', 'products'] }, SECRET);
  assert.equal(set.status, 200, JSON.stringify(set.data));
  assert.deepEqual([...set.data.cap].sort(), ['inventory', 'products']);

  // The cap shows up in the data head so the UI can grey out the rest.
  const head = await h.ok('GET', '/api/data');
  assert.deepEqual([...head.settings.moduleCap].sort(), ['inventory', 'products']);

  // A normal admin trying to enable a module outside the cap: it is dropped, only in-cap modules stick.
  const saved = await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'finance'] });
  // response echoes settings; fetch the effective modules
  const head2 = await h.ok('GET', '/api/data');
  assert.ok(head2.settings.modules.includes('inventory') && head2.settings.modules.includes('products'));
  assert.ok(!head2.settings.modules.includes('sales') && !head2.settings.modules.includes('finance'), '出界模块被挡下: ' + head2.settings.modules);

  // Enabling only capped-out modules fails outright (must keep at least one allowed module).
  const bad = await h.admin('PUT', '/api/settings', { modules: ['sales', 'finance'] });
  assert.equal(bad.status, 400, JSON.stringify(bad.data));

  // Lifting the cap (empty list) restores full freedom.
  const lift = await capHdr('PUT', { modules: [] }, SECRET);
  assert.equal(lift.status, 200);
  assert.equal(lift.data.cap, null);
  const ok = await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'finance'] });
  const head3 = await h.ok('GET', '/api/data');
  assert.ok(head3.settings.modules.includes('sales') && head3.settings.modules.includes('finance'), '取消限制后可自由启用');
});

test('module cap: without a portal secret the endpoint is closed (standalone server)', async t => {
  const h = await start('server');  // no XERP_PORTAL_SECRET
  t.after(() => h.close());
  const r = await fetch(h.base + '/api/module-cap', { method: 'GET' });
  assert.equal(r.status, 403);
});
