// Fork: x.erp is AGPL-3.0, so the UI credits both the original author (Zyc009234) and this fork (wartw),
// each linking to its own source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('the interface keeps the dual-author credit and both source links', () => {
  const html = fs.readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
  assert.match(html, /github\.com\/Zyc009234\/x\.erp/, 'original author source link');
  assert.match(html, /github\.com\/wartw\/x\.erp/, 'fork source link');
  assert.ok(html.includes('SOURCE_CREDIT') && /Zyc009234[\s\S]{0,80}wartw/.test(html), 'footer credits both');
  assert.match(html, /AGPL-3\.0/);
  assert.match(html, /function uxAbout\(/, 'about dialog');
});
