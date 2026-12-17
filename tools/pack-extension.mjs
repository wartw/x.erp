// Fork: zip the browser extension for the GitHub Release (CI): node tools/pack-extension.mjs <out.zip>
import fs from 'node:fs';
import { createRequire } from 'node:module';
const { zipDir, extensionDir } = createRequire(import.meta.url)('../src/zip-lite.js');
const out = process.argv[2];
if (!out) { console.error('usage: node tools/pack-extension.mjs <out.zip>'); process.exit(1); }
const dir = extensionDir(new URL('../src', import.meta.url).pathname);
if (!dir) { console.error('extensions/xerp-order-importer not found'); process.exit(1); }
fs.writeFileSync(out, zipDir(dir));
console.log(out, fs.statSync(out).size, 'bytes');
