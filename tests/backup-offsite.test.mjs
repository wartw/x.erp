// Fork addition: off-site backups (external folder / S3) and restore.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { start, root } from './helpers/open-api.mjs';
const require = createRequire(import.meta.url);
const B = require('../src/backup-offsite.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-off-'));

test('S3 Signature V4 matches the AWS documentation examples', () => {
  const cfg = { endpoint: 'https://s3.amazonaws.com', bucket: 'examplebucket', pathStyle: false, region: 'us-east-1',
    accessKey: 'AKIAIOSFODNN7EXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' };
  const at = new Date('2013-05-24T00:00:00Z'), empty = crypto.createHash('sha256').update('').digest('hex');
  const sig = q => /Signature=([0-9a-f]+)/.exec(B.s3Sign(cfg, 'GET', B.s3Target(cfg, '', q), empty, at).authorization)[1];
  assert.equal(sig({ lifecycle: '' }), 'fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543', 'GET ?lifecycle');
  assert.equal(sig({ 'max-keys': 2, prefix: 'J' }), '34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7', 'GET ?max-keys=2&prefix=J');
});

test('encryption: round trip, wrong passphrase and tampering are refused', async () => {
  const d = tmp(), src = path.join(d, 'a.db'), enc = path.join(d, 'a.xbk'), out = path.join(d, 'b.db');
  fs.writeFileSync(src, crypto.randomBytes(200000));
  await B.encryptFile(src, enc, 'correct horse battery');
  assert.ok(B.isEncrypted(enc));
  assert.equal(fs.readFileSync(enc).includes(fs.readFileSync(src).subarray(0, 64)), false, 'content is not readable');
  await B.decryptFile(enc, out, 'correct horse battery');
  assert.ok(fs.readFileSync(out).equals(fs.readFileSync(src)));
  await assert.rejects(B.decryptFile(enc, out, 'wrong passphrase!'), /密码错误或文件已损坏/);
  assert.equal(fs.existsSync(out), false, 'no partial output left');
  const bad = fs.readFileSync(enc); bad[bad.length >> 1] ^= 1; fs.writeFileSync(enc, bad);
  await assert.rejects(B.decryptFile(enc, out, 'correct horse battery'), /密码错误或文件已损坏/);
});

test('settings: S3 needs a passphrase; secrets are never shown', () => {
  assert.throws(() => B.normalize({ s3: { enabled: true, endpoint: 'https://s3.example.com', bucket: 'b', accessKey: 'a', secretKey: 's' } }), /必须加密/);
  assert.throws(() => B.normalize({ ext: { enabled: true, dir: 'relative/dir' } }), /绝对路径/);
  assert.throws(() => B.normalize({ passphrase: 'short' }), /至少 8/);
  const c = B.normalize({ passphrase: 'long enough pass', s3: { enabled: true, endpoint: 'https://s3.example.com', bucket: 'b', accessKey: 'a', secretKey: 'TOPSECRET', prefix: 'p' } });
  assert.equal(c.s3.prefix, 'p/');
  const kept = B.normalize({ s3: { secretKey: '' } }, c);
  assert.equal(kept.s3.secretKey, 'TOPSECRET', 'empty secret keeps the saved one');
  assert.equal(kept.passphrase, 'long enough pass');
  const pub = JSON.stringify(B.publicView(c));
  assert.doesNotMatch(pub, /TOPSECRET|long enough pass/);
});

// Minimal in-memory S3: PUT / GET / DELETE objects and ListObjectsV2, path-style, signature checked.
function fakeS3(cfg) {
  const store = new Map();
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const amz = req.headers['x-amz-date'], when = new Date(amz.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
      const key = decodeURIComponent(u.pathname.replace(/^\/[^/]+\/?/, ''));
      const query = Object.fromEntries(u.searchParams);
      const expect = B.s3Sign(cfg, req.method, B.s3Target(cfg, key, query), req.headers['x-amz-content-sha256'], when).authorization;
      if (req.headers.authorization !== expect) { res.writeHead(403); return res.end('<Error><Code>SignatureDoesNotMatch</Code></Error>'); }
      if (req.method === 'PUT') { store.set(key, Buffer.concat(chunks)); res.writeHead(200); return res.end(); }
      if (req.method === 'DELETE') { store.delete(key); res.writeHead(204); return res.end(); }
      if (req.method === 'GET' && !key) {
        const items = [...store].filter(([k]) => k.startsWith(query.prefix || ''));
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        return res.end('<ListBucketResult>' + items.map(([k, v]) => `<Contents><Key>${k.replace(/&/g, '&amp;')}</Key><LastModified>2026-12-15T00:00:00.000Z</LastModified><Size>${v.length}</Size></Contents>`).join('') + '<IsTruncated>false</IsTruncated></ListBucketResult>');
      }
      if (req.method === 'GET' && store.has(key)) { res.writeHead(200); return res.end(store.get(key)); }
      res.writeHead(404); res.end('<Error><Code>NoSuchKey</Code></Error>');
    });
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, store, endpoint: 'http://127.0.0.1:' + server.address().port })));
}

