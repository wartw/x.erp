// fork: upstream sells the slim inventory workspace by activation code. Here every install has it, an administrator
// switches it, nothing is sent anywhere, and the server refuses hidden modules just as strictly.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { start } from './helpers/open-api.mjs';

const read = f => fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8');

test('no activation code, certificate or redeem address is left in the workspace code', () => {
  const server = read('server.js'), html = read('index.html');
  for (const s of [server, html]) assert.doesNotMatch(s, /mod_inventory_lite|hasFeature|REDEEM_URL|installId\s*:/);
  assert.match(html, /data-act="wpSwitch"/);
});

test('an administrator switches the slim workspace on and off without a code; hidden data stays and comes back', async t => {
  const h = await start(); t.after(() => h.close());
  const get = () => h.ok('GET', '/api/data');
  await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'purchase', 'parties', 'finance', 'hr', 'production', 'bom', 'projects', 'reports'] });
  const p = await h.ok('POST', '/api/products', { name: '鋼材', sku: 'ST-01', unit: 'kg', price: 10, cost: 6, stock: 50 });
  const c = await h.ok('POST', '/api/customers', { name: '老客戶' });
  await h.ok('POST', '/api/orders/sales', { partyId: c.id, date: '2026-12-28', items: [{ productId: p.id, qty: 2, price: 10 }] });
  const f = await h.ok('POST', '/api/finance', { date: '2026-12-28', type: 'income', category: '其他收入', amount: 100 });
  await h.ok('POST', '/api/employees', { name: '員工一', no: 'E001', joinDate: '2026-01-01', status: '在职' });
  const user = async (username, roleId) => { await h.ok('POST', '/api/users', { username, name: username, password: 'Password123!', roleId }); return (await h.ok('POST', '/api/login', { username, password: 'Password123!' }, null)).token; };
  const out = await user('outuser', 'r_out'), reader = await user('readuser', 'r_read');

  const d0 = await get();
  assert.equal(d0.settings.workspaceProfile.enabled, false, 'the full workspace is the default');
  assert.equal(d0.data.sales.length, 1);

  const put = (body, tok) => h.admin('PUT', '/api/settings/workspace-profile', body, tok);
  assert.equal((await put({ profileId: 'inventory_lite' }, out)).status, 403);
  assert.equal((await put({ profileId: 'inventory_lite' }, null)).status, 401);
  for (const bad of ['nope', '__proto__', 'constructor']) assert.equal((await put({ profileId: bad })).status, 400, bad);
  const on = await put({ profileId: 'inventory_lite' });
  assert.equal(on.status, 200); assert.equal(on.data.workspaceProfile.active.id, 'inventory_lite');

  const d1 = await get();
  assert.deepEqual([...d1.settings.modules].sort(), ['dashboard', 'hr', 'inventory', 'products', 'purchase', 'reports']);
  for (const col of ['sales', 'salesReturns', 'customers', 'finance', 'partyPayments', 'expenses', 'advances', 'invoices', 'productionOrders', 'payrolls', 'attendance', 'leaves', 'projects', 'contracts', 'repairOrders', 'grainDocs', 'schedules', 'todos'])
    assert.deepEqual(d1.data[col] ?? [], [], col + ' must be empty even for an administrator');
  assert.equal(d1.data.products.length, 1); assert.equal(d1.data.employees.length, 1);

  for (const [m, u] of [['POST', '/api/finance'], ['PUT', '/api/finance/' + f.id], ['DELETE', '/api/finance/' + f.id], ['GET', '/api/accounts/balances'], ['POST', '/api/expenses'],
    ['GET', '/api/production-orders'], ['POST', '/api/projects'], ['GET', '/api/orders/sales'], ['GET', '/api/orders/salesReturn'], ['GET', '/api/order-drafts?kind=sales'], ['POST', '/api/customers'],
    ['POST', '/api/payrolls/generate'], ['POST', '/api/attendance'], ['POST', '/api/punch'], ['POST', '/api/overtime'], ['POST', '/api/leaves'], ['POST', '/api/quotations'], ['POST', '/api/emp-events'],
    ['GET', '/api/reports/customer-contribution'], ['GET', '/api/document-files/sales/s1'], ['POST', '/api/todos']]) {
    const r = await h.admin(m, u, m === 'POST' ? {} : undefined);
    assert.equal(r.status, 403, `${m} ${u} -> ${r.status} ${JSON.stringify(r.data)}`);
  }
  assert.equal((await h.admin('PUT', '/api/settings', { modules: ['inventory', 'sales'] })).status, 400, 'modules follow the workspace');

  // What is shown still works, and still by role.
  const buyer = await h.ok('POST', '/api/roles', { name: '只採購', perms: ['purchase'] }), buy = await user('buyer', buyer.id);
  assert.equal((await h.admin('POST', '/api/suppliers', { name: '越權供應商' }, buy)).status, 403, 'a role without parties still may not add suppliers');
  const sup = await h.ok('POST', '/api/suppliers', { name: '供應商甲' }), date = new Date().toISOString().slice(0, 10);
  await h.ok('POST', '/api/orders/purchase', { partyId: sup.id, date, items: [{ productId: p.id, qty: 5, price: 6 }] });
  await h.ok('GET', '/api/reports/purchase-plan-board'); await h.ok('GET', '/api/reports/material-summary');
  const outDoc = { dir: 'out', type: '领料出库', date, wh: 'w1', items: [{ productId: p.id, qty: 1 }] };
  await h.ok('POST', '/api/stockdocs', outDoc, out);
  assert.equal((await h.admin('POST', '/api/stockdocs', outDoc, reader)).status, 403);
  assert.equal((await h.admin('POST', '/api/products', { name: '越權', unit: '個' }, out)).status, 403);
  assert.equal((await h.admin('PUT', '/api/settings', { defaultUnit: '噸' }, out)).status, 403);

  assert.equal((await put({ profileId: '' }, out)).status, 403);
  await h.ok('PUT', '/api/settings/workspace-profile', { profileId: '' });
  const d2 = await get();
  assert.equal(d2.settings.workspaceProfile.enabled, false);
  assert.equal(d2.data.sales.length, 1); assert.equal(d2.data.finance.filter(x => x.id === f.id).length, 1); assert.equal(d2.data.customers.length, 1);
  assert.ok(d2.settings.modules.includes('sales'), 'the earlier module choice comes back');
});

test('the workspace survives a restart', async t => {
  const h = await start();
  await h.ok('PUT', '/api/settings/workspace-profile', { profileId: 'inventory_lite' });
  await h.close(false);
  const h2 = await start('server', { dir: h.dir }); t.after(() => h2.close());
  assert.equal((await h2.ok('GET', '/api/data')).settings.workspaceProfile.active.id, 'inventory_lite');
});
