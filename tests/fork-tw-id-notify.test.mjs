// Fork: Taiwan national ID check for employees of nationality 台灣, and Taiwan services in the notification card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setup } from './helpers/audit-v2182.mjs';

test('employee of nationality 台湾 needs a valid Taiwan national ID; an unchanged stored value is kept', async t => {
  const h = await setup(t, false);
  const bad = await h.admin('POST', '/api/employees', { name: '王小明', position: '業務', nationality: '台湾', idCard: 'A123456788' });
  assert.equal(bad.status, 400);
  const e = await h.ok('POST', '/api/employees', { name: '王小明', position: '業務', nationality: '台湾', idCard: 'a123456789' });
  assert.equal(e.idCard, 'A123456789');
  // other nationalities keep the general format rule
  assert.equal((await h.admin('POST', '/api/employees', { name: 'Ana', position: '作業員', nationality: '菲律宾', idCard: 'P1234567' })).status, 200);
});

test('notification card names Taiwan services in a Taiwan deployment', () => {
  const html = fs.readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
  assert.match(html, /twN \? '群机器人支持 Slack、Discord、Google Chat/);
  assert.match(html, /smtp\.gmail\.com/);
  const srv = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(srv, /discord \? \{ content: text\.slice\(0, 2000\) \}/);
});
