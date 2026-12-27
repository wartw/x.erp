// Fork: no-login links and scoped access (accounting roles, Open API keys) checked with real requests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, fixture, open } from './helpers/open-api.mjs';
import { setup } from './helpers/audit-v2182.mjs';

const day = () => new Date().toLocaleDateString('en-CA');

test('public quote link: guessed, short, revoked, expired and re-assigned links are refused', async t => {
  const h = await setup(t, false);
  await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'parties', 'finance'] });
  const c1 = await h.party(), c2 = await h.party(), p = await h.product({ cost: 7 });
  const q = await h.ok('POST', '/api/quotations', { partyId: c1.id, date: day(), validUntil: '2099-12-31', items: [{ productId: p.id, unit: '个', qty: 1, price: 10 }] });
  const sh = await h.ok('POST', `/api/quotations/${q.id}/share`, { action: 'enable', expiresAt: '2099-12-31' });
  const get = tok => fetch(`${h.base}/api/public/quote/${tok}?format=json`);
  const ok = await get(sh.shareToken); assert.equal(ok.status, 200);
  const body = await ok.text();
  for (const leak of ['cost', 'profit', 'margin', '"7"', c2.name]) assert.ok(!body.includes(leak), leak);
  assert.equal((await get('0'.repeat(32))).status, 404);
  assert.equal((await get(sh.shareToken.slice(0, 10))).status, 404);
  // an expired link answers 410 without the items
  await h.ok('POST', `/api/quotations/${q.id}/share`, { action: 'enable', expiresAt: '2020-01-01' });
  const ex = await get(sh.shareToken); assert.equal(ex.status, 410); assert.ok(!(await ex.text()).includes('"items"'));
  await h.ok('POST', `/api/quotations/${q.id}/share`, { action: 'revoke' });
  assert.equal((await get(sh.shareToken)).status, 404);
});

test('public repair progress: notes, account names and the previous customer stay internal; guessed tokens 404', async t => {
  const h = await setup(t, false);
  await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'parties', 'finance', 'repair'] });
  const c1 = await h.ok('POST', '/api/customers', { name: '原客戶甲' }), c2 = await h.ok('POST', '/api/customers', { name: '新客戶乙' });
  const acct = await h.ok('POST', '/api/accounts', { name: '內部帳戶秘密', kind: '银行转账' });
  let ro = await h.ok('POST', '/api/repairs', { deviceName: '印表機', customerId: c1.id, faultDesc: '卡紙' });
  ro = await h.ok('PUT', `/api/repairs/${ro.id}`, { customerId: c2.id, serviceItems: [{ name: '檢修', amount: 500 }], logNote: '內部備註：客戶很急' });
  const r = await h.admin('POST', `/api/repairs/${ro.id}/pay`, { amount: 100, accountId: acct.id, version: ro.version });
  assert.equal(r.status, 200, JSON.stringify(r));
  const full = (await h.ok('GET', '/api/data')).data.repairOrders.find(x => x.id === ro.id);
  assert.ok(full.shareToken);
  const res = await fetch(`${h.base}/api/public/repair/${full.shareToken}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy') || '', /default-src 'none'/);
  const html = await res.text();
  for (const secret of ['原客戶甲', '內部帳戶秘密', '內部備註']) assert.ok(!html.includes(secret), secret);
  assert.match(html, /收款/);
  assert.equal((await fetch(`${h.base}/api/public/repair/${'a'.repeat(16)}`)).status, 404);
  assert.equal((await fetch(`${h.base}/api/public/repair/abc`)).status, 404);
});

test('accounting: view-only and edit-only roles cannot write, approve, post or close', async t => {
  const h = await setup(t, true);
  const viewer = await h.user(['gl.view']), editor = await h.user(['gl.view', 'gl.edit']);
  const v = await h.write(`/api/accounting/books/${h.book.id}/vouchers`, { date: day(), summary: 'x', lines: [{ subjectCode: '1001', debitCents: 100, creditCents: 0 }, { subjectCode: '4001', debitCents: 0, creditCents: 100 }] }).catch(e => null);
  const deny = async (tok, m, url, b = {}) => { const r = await h.admin(m, url, { idempotencyKey: crypto.randomUUID(), ...b }, tok); assert.equal(r.status, 403, `${m} ${url} ${r.status} ${JSON.stringify(r.data).slice(0, 100)}`); };
  await deny(viewer.token, 'POST', '/api/accounting/books', { code: 'z', name: 'z' });
  await deny(viewer.token, 'POST', `/api/accounting/books/${h.book.id}/vouchers`, { date: day() });
  await deny(viewer.token, 'POST', `/api/accounting/books/${h.book.id}/generate`);
  await deny(editor.token, 'POST', `/api/accounting/periods/${h.period.id}/close`);
  await deny(editor.token, 'POST', `/api/accounting/periods/${h.period.id}/unclose`);
  assert.ok(v, 'voucher created');
  {
    await deny(viewer.token, 'PUT', `/api/accounting/vouchers/${v.id}`, { version: v.version });
    await deny(editor.token, 'POST', `/api/accounting/vouchers/${v.id}/actions/approve`, { version: v.version });
    await deny(editor.token, 'POST', `/api/accounting/vouchers/${v.id}/actions/post`, { version: v.version });
  }
});

test('Open API: a key limited to products.read cannot read or write orders and customers; revoked keys stop working', async t => {
  const h = await start(); t.after(() => h.close());
  const f = await fixture(h);
  const ro = await h.ok('POST', `/api/integrations/apps/${f.app.id}/keys`, { scopes: ['products.read'] });
  assert.equal((await open(h, ro, 'GET', '/api/open/v1/products')).status, 200);
  for (const [m, url, b] of [['GET', '/api/open/v1/sales-orders'], ['GET', `/api/open/v1/inventory?warehouseId=${f.warehouse.id}&productId=${f.product.id}`], ['GET', '/api/open/v1/customers'], ['POST', '/api/open/v1/customers', { name: 'x' }]]) {
    const r = await open(h, ro, m, url, b);
    assert.ok(r.status === 403 || r.status === 404, `${m} ${url} ${r.status} ${JSON.stringify(r.data).slice(0, 100)}`);
  }
  await h.ok('DELETE', `/api/integrations/apps/${f.app.id}/keys/${ro.keyId}`);
  assert.equal((await open(h, ro, 'GET', '/api/open/v1/products')).status, 401);
});
