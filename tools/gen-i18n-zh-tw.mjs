#!/usr/bin/env node
/*
 * Generates src/vendor/i18n-zh-TW.json (Simplified source text -> Traditional Chinese, Taiwan usage).
 *
 *   node tools/gen-i18n-zh-tw.mjs <path-to-OpenCC/data/dictionary>
 *
 * The catalog is built from every Chinese fragment in src/ (the same fragments the
 * English catalog must cover), so re-running it after an upstream update picks up new
 * UI text automatically. Conversion follows OpenCC s2twp (phrases first, then Taiwan
 * phrases and variants) plus the ERP terminology overrides in tools/zh-tw-convert.mjs.
 * OpenCC dictionaries: https://github.com/BYVoid/OpenCC (Apache-2.0).
 */
import fs from 'node:fs';
import path from 'node:path';

const dictDir = process.argv[2];
if (!dictDir || !fs.existsSync(path.join(dictDir, 'STPhrases.txt'))) {
  console.error('Usage: node tools/gen-i18n-zh-tw.mjs <OpenCC/data/dictionary>');
  process.exit(2);
}
const root = new URL('..', import.meta.url);
const out = new URL('src/vendor/i18n-zh-TW.json', root);

import { makeConverter } from './zh-tw-convert.mjs';
const { convert, stChars, stMap, overrideKeys } = makeConverter(dictDir);

// Every Chinese fragment shipped in src/, plus the English catalog keys.
const src = new URL('src/', root);
const keys = new Set(Object.keys(JSON.parse(fs.readFileSync(new URL('vendor/i18n-en.json', src), 'utf8'))));
for (const file of ['index.html', ...fs.readdirSync(src).filter(f => f.endsWith('.js'))])
  for (const m of fs.readFileSync(new URL(file, src), 'utf8').matchAll(/[一-鿿]+/g)) keys.add(m[0]);
const corpus = [...keys].join('\n');

const catalog = {};
// Single characters and the phrases that occur in the app let the runtime convert
// text assembled at run time (longest match, no spaces between pieces).
for (const [k] of stChars) { const v = convert(k); if (v !== k) catalog[k] = v; }
for (const k of [...stMap.keys(), ...overrideKeys]) if ([...k].length > 1 && corpus.includes(k)) {
  const v = convert(k), charwise = [...k].map(c => catalog[c] ?? c).join('');
  if (v !== charwise) catalog[k] = v;
}
for (const k of [...keys].sort()) catalog[k] = convert(k);

fs.writeFileSync(out, JSON.stringify(catalog, null, 2) + '\n');
console.log(`Wrote ${Object.keys(catalog).length} entries to ${path.relative(process.cwd(), out.pathname)}`);
