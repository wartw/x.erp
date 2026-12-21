// Fork (req 16): destructive data operations force a full backup and require a reason first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { start } from './helpers/open-api.mjs';

const backups = dir => { const b = path.join(dir, 'backups'); return fs.existsSync(b) ? fs.readdirSync(b) : []; };

test('reset-demo: always backs up first and records the reason', async t => {
  const h = await start(); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  const r = await h.admin('POST', '/api/reset-demo', { reason: '恢复演示环境' });
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.match(r.data.backup || '', /^pre-reset-demo-\d+\.db$/);
  assert.ok(backups(h.dir).includes(r.data.backup), 'backup file written before reset');
  const log = (await h.admin('GET', '/api/destructive-log')).data;
  assert.equal(log[0].action, 'reset-demo');
  assert.equal(log[0].reason, '恢复演示环境');
  assert.equal(log[0].backup, r.data.backup);
  // Fork (req 16): a reason is now required on the API too — a missing reason is refused and nothing runs.
  const before = backups(h.dir).length;
  const noReason = await h.admin('POST', '/api/reset-demo', {});
  assert.equal(noReason.status, 400, 'reset-demo without a reason is refused');
  assert.equal(backups(h.dir).length, before, 'no backup taken when the reason is missing');
});

test('clear: still needs the password; always backs up before clearing', async t => {
  const h = await start(); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  // wrong password -> refused, no backup taken
  const before = backups(h.dir).length;
  const badPw = await h.admin('POST', '/api/clear', { reason: '清理测试', password: 'wrong' });
  assert.equal(badPw.status, 400);
  assert.equal(backups(h.dir).length, before, 'no backup taken when the password is wrong');
  // correct password -> clears, with a pre-clear backup, reason recorded
  const ok = await h.admin('POST', '/api/clear', { password: 'open-test-123', reason: '正式启用前清除测试数据' });
  assert.equal(ok.status, 200, JSON.stringify(ok));
  assert.match(ok.data.backup || '', /^pre-clear-\d+\.db$/);
  assert.ok(backups(h.dir).includes(ok.data.backup));
  const log = (await h.admin('GET', '/api/destructive-log')).data;
  assert.equal(log[0].action, 'clear');
  assert.equal(log[0].reason, '正式启用前清除测试数据');
});
