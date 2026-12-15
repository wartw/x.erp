#!/usr/bin/env node
// Converts README.md to Traditional Chinese (Taiwan usage) with the same rules as the UI catalog,
// so README wording matches the zh-TW interface. Only Han characters change; code, URLs and
// paths are untouched. Re-run after an upstream sync brings Simplified text back:
//   node tools/readme-zh-tw.mjs <OpenCC/data/dictionary> [file ...]   (default: README.md)
import fs from 'node:fs';
import { makeConverter } from './zh-tw-convert.mjs';

const [dictDir, ...files] = process.argv.slice(2);
if (!dictDir) { console.error('Usage: node tools/readme-zh-tw.mjs <OpenCC/data/dictionary> [file ...]'); process.exit(2); }
const { convert } = makeConverter(dictDir);
const root = new URL('..', import.meta.url);
for (const f of files.length ? files : ['README.md']) {
  const url = new URL(f, root), before = fs.readFileSync(url, 'utf8');
  let changed = 0;
  const after = before.replace(/[\u4e00-\u9fff]+/g, run => { const out = convert(run); if (out !== run) changed++; return out; });
  fs.writeFileSync(url, after);
  console.log(`${f}: ${changed} Chinese runs converted`);
}
