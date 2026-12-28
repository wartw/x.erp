// Fork: the package for one-click update (src/self-update.js), attached to the GitHub Release by CI:
//   node tools/pack-app.mjs <out.json.gz>
// It holds exactly what the Docker image copies into /app, so the Dockerfile stays the only list of program files.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const ROOT = process.env.XERP_PACK_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2];
if (!out) { console.error('usage: node tools/pack-app.mjs <out.json.gz>'); process.exit(1); }
const version = /const VERSION = '([\d.]+)'/.exec(fs.readFileSync(path.join(ROOT, 'src/server.js'), 'utf8'))[1];
const files = [];
const add = (abs, name) => {
  if (fs.statSync(abs).isDirectory()) { for (const n of fs.readdirSync(abs).sort()) add(path.join(abs, n), name + '/' + n); return; }
  const data = fs.readFileSync(abs);
  files.push({ path: name, sha256: crypto.createHash('sha256').update(data).digest('hex'), data: data.toString('base64') });
};
for (const m of fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8').matchAll(/^COPY (.+)$/gm)) for (const src of m[1].trim().split(/\s+/).slice(0, -1)) add(path.join(ROOT, src), path.basename(src));
fs.writeFileSync(out, zlib.gzipSync(JSON.stringify({ format: 1, version, minNode: '22.5.0', files }), { level: 9 }));
console.log(out, version, files.length + ' files', fs.statSync(out).size + ' bytes');
