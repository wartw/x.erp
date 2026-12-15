// Fork: the default company is named 預設公司; an install upgraded from upstream is renamed once,
// unless the user renamed it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { start } from './helpers/open-api.mjs';
const UPSTREAM = '默认公司';

const setNames = (dir, registryName, settingsName) => {
  const reg = new DatabaseSync(path.join(dir, 'registry.db')); reg.exec('PRAGMA busy_timeout=5000');
  reg.prepare("UPDATE companies SET name = ? WHERE code = 'default'").run(registryName); reg.close();
  const db = new DatabaseSync(path.join(dir, 'erp.db')); db.exec('PRAGMA busy_timeout=5000');
  const s = JSON.parse(db.prepare("SELECT value FROM meta WHERE key = 'settings'").get().value); s.company = settingsName;
  db.prepare("UPDATE meta SET value = ? WHERE key = 'settings'").run(JSON.stringify(s)); db.close();
};

test('new install uses 預設公司; an upstream default name is migrated, a custom one is kept', async t => {
  let h = await start('portal');
  assert.equal((await h.ok('GET', '/api/data')).settings.company, '預設公司');
  const dir = h.dir; await h.close(false);

  setNames(dir, UPSTREAM, UPSTREAM);                       // as left by the upstream version
  h = await start('portal', { dir });
  assert.equal((await h.ok('GET', '/api/data')).settings.company, '預設公司', 'migrated');
  const list = await h.ok('GET', '/api/portal/companies');
  assert.equal((list.companies || list).find(c => c.code === 'default').name, '預設公司');
  await h.close(false);

  setNames(dir, UPSTREAM, '王記五金行');                    // user named the company in settings only
  h = await start('portal', { dir }); t.after(() => h.close());
  assert.equal((await h.ok('GET', '/api/data')).settings.company, '王記五金行', 'a name the user set is kept');
});
