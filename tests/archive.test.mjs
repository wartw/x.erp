// Fork addition: year / quarter archiving of settled history.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { start } from './helpers/open-api.mjs';

const doc = (col, o) => [col, o.id, JSON.stringify(o)];
// Same formula as acctBal (index.html) / acctBalance (server.js), CNY only.
const balance = (data, id) => {
  const a = data.accounts.find(x => x.id === id);
  return Math.round(((a.opening || 0) + data.finance.filter(f => f.account === id && !f.nonCash && f.category !== '固定资产折旧').reduce((s, f) => s + (f.type === 'income' ? f.amount : -f.amount), 0)
    + data.acctTransfers.filter(t => t.to === id).reduce((s, t) => s + t.amount, 0) - data.acctTransfers.filter(t => t.from === id).reduce((s, t) => s + t.amount, 0)
    + Object.values(a.archiveCarry || {}).reduce((s, v) => s + v, 0)) * 100) / 100;
};

test('archive: only settled, unreferenced history moves; balances and costs carry; undo restores', async t => {
  const h = await start(); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  const c1 = await h.ok('POST', '/api/customers', { name: '只在舊單上的客戶' });
  const c2 = await h.ok('POST', '/api/customers', { name: '還有往來的客戶' });
  const p = await h.ok('POST', '/api/products', { sku: 'AR-1', name: '歸檔商品', unit: '個', stock: 0, cost: 10, price: 50 });
  const data0 = (await h.ok('GET', '/api/data')).data, [A, B] = data0.accounts.map(a => a.id);
  const item = { productId: p.id, qty: 2, price: 50 };
  const rows = [
    doc('sales', { id: 's1', no: 'SO20230201001', date: '2023-02-01', status: '已完成', customerId: c1.id, items: [item], received: 100 }),
    doc('finance', { id: 'f1', date: '2023-02-02', type: 'income', category: '销售收款', amount: 100, account: A, ref: 'SO20230201001' }),
    doc('stockDocs', { id: 'd1', no: 'CK20230201001', date: '2023-02-01', status: '正常', type: 'out', srcOrderKind: 'sales', srcOrderId: 's1', items: [item] }),
    doc('stockLogs', { id: 'l1', date: '2023-02-01', time: '10:00', productId: p.id, kind: '销售出库', qty: -2, ref: 'CK20230201001', costAfter: 12.5 }),
    doc('sales', { id: 's2', no: 'SO20230205001', date: '2023-02-05', status: '已发货', customerId: c2.id, items: [item], received: 0 }),
    doc('partyPayments', { id: 'pp1', no: 'SK20230210001', date: '2023-02-10', partyType: 'customer', partyId: c2.id, amount: 50, appliedOrders: [{ orderId: 's2', no: 'SO20230205001', amount: 50 }] }),
    doc('sales', { id: 's3', no: 'SO20230301001', date: '2023-03-01', status: '已完成', customerId: c2.id, items: [item], received: 100 }),
    doc('salesReturns', { id: 'r1', no: 'XT20250601001', date: '2025-06-01', status: '待入库', customerId: c2.id, srcId: 's3', items: [{ ...item, qty: 1 }], refunded: 0 }),
    doc('acctTransfers', { id: 't1', date: '2023-04-01', from: A, to: B, amount: 30 }),
    doc('finance', { id: 'f2', date: '2023-05-01', type: 'expense', category: '办公费', amount: 20, account: A }),
    doc('finance', { id: 'f3', date: '2024-02-01', type: 'expense', category: '办公费', amount: 7, account: A }),
    doc('glEvents', { id: 'g1', sourceKey: 'finance:f2', revision: 1, snapshot: { col: 'finance', id: 'f2', amount: 20 } })  // the ledger keeps its own copy
  ];
  const ext = new DatabaseSync(path.join(h.dir, 'erp.db')); ext.exec('PRAGMA busy_timeout=5000');
  const ins = ext.prepare('INSERT INTO docs (col,id,data,updated_at) VALUES (?,?,?,?)');
  for (const r of rows) ins.run(...r, '2023-01-01'); ext.close();
  const before = (await h.ok('GET', '/api/data')).data, balA = balance(before, A), balB = balance(before, B);

  assert.equal((await h.admin('POST', '/api/archive/plan', { period: String(new Date().getFullYear() - 1) })).status, 400, 'previous year stays');
  assert.equal((await h.admin('POST', '/api/archive/plan', { period: '2023-13' })).status, 400);
  const plan = await h.ok('POST', '/api/archive/plan', { period: '2023' });
  assert.deepEqual(plan.counts, { sales: 1, finance: 2, stockDocs: 1, stockLogs: 1, acctTransfers: 1 }, JSON.stringify(plan));
  assert.ok(plan.kept.open >= 1 && plan.kept.later >= 2, 'the open order stays, and so do the payment and order linked to open or later documents');
  const q1 = await h.ok('POST', '/api/archive/plan', { period: '2023-Q1' });
  assert.deepEqual(q1.counts, { sales: 1, finance: 1, stockDocs: 1, stockLogs: 1 }, 'a quarter takes its own settled group');

  assert.equal((await h.admin('POST', '/api/archive/run', { period: '2023' })).status, 400, 'typing the period is required');
  const run = await h.ok('POST', '/api/archive/run', { period: '2023', confirm: '2023' });
  assert.equal(run.total, 6);
  assert.ok(fs.existsSync(run.backup), 'backup taken first');
  assert.ok(fs.existsSync(path.join(h.dir, 'archive', '2023.db')));

  const after = (await h.ok('GET', '/api/data')).data;
  for (const [col, id] of [['sales', 's1'], ['finance', 'f1'], ['finance', 'f2'], ['stockDocs', 'd1'], ['stockLogs', 'l1'], ['acctTransfers', 't1']]) assert.ok(!after[col].some(x => x.id === id), col + ' ' + id + ' moved');
  for (const [col, id] of [['sales', 's2'], ['sales', 's3'], ['partyPayments', 'pp1'], ['salesReturns', 'r1'], ['finance', 'f3']]) assert.ok(after[col].some(x => x.id === id), col + ' ' + id + ' stays');
  assert.equal(balance(after, A), balA, 'account A balance unchanged');
  assert.equal(balance(after, B), balB, 'account B balance unchanged');
  assert.deepEqual(after.accounts.find(a => a.id === A).archiveCarry, { CNY: 50 });
  const carryLog = after.stockLogs.find(l => l.kind === '归档结转' && l.productId === p.id);
  assert.ok(carryLog && carryLog.qty === 0 && carryLog.costAfter === 12.5 && carryLog.date === '2023-12-31', 'last unit cost carried');

  // Master data used only by archived documents cannot be deleted.
  const delCust = await h.admin('DELETE', '/api/customers/' + c1.id);
  assert.equal(delCust.status, 400); assert.match(delCust.data.error, /已归档单据/);
  assert.equal((await h.admin('DELETE', '/api/accounts/' + B)).status, 400, 'account with archived history stays');

  // Read-only history with server-side paging and search.
  const ov = await h.ok('GET', '/api/archive');
  assert.equal(ov.years[0].year, '2023'); assert.equal(ov.runs.length, 1);
  const hs = await h.ok('GET', '/api/archive/2023/docs?col=sales&page=1&size=10');
  assert.equal(hs.total, 1); assert.equal(hs.rows[0].no, 'SO20230201001');
  assert.equal((await h.ok('GET', '/api/archive/2023/docs?col=finance&q=' + encodeURIComponent('办公费'))).total, 1);
  assert.equal((await h.ok('GET', '/api/archive/2023/docs?col=finance&from=2023-03-01&to=2023-12-31')).total, 1);
  assert.equal((await h.ok('GET', '/api/archive/2023/doc/sales/s1')).customerId, c1.id);
  const rep = await h.ok('GET', '/api/archive/2023/report');
  assert.deepEqual(rep.map(m => [m.month, m.sales, m.income, m.expense]), [['2023-02', 100, 100, 0], ['2023-05', 0, 0, 20]]);
  assert.equal((await h.admin('GET', '/api/archive/2023/docs?col=users')).status, 400);
  assert.equal((await h.admin('GET', '/api/archive/..%2F..%2Ferp/docs?col=sales')).status, 400);

  // Nothing left: a second run refuses.
  assert.equal((await h.admin('POST', '/api/archive/run', { period: '2023', confirm: '2023' })).status, 400);

  // Undo the latest run: everything comes back, the carry disappears, balances still equal.
  assert.equal((await h.admin('POST', '/api/archive/undo', { runId: 'nope' })).status, 409);
  const undo = await h.ok('POST', '/api/archive/undo', { runId: run.id });
  assert.equal(undo.restored, 6); assert.ok(fs.existsSync(undo.backup));
  const back = (await h.ok('GET', '/api/data')).data;
  for (const [col, id] of [['sales', 's1'], ['finance', 'f1'], ['stockLogs', 'l1'], ['acctTransfers', 't1']]) assert.ok(back[col].some(x => x.id === id), col + ' ' + id + ' back');
  assert.equal(back.accounts.find(a => a.id === A).archiveCarry, undefined);
  assert.ok(!back.stockLogs.some(l => l.kind === '归档结转'));
  assert.equal(balance(back, A), balA); assert.equal(balance(back, B), balB);
  assert.equal(fs.existsSync(path.join(h.dir, 'archive', '2023.db')), false, 'empty archive file removed');
  const { dispatchSummary, invoiceSummary, ...s1 } = back.sales.find(x => x.id === 's1');  // dispatchSummary & invoiceSummary are added by /api/data
  assert.deepEqual(JSON.parse(JSON.stringify(s1)), JSON.parse(rows[0][2]), 'documents return unchanged');
});