test('server: back up to folder and S3, list, keep only recent ones, restore from both', async t => {
  const extDir = tmp();
  const s3cfg = { bucket: 'erp', region: 'us-east-1', accessKey: 'AK', secretKey: 'SK-very-secret', pathStyle: true };
  const s3 = await fakeS3(s3cfg); s3cfg.endpoint = s3.endpoint; t.after(() => s3.server.close());
  const h = await start('server', { env: { XERP_BACKUP_DIR: extDir } }); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  const before = await h.ok('POST', '/api/customers', { name: '備份前的客戶' });

  const view0 = await h.ok('GET', '/api/offsite-backups/config');
  assert.equal(view0.defaultExtDir, extDir, 'XERP_BACKUP_DIR is the default folder');
  const bad = await h.admin('PUT', '/api/offsite-backups/config', { s3: { enabled: true, ...s3cfg } });
  assert.equal(bad.status, 400, 'S3 without a passphrase is refused');
  const wrong = await h.admin('POST', '/api/offsite-backups/test-s3', { s3: { ...s3cfg, secretKey: 'wrong' } });
  assert.equal(wrong.status, 502, 'bad credentials are reported');
  await h.ok('POST', '/api/offsite-backups/test-s3', { s3: s3cfg });
  const saved = await h.ok('PUT', '/api/offsite-backups/config', { passphrase: 'backup pass 123', hour: 0, ext: { enabled: true, dir: extDir, keepDays: 30 }, s3: { enabled: true, ...s3cfg, prefix: 'shop-a', keepDays: 30 } });
  assert.doesNotMatch(JSON.stringify(saved), /SK-very-secret|backup pass 123/, 'secrets are not sent back');
  assert.equal(saved.s3.secretKeySet, true); assert.equal(saved.passphraseSet, true);

  // Old copies from earlier runs and unrelated files.
  fs.writeFileSync(path.join(extDir, 'erp-20200101-000000.xbk'), 'old'); fs.writeFileSync(path.join(extDir, 'notes.txt'), 'keep me');
  s3.store.set('shop-a/erp-20200101-000000.xbk', Buffer.from('old')); s3.store.set('shop-a/other.bin', Buffer.from('keep'));

  const run = await h.ok('POST', '/api/offsite-backups/run', {});
  assert.equal(run.ext.ok, true, JSON.stringify(run)); assert.equal(run.s3.ok, true, JSON.stringify(run));
  const name = run.s3.name;
  assert.match(name, /^erp-\d{8}-\d{6}\.xbk$/);
  assert.ok(fs.existsSync(path.join(extDir, name)) && s3.store.has('shop-a/' + name));
  assert.ok(B.isEncrypted(path.join(extDir, name)), 'folder copy is encrypted when a passphrase is set');
  assert.equal(fs.existsSync(path.join(extDir, 'erp-20200101-000000.xbk')), false, 'expired folder copy removed');
  assert.ok(fs.existsSync(path.join(extDir, 'notes.txt')), 'unrelated files are never touched');
  assert.equal(s3.store.has('shop-a/erp-20200101-000000.xbk'), false, 'expired S3 copy removed');
  assert.ok(s3.store.has('shop-a/other.bin'));

  const lists = await h.ok('GET', '/api/offsite-backups');
  assert.deepEqual(lists.ext.map(f => f.name), [name]);
  assert.deepEqual(lists.s3.map(f => f.name), [name]);
  const st = await h.ok('GET', '/api/offsite-backups/config');
  assert.equal(st.status.s3.ok, true); assert.equal(st.status.ext.ok, true);

  // Restore from S3: a customer added after the backup disappears.
  const after = await h.ok('POST', '/api/customers', { name: '備份後的客戶' });
  const noConfirm = await h.admin('POST', '/api/offsite-backups/restore', { source: 's3', name });
  assert.equal(noConfirm.status, 400, 'typing the file name is required');
  const traversal = await h.admin('POST', '/api/offsite-backups/restore', { source: 'ext', name: '../erp.db', confirm: '../erp.db' });
  assert.equal(traversal.status, 404);
  const wrongPass = await h.admin('POST', '/api/offsite-backups/restore', { source: 's3', name, confirm: name, passphrase: 'not the pass' });
  assert.equal(wrongPass.status, 400);
  const r = await h.ok('POST', '/api/offsite-backups/restore', { source: 's3', name, confirm: name });
  assert.ok(r.preBackup && fs.existsSync(r.preBackup), 'a snapshot of the current data is taken first');
  h.token = (await h.ok('POST', '/api/login', { username: 'admin', password: 'open-test-123', company: 'default' }, null)).token;
  let data = (await h.ok('GET', '/api/data')).data;
  assert.ok(data.customers.some(c => c.id === before.id));
  assert.ok(!data.customers.some(c => c.id === after.id), 'restored to the backup');
  const kept = await h.ok('GET', '/api/offsite-backups/config');
  assert.equal(kept.s3.enabled, true, 'off-site settings survive a restore');

  // Restore from the folder copy works the same way.
  await h.ok('POST', '/api/customers', { name: '又一個' });
  await h.ok('POST', '/api/offsite-backups/restore', { source: 'ext', name, confirm: name });
  h.token = (await h.ok('POST', '/api/login', { username: 'admin', password: 'open-test-123', company: 'default' }, null)).token;
  data = (await h.ok('GET', '/api/data')).data;
  assert.ok(!data.customers.some(c => c.name === '又一個'));
});

