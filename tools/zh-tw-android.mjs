// Traditional Chinese (Taiwan) for the Android apps, applied at build time (fork addition, see AGENTS.md).
// The Java sources stay as upstream wrote them (Simplified), so syncing upstream does not conflict; the
// build converts the Chinese inside string literals and res/values XML with a committed catalog.
//
//   node tools/zh-tw-android.mjs gen <OpenCC/data/dictionary>   regenerate tools/android-zh-TW.json
//   node tools/zh-tw-android.mjs apply <srcDir> <outDir> [resDir]  build step: converted copy of srcDir, res in place
//   node tools/zh-tw-android.mjs check                         list Chinese text without a catalog entry
//
// KEEP: literals compared with data that comes from the server (stored in Simplified there), which must
// stay as they are, e.g. "盘点中".equals(doc.status).
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const CATALOG = path.join(ROOT, 'tools', 'android-zh-TW.json');
export const KEEP = new Set(['盘点中', '在库', '示例']);
const APPS = ['android', 'android-scanner', 'android-mobile'];
const HAN = /[一-鿿]+/g;
const LITERAL = /"((?:[^"\\\n]|\\.)*)"/g;

const walk = (dir, ext, out = []) => {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f, ext, out); else if (f.endsWith(ext)) out.push(f);
  }
  return out;
};
const resXml = res => fs.existsSync(res) ? fs.readdirSync(res).filter(d => d.startsWith('values')).flatMap(d => walk(path.join(res, d), '.xml')) : [];

// Every Han run that the build would convert, per file kind.
function runsIn(text, kind) {
  const runs = [];
  if (kind === 'java') {
    for (const line of text.split('\n')) {
      const code = line.replace(/^\s*(\/\/|\*|\/\*).*$/, '');
      for (const m of code.matchAll(LITERAL)) if (!KEEP.has(m[1])) for (const r of m[1].matchAll(HAN)) runs.push(r[0]);
    }
  } else for (const r of text.replace(/<!--[\s\S]*?-->/g, '').matchAll(HAN)) runs.push(r[0]);
  return runs;
}
function sources() {
  const out = [];
  for (const app of APPS) {
    for (const f of walk(path.join(ROOT, app, 'src'), '.java')) out.push([f, 'java']);
    for (const f of resXml(path.join(ROOT, app, 'res'))) out.push([f, 'xml']);
  }
  return out;
}
const loadCatalog = () => JSON.parse(fs.readFileSync(CATALOG, 'utf8'));

export function convertJava(text, cat) {
  return text.split('\n').map(line => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return line;
    return line.replace(LITERAL, (m, body) => KEEP.has(body) ? m : '"' + body.replace(HAN, r => cat[r] ?? r) + '"');
  }).join('\n');
}
export const convertXml = (text, cat) => text.replace(HAN, r => cat[r] ?? r);

export function missing(cat = loadCatalog()) {
  const miss = new Set();
  for (const [f, kind] of sources()) for (const r of runsIn(fs.readFileSync(f, 'utf8'), kind)) if (!Object.hasOwn(cat, r)) miss.add(r);
  return [...miss];
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === 'gen') {
    const dict = args[0]; if (!dict) throw new Error('usage: gen <OpenCC/data/dictionary>');
    const { makeConverter } = await import('./zh-tw-convert.mjs');
    const { convert } = makeConverter(dict);
    const runs = new Set();
    for (const [f, kind] of sources()) for (const r of runsIn(fs.readFileSync(f, 'utf8'), kind)) runs.add(r);
    const cat = Object.fromEntries([...runs].sort().map(r => [r, convert(r)]));
    fs.writeFileSync(CATALOG, JSON.stringify(cat, null, 1) + '\n');
    console.log('Wrote ' + Object.keys(cat).length + ' entries to ' + path.relative(ROOT, CATALOG));
  } else if (cmd === 'apply') {
    const [src, out, res] = args; if (!src || !out) throw new Error('usage: apply <srcDir> <outDir> [resDir]');
    const cat = loadCatalog(); let n = 0;
    for (const f of walk(src, '.java')) {
      const dst = path.join(out, path.relative(src, f));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, convertJava(fs.readFileSync(f, 'utf8'), cat)); n++;
    }
    for (const f of res ? resXml(res) : []) fs.writeFileSync(f, convertXml(fs.readFileSync(f, 'utf8'), cat));
    console.log('Traditional Chinese: ' + n + ' Java files' + (res ? ' and res/values' : ''));
  } else if (cmd === 'check') {
    const m = missing();
    if (m.length) { console.error('Missing catalog entries (run gen): ' + m.join(' ')); process.exit(1); }
    console.log('android-zh-TW.json covers every string');
  } else throw new Error('usage: gen | apply | check');
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main().catch(e => { console.error(e.message); process.exit(1); });
