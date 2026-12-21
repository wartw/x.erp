// Fork: with --data-locale zh-TW (this fork's builds) the names the system writes itself are Traditional,
// and an existing install renames its untouched Simplified defaults once, after a backup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const S = { admin: '管理员', wh: '主仓库', bank: '银行账户', alipay: '支付宝', whMgr: '仓库主管', unit: '个' };
const T = { admin: '管理員', wh: '主倉庫', bank: '銀行帳戶', alipay: '支付寶', whMgr: '倉庫主管', unit: '個' };

test('a new zh-TW install writes Traditional system names', async t => {
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start('server', { env: { XERP_DATA_LOCALE: 'zh-TW' } }); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  const d = await h.ok('GET', '/api/data');
  assert.equal(d.user.name, T.admin);
  assert.ok(d.data.warehouses.some(w => w.name === T.wh));
  // Fork: Taiwan default fund accounts are 銀行帳戶 / 現金 / 信用卡 — no Alipay/WeChat
  assert.ok(d.data.accounts.some(a => a.name === T.bank) && d.data.accounts.some(a => a.name === '信用卡'));
  assert.ok(!d.data.accounts.some(a => a.name === T.alipay || a.name === '微信'), 'no China wallets in zh-TW defaults');
  const roles = await h.ok('GET', '/api/roles');
  assert.ok((roles.roles || roles).some(r => r.name === T.whMgr));
  const SIMPLIFIED = /[\u4ed3\u5e93\u5458\u5f00\u53e3\u52a1\u8d27\u76d8\u4e13\u4f1a\u8ba1\u8bfb\u8be2\u9500\u4e1a]/;  // common Simplified-only characters
  assert.deepEqual((roles.roles || roles).filter(r => SIMPLIFIED.test(r.name)).map(r => r.name), [], 'no Simplified built-in role names');
  const p = await h.ok('POST', '/api/products', { sku: 'U-1', name: 'x', stock: 0, cost: 1, price: 2 });
  assert.equal(p.unit, T.unit, 'default unit');
  for (const name of [S.admin, T.admin]) assert.equal((await h.admin('POST', '/api/roles', { name, perms: ['inv.view'] })).status, 400, 'both forms of the reserved role name are refused');
});

test('an existing install renames untouched defaults once, keeps user names, backs up first', async t => {
  const { start } = await import('./helpers/open-api.mjs');
  let h = await start();
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  let d = await h.ok('GET', '/api/data');
  assert.equal(d.user.name, S.admin);
  const acct = d.data.accounts.find(a => a.name === S.bank).id;
  const f = await h.ok('POST', '/api/finance', { type: 'expense', category: '办公费', amount: 10, account: acct, date: '2026-12-01' });
  const c = await h.ok('POST', '/api/customers', { name: S.admin + '客户' });
  const dir = h.dir; await h.close(false);
  h = await start('server', { dir, env: { XERP_DATA_LOCALE: 'zh-TW' } }); t.after(() => h.close());
  d = await h.ok('GET', '/api/data');
  assert.equal(d.user.name, T.admin);
  assert.ok(d.data.warehouses.some(w => w.name === T.wh));
  assert.equal(d.data.accounts.find(a => a.id === acct).name, T.bank);
  assert.equal(d.data.customers.find(x => x.id === c.id).name, S.admin + '客户', 'text that only contains the word is not touched');
  assert.ok(d.data.finance.some(x => x.id === f.id));
  assert.ok(fs.readdirSync(path.join(dir, 'backups')).some(n => /^pre-data-locale-\d+\.db$/.test(n)), 'backup kept');
});