test('archive: run and undo are admin only; history needs reports.all', async t => {
  const h = await start(); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  const mk = async (name, perms) => { const role = await h.ok('POST', '/api/roles', { name, perms }); await h.ok('POST', '/api/users', { username: name, name, password: name + '-pass-1', roleId: role.id }); return (await h.ok('POST', '/api/login', { username: name, password: name + '-pass-1', company: 'default' }, null)).token; };
  const clerk = await mk('clerk', ['inv.view']), boss = await mk('boss', ['reports', 'reports.all']);
  for (const [m, u] of [['POST', '/api/archive/plan'], ['POST', '/api/archive/run'], ['POST', '/api/archive/undo']]) {
    assert.equal((await h.admin(m, u, { period: '2023' }, clerk)).status, 403); assert.equal((await h.admin(m, u, { period: '2023' }, boss)).status, 403);
  }
  assert.equal((await h.admin('GET', '/api/archive', undefined, clerk)).status, 403);
  assert.equal((await h.admin('GET', '/api/archive', undefined, boss)).status, 200);
});

test('archive module is shipped and documented', () => {
  const root = new URL('..', import.meta.url).pathname;
  for (const f of ['Dockerfile', '.dockerignore', 'windows/build-windows.ps1', 'fnos/build-fnos.ps1']) assert.match(fs.readFileSync(path.join(root, f), 'utf8'), /archive\.js/, f);
  const html = fs.readFileSync(path.join(root, 'src/index.html'), 'utf8');
  assert.match(html, /\+ acctCarry\(a\)\)\.toFixed\(2\)/, 'front-end balance adds the archived carry');
  assert.match(fs.readFileSync(path.join(root, 'src/server.js'), 'utf8'), /a\.archiveCarry \|\| \{\}\), \(\[c, v\]\) => fxConvert\(v, c, BASE_CUR\(\)\)/, 'server balance adds it too');
});

