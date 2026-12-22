import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');

async function startServer(dir) {
  const port = 25100 + Math.floor(Math.random() * 800);
  const child = spawn(process.execPath, [path.join(ROOT, 'src/server.js'), '--data', dir, '--port', String(port), '--host', '127.0.0.1'], {
    cwd: ROOT,
    env: { ...process.env, XERP_NO_DEMO: '1', XERP_ADMIN_PASSWORD: 'TestPassword123!' },
    stdio: 'ignore',
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${baseUrl}/`);
      if (r.ok) break;
    } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  return {
    baseUrl,
    stop: async () => {
      child.kill('SIGTERM');
      await new Promise(r => setTimeout(r, 200));
    },
  };
}

async function jsonReq(baseUrl, method, urlPath, body = null, token = '') {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body != null ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body != null ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function login(baseUrl) {
  const r = await jsonReq(baseUrl, 'POST', '/api/login', { username: 'admin', password: 'TestPassword123!' });
  assert.equal(r.status, 200, `login failed: ${JSON.stringify(r)}`);
  return r.data.token;
}

test('#98 backend: GCash default account, PHP currency flows, sales/purchase/party payments, transfer, statement import & legacy compatibility', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-gcash-'));
  let srv = await startServer(dir);
  try {
    const token = await login(srv.baseUrl);
    const getData = async () => {
      const r = await jsonReq(srv.baseUrl, 'GET', '/api/data', null, token);
      assert.equal(r.status, 200);
      return r.data.data || r.data;
    };
    const mustOk = (r, label) => {
      assert.equal(r.status, 200, `${label}: ${JSON.stringify(r)}`);
      return r.data.order || r.data.item || r.data.record || r.data.data || r.data;
    };

    // Enable modules + PHP multi-currency (1 CNY = 8 PHP)
    mustOk(await jsonReq(srv.baseUrl, 'PUT', '/api/settings', {
      modules: ['inventory', 'products', 'dashboard', 'sales', 'purchase', 'parties', 'finance', 'reports'],
      currency: { purchase: 'CNY', sales: 'PHP', cnyToPhp: 8 },
    }, token), 'settings');

    const d0 = await getData();
    const wh1 = d0.warehouses[0].id;

    // 1. Default accounts include GCash alongside 银行账户 / 现金 / 微信 / 支付宝
    const gcash = d0.accounts.find(a => a.kind === 'GCash');
    assert.ok(gcash, 'default GCash account should be seeded');
    assert.equal(gcash.name, 'GCash');
    assert.ok(d0.accounts.some(a => a.kind === '银行转账'));
    assert.ok(d0.accounts.some(a => a.kind === '现金'));
    assert.ok(d0.accounts.some(a => a.kind === '微信'));
    assert.ok(d0.accounts.some(a => a.kind === '支付宝'));
    const bank = d0.accounts.find(a => a.kind === '银行转账');

    // 2. Create custom GCash account with lowercase kind -> normalized to 'GCash'
    const gcash2 = mustOk(await jsonReq(srv.baseUrl, 'POST', '/api/accounts', {
      name: '马尼拉店GCash', kind: 'gcash', no: '09171234567', opening: 100,
    }, token), 'custom gcash account');
    assert.equal(gcash2.kind, 'GCash');

    // 3. Manual finance income/expense in PHP and CNY via GCash (including method: 'gcash' auto-resolve)
    const finPhpIn = mustOk(await jsonReq(srv.baseUrl, 'POST', '/api/finance', {
      type: 'income', category: '其他收入', currency: 'PHP', amount: 800, date: '2026-12-10',
      method: 'gcash', note: 'PHP GCash income',
    }, token), 'fin php in');
    assert.equal(finPhpIn.account, gcash.id);
    assert.equal(finPhpIn.method, 'GCash');
    assert.equal(finPhpIn.currency, 'PHP');

    const finCnyOut = mustOk(await jsonReq(srv.baseUrl, 'POST', '/api/finance', {
      type: 'expense', category: '办公费', currency: 'CNY', amount: 20, date: '2026-12-11',
      account: gcash.id, note: 'CNY GCash expense',
    }, token), 'fin cny out');
    assert.equal(finCnyOut.method, 'GCash');

    // Legacy payment method (支付宝) still works identically
    const finAlipay = mustOk(await jsonReq(srv.baseUrl, 'POST', '/api/finance', {
      type: 'income', category: '其他收入', currency: 'CNY', amount: 50, date: '2026-12-11',
      method: '支付宝', note: 'legacy alipay flow',
    }, token), 'fin alipay');
    assert.equal(finAlipay.method, '支付宝');

    // 4. Sales order (PHP) deposit + payment via GCash, Purchase order payment via GCash
    const prod = mustOk(await jsonReq(srv.baseUrl, 'POST', '/api/products', { sku: 'GC-P1', name: 'GCash商品', unit: '个', price: 400, cost: 50 }, token), 'prod');
    const cust = mustOk(await jsonReq(srv.baseUrl, 'POST', '/api/customers', { name: '马尼拉客户' }, token), 'cust');
    const sup = mustOk(await jsonReq(srv.baseUrl, 'POST', '/api/suppliers', { name: '本地供应商' }, token), 'sup');

    const so = mustOk(await jsonReq(srv.baseUrl, 'POST', '/api/orders/sales', {
      date: '2026-12-12', partyId: cust.id, wh: wh1, storeId: wh1,
      deposit: 400, depositAccount: gcash.id,
      items: [{ productId: prod.id, qty: 2, price: 400 }],
    }, token), 'so with gcash deposit');
    mustOk(await jsonReq(srv.baseUrl, 'POST', `/api/orders/sales/${so.id}/pay`, {
      date: '2026-12-12', amount: 400, account: gcash.id, note: 'GCash 尾款',
    }, token), 'so pay via gcash');

    const po = mustOk(await jsonReq(srv.baseUrl, 'POST', '/api/orders/purchase', {
      date: '2026-12-12', partyId: sup.id, wh: wh1, storeId: wh1,
      items: [{ productId: prod.id, qty: 2, price: 50 }],
    }, token), 'po');
    mustOk(await jsonReq(srv.baseUrl, 'POST', `/api/orders/purchase/${po.id}/pay`, {
      date: '2026-12-12', amount: 100, account: gcash2.id, note: 'GCash 付货款',
    }, token), 'po pay via gcash2');

    // 5. Account transfer: GCash -> Bank (CNY 30)
    mustOk(await jsonReq(srv.baseUrl, 'POST', '/api/acct-transfers', {
      from: gcash.id, to: bank.id, amount: 30, date: '2026-12-13', note: 'GCash 提现到银行卡',
    }, token), 'gcash transfer');

    // 6. Bank/channel statement import for GCash account
    const bs = mustOk(await jsonReq(srv.baseUrl, 'POST', '/api/bank-statements', {
      account: gcash.id, name: 'GCash 12月对账单', idempotencyKey: 'gcash-bs-1',
      rows: [{ date: '2026-12-10', type: 'income', amount: 100, externalId: 'GC-TX-001' }],
    }, token), 'gcash bank statement import');
    assert.equal(bs.account, gcash.id);

    // Verify balances:
    // gcash: +800 PHP (=100 CNY) - 20 CNY + 400 PHP (=50 CNY) + 400 PHP (=50 CNY) - 30 CNY transfer = 150 CNY
    const bals = mustOk(await jsonReq(srv.baseUrl, 'GET', '/api/accounts/balances', null, token), 'balances');
    assert.equal(bals[gcash.id], 150, `gcash balance expected 150 CNY, got ${bals[gcash.id]}`);
    // gcash2: opening 100 - 100 CNY purchase payment = 0 CNY
    assert.equal(bals[gcash2.id], 0, `gcash2 balance expected 0 CNY, got ${bals[gcash2.id]}`);

    // Verify finance records have method === 'GCash'
    const d1 = await getData();
    const gcashFlows = d1.finance.filter(f => f.account === gcash.id);
    assert.equal(gcashFlows.length, 4);
    assert.ok(gcashFlows.every(f => f.method === 'GCash'));

    // 7. Delete unused GCash-type account & verify restart does NOT re-seed GCash when gcashAcctSeeded=true
    const gcashTemp = mustOk(await jsonReq(srv.baseUrl, 'POST', '/api/accounts', { name: '临时GCash', kind: 'GCash' }, token), 'temp gcash');
    const delRes = await jsonReq(srv.baseUrl, 'DELETE', `/api/accounts/${gcashTemp.id}`, null, token);
    assert.equal(delRes.status, 200);

    await srv.stop();
    srv = await startServer(dir);
    const token2 = await login(srv.baseUrl);
    const r2 = await jsonReq(srv.baseUrl, 'GET', '/api/data', null, token2);
    const d2 = r2.data.data || r2.data;
    assert.equal(d2.accounts.filter(a => a.kind === 'GCash').length, 2, 'restart keeps exact 2 GCash accounts without duplicating');
  } finally {
    await srv.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// fork adaptation: upstream hard-codes METHODS as a bare array and its VM test extracts
// statementPayMeta (#82). This fork keeps METHODS as a dataTw-branched function (Taiwan uses
// credit/ATM/mobile, not GCash), so we assert the branching here. The statement-print GCash
// display is #82's surface and is covered by the #82 statement test.
test('#98 frontend: GCash is in the non-TW METHODS set and excluded under the Taiwan locale', () => {
  const m = HTML.match(/const METHODS = \(\) => \(db\.settings && db\.settings\.dataTw\) \? (\[[^\]]*\]) : (\[[^\]]*\]);/);
  assert.ok(m, 'fork METHODS should be a dataTw-branched function');
  const twSet = m[1], intlSet = m[2];
  assert.ok(intlSet.includes("'GCash'"), 'non-TW METHODS must include GCash');
  assert.ok(!twSet.includes("'GCash'"), 'Taiwan METHODS must NOT include GCash (Philippines wallet)');
  // order preserved: GCash sits before 承兑汇票 in the international set
  assert.ok(intlSet.indexOf("'GCash'") < intlSet.indexOf("'承兑汇票'"), 'GCash before 承兑汇票');
});
