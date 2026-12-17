// Fork: the Spanish catalog (added upstream in 2.22) also covers the interface text this fork adds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('every Chinese text in src has a Spanish entry', () => {
  const es = JSON.parse(fs.readFileSync(new URL('../src/vendor/i18n-es.json', import.meta.url), 'utf8'));
  const dir = new URL('../src/', import.meta.url), missing = new Set();
  for (const f of ['index.html', ...fs.readdirSync(dir).filter(f => f.endsWith('.js'))])
    for (const m of fs.readFileSync(new URL(f, dir), 'utf8').matchAll(/[\u4e00-\u9fff]+/g)) if (!Object.hasOwn(es, m[0])) missing.add(m[0]);
  assert.deepEqual([...missing], [], 'add these to src/vendor/i18n-es.json');
});