test('archive files travel with off-site backups and match the restored database', async t => {
  const os = await import('node:os');
  const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-arbk-'));
  const h = await start('server', { env: { XERP_BACKUP_DIR: extDir } }); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  const acct = (await h.ok('GET', '/api/data')).data.accounts[0].id;
  const ext = new DatabaseSync(path.join(h.dir, 'erp.db')); ext.exec('PRAGMA busy_timeout=5000');
  const ins = ext.prepare('INSERT INTO docs (col,id,data,updated_at) VALUES (?,?,?,?)');
  ins.run(...doc('finance', { id: 'old1', date: '2023-03-03', type: 'income', category: '其他收入', amount: 88, account: acct }), '2023-01-01'); ext.close();
  const cfg = { passphrase: 'archive backup pass', hour: 0, ext: { enabled: true, dir: extDir, keepDays: 3650 } };
  await h.ok('PUT', '/api/offsite-backups/config', cfg);

  const b0 = (await h.ok('POST', '/api/offsite-backups/run', {})).ext.name;          // before archiving
  assert.equal(fs.existsSync(path.join(extDir, 'archive-2023.xbk')), false);
  const run = await h.ok('POST', '/api/archive/run', { period: '2023', confirm: '2023' });
  await new Promise(r => setTimeout(r, 1100));
  const b1 = (await h.ok('POST', '/api/offsite-backups/run', {})).ext.name;          // after archiving
  const arch = path.join(extDir, 'archive-2023.xbk');
  assert.ok(fs.existsSync(arch), 'archive file shipped, encrypted');
  const m1 = fs.statSync(arch).mtimeMs;
  await new Promise(r => setTimeout(r, 1100));
  await h.ok('POST', '/api/offsite-backups/run', {});
  assert.equal(fs.statSync(arch).mtimeMs, m1, 'unchanged archive file is not sent again');

  // 1) Restore the backup from before the run: the document is back in the main database and the
  //    archive no longer holds it.
  const r0 = await h.ok('POST', '/api/offsite-backups/restore', { source: 'ext', name: b0, confirm: b0 });
  assert.deepEqual(r0.archiveCheck.missing, []);
  h.token = (await h.ok('POST', '/api/login', { username: 'admin', password: 'open-test-123', company: 'default' }, null)).token;
  assert.ok((await h.ok('GET', '/api/data')).data.finance.some(f => f.id === 'old1'));
  assert.deepEqual((await h.ok('GET', '/api/archive')).years, [], 'no duplicate left in the archive');

  // 2) A new machine restores the backup from after the run: the archive year is fetched as well.
  const h2 = await start('server', { env: { XERP_BACKUP_DIR: extDir } }); t.after(() => h2.close());
  await h2.ok('PUT', '/api/settings', { modules: Object.keys((await h2.ok('GET', '/api/data')).meta.modules) });
  await h2.ok('PUT', '/api/offsite-backups/config', cfg);
  const r1 = await h2.ok('POST', '/api/offsite-backups/restore', { source: 'ext', name: b1, confirm: b1 });
  assert.deepEqual(r1.archiveCheck.missing, [], 'archive year fetched from the same source');
  h2.token = (await h2.ok('POST', '/api/login', { username: 'admin', password: 'open-test-123', company: 'default' }, null)).token;
  assert.ok(!(await h2.ok('GET', '/api/data')).data.finance.some(f => f.id === 'old1'));
  const hs = await h2.ok('GET', '/api/archive/2023/docs?col=finance');
  assert.deepEqual(hs.rows.map(f => f.id), ['old1'], 'history works on the new machine');
  assert.equal((await h2.ok('GET', '/api/archive')).runs[0].id, run.id);
});
