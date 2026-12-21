// Fork (req 13): the archive UI must offer the years that actually hold archivable data,
// not a fixed guessed list. The server reports them in GET /api/archive -> archivableYears.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { start } from './helpers/open-api.mjs';

const doc = (col, o) => [col, o.id, JSON.stringify(o)];

test('overview.archivableYears reflects real document years before keepFrom', async t => {
  const h = await start(); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  const cur = new Date().getFullYear();
  const rows = [
    // archivable (older than the previous year): 2019 and 2021
    doc('finance', { id: 'y19', date: '2019-05-01', type: 'expense', category: '办公费', amount: 5, account: 'A' }),
    doc('finance', { id: 'y21', date: '2021-05-01', type: 'expense', category: '办公费', amount: 5, account: 'A' }),
    doc('finance', { id: 'y21b', date: '2021-08-01', type: 'expense', category: '办公费', amount: 5, account: 'A' }),
    // not archivable: current year and the previous year stay in the main DB
    doc('finance', { id: 'yprev', date: (cur - 1) + '-05-01', type: 'expense', category: '办公费', amount: 5, account: 'A' }),
    doc('finance', { id: 'ycur', date: cur + '-05-01', type: 'expense', category: '办公费', amount: 5, account: 'A' }),
  ];
  const ext = new DatabaseSync(path.join(h.dir, 'erp.db')); ext.exec('PRAGMA busy_timeout=5000');
  const ins = ext.prepare('INSERT INTO docs (col,id,data,updated_at) VALUES (?,?,?,?)');
  for (const r of rows) ins.run(...r, '2019-01-01'); ext.close();

  const o = (await h.admin('GET', '/api/archive')).data;
  assert.ok(Array.isArray(o.archivableYears), 'archivableYears is an array');
  assert.deepEqual(o.archivableYears, ['2021', '2019'], 'distinct archivable years, newest first, no fixed/future years');
  assert.ok(!o.archivableYears.includes(String(cur)) && !o.archivableYears.includes(String(cur - 1)), 'kept years excluded');
});

test('no archivable data: archivableYears is empty', async t => {
  const h = await start(); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  const o = (await h.admin('GET', '/api/archive')).data;
  assert.ok(Array.isArray(o.archivableYears));
  assert.deepEqual(o.archivableYears, []);
});