test('off-site routes are admin only', async t => {
  const h = await start(); t.after(() => h.close());
  const role = await h.ok('POST', '/api/roles', { name: '一般', perms: ['inv.view'] });
  await h.ok('POST', '/api/users', { username: 'u1', name: 'u1', password: 'u1-pass-123', roleId: role.id });
  const tok = (await h.ok('POST', '/api/login', { username: 'u1', password: 'u1-pass-123', company: 'default' }, null)).token;
  for (const [m, u] of [['GET', '/api/offsite-backups/config'], ['PUT', '/api/offsite-backups/config'], ['GET', '/api/offsite-backups'], ['POST', '/api/offsite-backups/run'], ['POST', '/api/offsite-backups/restore'], ['POST', '/api/offsite-backups/test-s3']])
    assert.equal((await h.admin(m, u, m === 'GET' ? undefined : {}, tok)).status, 403, m + ' ' + u);
});

test('every server module is shipped by Docker, Windows and fnOS builds', () => {
  const mods = new Set();
  for (const f of ['server.js', 'portal.js']) for (const m of fs.readFileSync(path.join(root, 'src', f), 'utf8').matchAll(/require\(\s*'\.\/([\w-]+)(?:\.js)?'\s*\)/g)) mods.add(m[1] + '.js');
  assert.ok(mods.has('backup-offsite.js'));
  for (const f of ['Dockerfile', 'windows/build-windows.ps1', 'fnos/build-fnos.ps1']) {
    const txt = fs.readFileSync(path.join(root, f), 'utf8');
    for (const m of mods) assert.ok(txt.includes('src/' + m) || txt.includes('src\\' + m), f + ' ships ' + m);
  }
  const ignore = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8');
  for (const m of mods) assert.ok(ignore.includes('!src/' + m), '.dockerignore lets ' + m + ' into the image');
  const compose = fs.readFileSync(path.join(root, 'docker-compose.yml'), 'utf8');
  assert.match(compose, /:\/backup/, 'compose mounts the external backup folder');
  assert.match(fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8'), /XERP_BACKUP_DIR=\/backup/);
});

test('tools/backup-decrypt.mjs restores a plain database offline', async () => {
  const { spawnSync } = await import('node:child_process');
  const d = tmp(), src = path.join(d, 'a.db'), enc = path.join(d, 'erp-20261215-020000.xbk'), out = path.join(d, 'out.db');
  fs.writeFileSync(src, 'SQLite format 3\u0000' + 'x'.repeat(5000));
  await B.encryptFile(src, enc, 'offline pass 1');
  const run = (pass, o) => spawnSync(process.execPath, [path.join(root, 'tools/backup-decrypt.mjs'), enc, o], { env: { ...process.env, XERP_BACKUP_PASSPHRASE: pass }, encoding: 'utf8' });
  assert.equal(run('nope nope', out).status, 1);
  const ok = run('offline pass 1', out);
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(fs.readFileSync(out).equals(fs.readFileSync(src)));
  assert.equal(run('offline pass 1', out).status, 2, 'never overwrites an existing file');
});
