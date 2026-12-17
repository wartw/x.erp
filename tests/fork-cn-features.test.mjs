// Fork: features only used in mainland China can be switched off (off by default with --data-locale zh-TW).
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('Taiwan builds start with mainland-only features off; admins can switch them on', async t => {
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start('server', { env: { XERP_DATA_LOCALE: 'zh-TW' } }); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  assert.equal((await h.ok('GET', '/api/data')).settings.cnFeatures, false);
  for (const [m, u] of [['GET', '/api/plugin-tokens'], ['POST', '/api/ship/eorder'], ['PUT', '/api/settings/kdn'], ['GET', '/api/plugin-extension.zip'], ['POST', '/api/ecommerce/plugin-import']])
    assert.equal((await h.admin(m, u, m === 'GET' ? undefined : {})).status, 403, m + ' ' + u);
  await h.ok('PUT', '/api/settings', { cnFeatures: true });
  assert.equal((await h.ok('GET', '/api/data')).settings.cnFeatures, true);
  assert.equal((await h.admin('GET', '/api/plugin-tokens')).status, 200);
});

test('without the Taiwan data locale they stay on (upstream behaviour)', async t => {
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start(); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  assert.equal((await h.ok('GET', '/api/data')).settings.cnFeatures, true);
  assert.equal((await h.admin('GET', '/api/plugin-tokens')).status, 200);
});
