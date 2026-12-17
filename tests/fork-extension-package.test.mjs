// Fork: the browser extension ships in every install package and can be downloaded from Settings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
const ZIP = createRequire(import.meta.url)('../src/zip-lite.js');
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');

// Reads a zip produced by zip-lite (central directory) back into { name: Buffer }.
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])), n = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16); const out = {};
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28), off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8'), lnlen = buf.readUInt16LE(off + 26), data = buf.subarray(off + 30 + lnlen, off + 30 + lnlen + csize);
    const raw = method === 8 ? zlib.inflateRawSync(data) : data;
    assert.equal(ZIP.crc32(raw), crc, name + ' crc');
    out[name] = raw; p += 46 + nlen;
  }
  return out;
}

test('zip-lite writes a valid archive of the extension folder', () => {
  const files = unzip(ZIP.zipDir(ZIP.extensionDir(new URL('../src', import.meta.url).pathname)));
  assert.ok(files['xerp-order-importer/manifest.json']);
  assert.equal(JSON.parse(files['xerp-order-importer/manifest.json']).manifest_version, 3);
  assert.equal(files['xerp-order-importer/popup.js'].toString(), read('extensions/xerp-order-importer/popup.js'));
});

test('every install package carries the extension; the Release gets the zip', () => {
  assert.match(read('Dockerfile'), /COPY extensions \.\/extensions/);
  assert.match(read('.dockerignore'), /^!extensions\/$/m);
  for (const f of ['windows/build-windows.ps1', 'fnos/build-fnos.ps1']) assert.match(read(f), /Copy-Item \(Join-Path \$Root 'extensions'\)/, f);
  assert.match(read('.github/workflows/docker.yml'), /node tools\/pack-extension\.mjs "xerp-order-importer-\$VER\.zip"/);
});

test('Settings can download the extension (sales permission)', async t => {
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start(); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  const r = await fetch(h.base + '/api/plugin-extension.zip', { headers: { Authorization: 'Bearer ' + h.token } });
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'application/zip');
  assert.match(r.headers.get('content-disposition'), /xerp-order-importer-[\d.]+\.zip/);
  const files = unzip(Buffer.from(await r.arrayBuffer()));
  assert.ok(files['xerp-order-importer/background.js']);
  assert.equal((await fetch(h.base + '/api/plugin-extension.zip')).status, 401, 'sign-in required');
});
