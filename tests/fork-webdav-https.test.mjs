// Fork: upstream's WebDAV backup sends the whole database and the password in one request, so plain
// http is only accepted for this machine or a private LAN address.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('WebDAV over the internet must use https; http only for loopback / LAN', async t => {
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start(); t.after(() => h.close());
  const put = url => h.admin('PUT', '/api/settings/webdav', { url, username: 'u', password: 'p' });
  assert.equal((await put('http://dav.example.com/dav')).status, 400);
  assert.equal((await put('http://8.8.8.8/dav')).status, 400);
  for (const ok of ['https://dav.jianguoyun.com/dav', 'http://192.168.1.10:5005/dav', 'http://10.0.0.2/dav', 'http://127.0.0.1:8080/dav', 'http://nas.local/dav'])
    assert.equal((await put(ok)).status, 200, ok);
});
