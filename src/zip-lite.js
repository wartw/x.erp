'use strict';
// Fork (see AGENTS.md): a minimal ZIP writer (deflate, Node built-ins only) used to hand out the browser
// extension that ships with the install packages (extensions/xerp-order-importer), both from the server
// ("download extension" in Settings) and as a GitHub Release asset (tools/pack-extension.mjs).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CRC_TABLE = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let c = -1; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
// DOS date/time of a fixed moment, so the same files always give the same archive.
const DOS_TIME = 0, DOS_DATE = ((2024 - 1980) << 9) | (1 << 5) | 1;

// entries: [{ name: 'dir/file.js', data: Buffer }] -> Buffer of a .zip file
function zip(entries) {
  const locals = [], centrals = []; let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name.replace(/\\/g, '/'), 'utf8'), data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    const packed = zlib.deflateRawSync(data, { level: 9 }), useDeflate = packed.length < data.length, body = useDeflate ? packed : data, crc = crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(useDeflate ? 8 : 0, 8);
    h.writeUInt16LE(DOS_TIME, 10); h.writeUInt16LE(DOS_DATE, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(useDeflate ? 8 : 0, 10);
    c.writeUInt16LE(DOS_TIME, 12); c.writeUInt16LE(DOS_DATE, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    locals.push(h, name, body); centrals.push(c, name);
    offset += h.length + name.length + body.length;
  }
  const central = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}
// Zip a folder; names inside start with `prefix/` (the folder Chrome's "Load unpacked" points at).
function zipDir(dir, prefix = path.basename(dir)) {
  const entries = [];
  const walk = (d, rel) => {
    for (const n of fs.readdirSync(d).sort()) {
      const f = path.join(d, n), s = fs.lstatSync(f);
      if (s.isSymbolicLink()) continue;
      if (s.isDirectory()) walk(f, rel + n + '/');
      else if (s.isFile()) entries.push({ name: prefix + '/' + rel + n, data: fs.readFileSync(f) });
    }
  };
  walk(dir, '');
  return zip(entries);
}
// Where the extension folder is: next to server.js in the install packages, ../extensions in the repository.
function extensionDir(baseDir, name = 'xerp-order-importer') {
  for (const d of [path.join(baseDir, 'extensions', name), path.join(baseDir, '..', 'extensions', name)])
    if (fs.existsSync(path.join(d, 'manifest.json'))) return d;
  return null;
}
module.exports = { zip, zipDir, crc32, extensionDir };
