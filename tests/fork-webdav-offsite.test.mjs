// Fork: WebDAV drives are a target of the encrypted off-site backup (upstream's plain-text WebDAV push is not
// kept). Covers the https rule, encrypted upload, listing (PROPFIND), retention, restore and the one-time move
// of upstream's settings.webdav into the off-site settings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
const B = createRequire(import.meta.url)('../src/backup-offsite.js');

function davServer(user = 'u1', pass = 'p1') {
  const store = new Map(), dirs = new Set(['/dav/']), log = [];
  const srv = http.createServer((req, res) => {
    const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
      log.push(req.method + ' ' + req.url);
      if (req.headers.authorization !== 'Basic ' + Buffer.from(user + ':' + pass).toString('base64')) { res.writeHead(401); return res.end(); }
      const p = decodeURI(req.url);
      if (req.method === 'MKCOL') { if (dirs.has(p)) { res.writeHead(405); return res.end(); } dirs.add(p); res.writeHead(201); return res.end(); }
      if (req.method === 'PUT') { store.set(p, Buffer.concat(chunks)); res.writeHead(201); return res.end(); }
      if (req.method === 'GET') { if (!store.has(p)) { res.writeHead(404); return res.end(); } res.writeHead(200); return res.end(store.get(p)); }
      if (req.method === 'DELETE') { const had = store.delete(p); res.writeHead(had ? 204 : 404); return res.end(); }
      if (req.method === 'PROPFIND') {
        if (!dirs.has(p)) { res.writeHead(404); return res.end(); }
        const items = [...store.keys()].filter(k => k.startsWith(p) && !k.slice(p.length).includes('/'));
        const body = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>${encodeURI(p)}</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>` +
          items.map(k => `<D:response><D:href>${encodeURI(k)}</D:href><D:propstat><D:prop><D:getcontentlength>${store.get(k).length}</D:getcontentlength><D:getlastmodified>Wed, 16 Dec 2026 01:00:00 GMT</D:getlastmodified><D:resourcetype/></D:prop></D:propstat></D:response>`).join('') + '</D:multistatus>';
        res.writeHead(207, { 'Content-Type': 'application/xml' }); return res.end(body);
      }
      res.writeHead(405); res.end();
    });
  });
  return { srv, store, log };
}

test('https rule: internet drives need https, plain http only for this machine or the LAN', () => {
  for (const ok of ['https://dav.jianguoyun.com/dav', 'http://192.168.1.10:5005/dav', 'http://10.0.0.2/dav', 'http://127.0.0.1:8080/dav', 'http://nas.local/dav']) assert.doesNotThrow(() => B.davCheckUrl(ok), ok);
  for (const bad of ['http://dav.example.com/dav', 'http://8.8.8.8/dav', 'ftp://nas.local/dav']) assert.throws(() => B.davCheckUrl(bad), bad);
  assert.throws(() => B.normalize({ webdav: { enabled: true, url: 'https://dav.example.com/dav' } }), /必须加密/, 'needs the backup passphrase');
  const v = B.publicView(B.normalize({ passphrase: 'backup pass 123', webdav: { enabled: true, url: 'https://dav.example.com/dav', username: 'a', password: 'secret' } }));
  assert.equal(v.webdav.password, ''); assert.equal(v.webdav.passwordSet, true);
});

test('server: encrypted backup to WebDAV, list, retention, restore; upstream settings moved once', async t => {
  const dav = davServer(); await new Promise(r => dav.srv.listen(0, '127.0.0.1', r)); t.after(() => dav.srv.close());
  const url = `http://127.0.0.1:${dav.srv.address().port}/dav`;
  dav.store.set('/dav/x-erp/erp-20200101-000000.xbk', Buffer.from('old')); dav.store.set('/dav/x-erp/notes.txt', Buffer.from('keep')); 
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start(); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  const before = await h.ok('POST', '/api/customers', { name: '備份前' });

  assert.equal((await h.admin('PUT', '/api/offsite-backups/config', { webdav: { enabled: true, url, username: 'u1', password: 'p1' } })).status, 400, 'passphrase required');
  assert.equal((await h.admin('POST', '/api/offsite-backups/test-webdav', { webdav: { url, username: 'u1', password: 'bad' } })).status, 502);
  await h.ok('POST', '/api/offsite-backups/test-webdav', { webdav: { url, username: 'u1', password: 'p1', folder: 'x-erp' } });
  const saved = await h.ok('PUT', '/api/offsite-backups/config', { passphrase: 'backup pass 123', webdav: { enabled: true, url, username: 'u1', password: 'p1', folder: 'x-erp', keepDays: 30 } });
  assert.equal(saved.webdav.password, ''); assert.equal(saved.webdav.passwordSet, true);

  const run = await h.ok('POST', '/api/offsite-backups/run', {});
  assert.equal(run.webdav.ok, true, JSON.stringify(run));
  const name = run.webdav.name; assert.match(name, /^erp-\d{8}-\d{6}\.xbk$/);
  const body = dav.store.get('/dav/x-erp/' + name);
  assert.ok(body && body.subarray(0, 8).toString() === 'XERPBAK1', 'uploaded encrypted');
  assert.ok(!body.includes(Buffer.from('備份前')), 'no plain business data on the drive');
  assert.equal(dav.store.has('/dav/x-erp/erp-20200101-000000.xbk'), false, 'expired copy removed');
  assert.ok(dav.store.has('/dav/x-erp/notes.txt'), 'unrelated files untouched');
  assert.deepEqual((await h.ok('GET', '/api/offsite-backups')).webdav.map(f => f.name), [name]);

  const after = await h.ok('POST', '/api/customers', { name: '備份後' });
  await h.ok('POST', '/api/offsite-backups/restore', { source: 'webdav', name, confirm: name });
  h.token = (await h.ok('POST', '/api/login', { username: 'admin', password: 'open-test-123', company: 'default' }, null)).token;
  const data = (await h.ok('GET', '/api/data')).data;
  assert.ok(data.customers.some(c => c.id === before.id)); assert.ok(!data.customers.some(c => c.id === after.id));

  // Upstream's plain-text routes are not kept.
  for (const [m, u] of [['PUT', '/api/settings/webdav'], ['GET', '/api/backup/webdav'], ['POST', '/api/backup/webdav/push'], ['POST', '/api/backup/webdav/test']])
    assert.equal((await h.admin(m, u, m === 'GET' ? undefined : {})).status, 404, m + ' ' + u);
});

test('upstream settings.webdav moves into the off-site backup at startup', async t => {
  const { start } = await import('./helpers/open-api.mjs');
  let h = await start();
  // Write upstream-style settings directly into the database, then restart.
  const dir = h.dir; await h.close(false);
  const Database = (await import('node:sqlite')).DatabaseSync;
  const fs = await import('node:fs'), path = await import('node:path');
  const file = fs.readdirSync(dir, { recursive: true }).map(String).find(f => /(^|\/)erp\.db$/.test(f));
  const sdb = new Database(path.join(dir, file));
  const row = sdb.prepare("SELECT value AS v FROM meta WHERE key = 'settings'").get();
  const settings = { ...JSON.parse(row.v), webdav: { url: 'https://dav.example.com/dav', username: 'u', password: 'pw', folder: 'bak', autoDaily: true, keepCount: 7 } };
  sdb.prepare("UPDATE meta SET value = ? WHERE key = 'settings'").run(JSON.stringify(settings)); sdb.close();
  h = await start('server', { dir }); t.after(() => h.close());
  const v = await h.ok('GET', '/api/offsite-backups/config');
  assert.equal(v.webdav.url, 'https://dav.example.com/dav'); assert.equal(v.webdav.folder, 'bak'); assert.equal(v.webdav.passwordSet, true);
  assert.equal(v.webdav.enabled, false, 'stays off until a passphrase is set');
});
