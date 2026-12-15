// Fork addition: /api/data protocol 2 — only changed documents are sent, the full data is fetched
// separately with cached compression. The client half (dataStore* in index.html) is run here as-is,
// and after every change its rebuilt data must equal the server's full data exactly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import http from 'node:http';
import zlib from 'node:zlib';
import { start } from './helpers/open-api.mjs';

const html = fs.readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
const pick = name => { const m = html.match(new RegExp('(?:const ' + name + ' = [^\\n]*|function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\})')); assert.ok(m, name); return m[0]; };
const client = vm.runInNewContext(['isDocList', 'dataStoreCols', 'dataStoreRead', 'dataStoreApply'].map(pick).join('\n') + '\n({dataStoreCols, dataStoreRead, dataStoreApply})');

const rawGet = (base, url, headers) => new Promise((resolve, reject) => {
  http.get(base + url, { headers }, res => {
    const chunks = []; res.on('data', c => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
  }).on('error', reject);
});
const text = r => (r.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(r.body) : r.headers['content-encoding'] === 'br' ? zlib.brotliDecompressSync(r.body) : r.body).toString('utf8');

async function session(h) {
  const auth = { Authorization: 'Bearer ' + h.token };
  const legacy = async () => JSON.parse(text(await rawGet(h.base, '/api/data', auth))).data;
  let store = null, hash = '';
  const kinds = [];
  async function sync() {
    const headers = { ...auth, 'X-Data-Proto': '2', ...(store ? { 'X-Data-Base': hash } : {}) };
    const d = JSON.parse(text(await rawGet(h.base, '/api/data', headers)));
    assert.equal('data' in d, false, 'protocol 2 never inlines the data');
    if (d.dataUnchanged) kinds.push('unchanged');
    else if (d.delta) { kinds.push('delta'); client.dataStoreApply(store, d.delta); hash = d.dataHash; }
    else {
      assert.equal(d.dataFull, true); kinds.push('full');
      const r = await rawGet(h.base, '/api/data/full?h=' + d.dataHash, { ...auth, 'Accept-Encoding': 'gzip' });
      assert.equal(r.status, 200); assert.equal(r.headers['content-encoding'], 'gzip');
      store = { text: text(r) }; hash = d.dataHash;
    }
    const mine = JSON.parse(JSON.stringify(client.dataStoreRead(store)));  // across realms: compare plain copies
    assert.deepEqual(mine, await legacy(), 'client copy equals the full data after ' + kinds.at(-1));
    return d;
  }
  return { sync, kinds, auth, hash: () => hash };
}

test('protocol 2: first load is full, then deltas rebuild exactly the server data', async t => {
  const h = await start(); t.after(() => h.close());
  const mods = Object.keys((await h.ok('GET', '/api/data')).meta.modules);
  await h.ok('PUT', '/api/settings', { modules: mods, docApprove: { in: false, out: false } });
  const s = await session(h);
  await s.sync();
  await s.sync();
  assert.deepEqual(s.kinds, ['full', 'unchanged']);

  const a = await h.ok('POST', '/api/customers', { name: '差異客戶甲' });
  const b = await h.ok('POST', '/api/customers', { name: '差異客戶乙' });
  const d1 = await s.sync();
  const ch = d1.delta.customers;
  assert.ok(ch && ch.set.length === 2 && !ch.order, 'two new customers, positions only');
  assert.ok(Object.keys(d1.delta).length < 5, 'untouched collections are not sent');

  await h.ok('PUT', '/api/customers/' + a.id, { ...a, name: '差異客戶甲（改）' });
  await s.sync();
  await h.ok('DELETE', '/api/customers/' + b.id);
  const d3 = await s.sync();
  assert.deepEqual(d3.delta.customers.del, [b.id]);

  const sup = await h.ok('POST', '/api/suppliers', { name: '差異供應商' });
  const wh = (await h.ok('GET', '/api/data')).data.warehouses[0];
  const p = await h.ok('POST', '/api/products', { sku: 'DELTA-1', name: '差異商品', unit: '個', stock: 100, cost: 2, price: 10 });
  await s.sync();
  const o1 = await h.ok('POST', '/api/orders/sales', { partyId: a.id, warehouseId: wh.id, date: '2026-06-01', items: [{ productId: p.id, qty: 1, price: 10 }] });
  await h.ok('POST', '/api/orders/sales', { partyId: a.id, warehouseId: wh.id, date: '2026-06-02', items: [{ productId: p.id, qty: 2, price: 10 }] });
  await h.ok('POST', '/api/orders/purchase', { partyId: sup.id, warehouseId: wh.id, date: '2026-06-02', items: [{ productId: p.id, qty: 5, price: 2 }] });
  await s.sync();

  // Moving the older order to a later date: the changed order is placed at its new index (newest first).
  const cur = (await h.ok('GET', '/api/data')).data.sales.find(o => o.id === o1.id);
  await h.ok('PUT', '/api/orders/sales/' + o1.id, { ...cur, partyId: a.id, warehouseId: wh.id, date: '2026-06-03', dueDate: '2026-06-03' });
  const d5 = await s.sync();
  assert.deepEqual(d5.delta.sales.set.map(x => [x[0], x[1].id]), [[0, o1.id]], 'moved order goes to the top');
  assert.equal(d5.delta.sales.order, undefined, 'unchanged orders keep their relative order, so no id list');
  assert.ok(s.kinds.filter(k => k === 'delta').length >= 5);
});

test('client: id order, value, drop and bad deltas', () => {
  const st = { text: JSON.stringify({ a: [{ id: 'x', n: 1 }, { id: 'y', n: 2 }, { id: 'z', n: 3 }], s: { k: 1 }, gone: [1] }) };
  client.dataStoreApply(st, { a: { set: [[1, { id: 'w', n: 9 }]], del: ['x'], order: ['z', 'w', 'y'] }, s: { value: { k: 2 } }, gone: { drop: true } });
  assert.deepEqual(JSON.parse(JSON.stringify(client.dataStoreRead(st))), { a: [{ id: 'z', n: 3 }, { id: 'w', n: 9 }, { id: 'y', n: 2 }], s: { k: 2 } });
  assert.throws(() => client.dataStoreApply(st, { a: { set: [], del: [], order: ['nope'] } }), /missing/);
  assert.throws(() => client.dataStoreApply(st, { a: { set: [[7, { id: 'q' }]], del: [] } }), /bad index/);
});

test('protocol 2: unknown base and stale full hash fall back safely; full bytes are cached', async t => {
  const h = await start(); t.after(() => h.close());
  const auth = { Authorization: 'Bearer ' + h.token };
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  const d = JSON.parse(text(await rawGet(h.base, '/api/data', { ...auth, 'X-Data-Proto': '2', 'X-Data-Base': 'not-a-known-version' })));
  assert.equal(d.dataFull, true);
  const g1 = await rawGet(h.base, '/api/data/full?h=' + d.dataHash, { ...auth, 'Accept-Encoding': 'br' });
  const g2 = await rawGet(h.base, '/api/data/full?h=' + d.dataHash, { ...auth, 'Accept-Encoding': 'br' });
  assert.equal(g1.headers['content-encoding'], 'br');
  assert.ok(g1.body.equals(g2.body), 'same compressed bytes reused');
  assert.equal(g1.headers['x-data-hash'], d.dataHash);
  const plain = await rawGet(h.base, '/api/data/full?h=' + d.dataHash, auth);
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.deepEqual(JSON.parse(plain.body), JSON.parse(text(g1)));
  await h.ok('POST', '/api/customers', { name: 'stale' });
  assert.equal((await rawGet(h.base, '/api/data/full?h=' + d.dataHash, auth)).status, 409, 'old version is refused, client reloads');
  assert.equal((await rawGet(h.base, '/api/data/full?h=' + d.dataHash, {})).status, 401, 'login required');
});

test('protocol 2: a delta never leaks data across accounts', async t => {
  const h = await start(); t.after(() => h.close());
  const mods = Object.keys((await h.ok('GET', '/api/data')).meta.modules);
  await h.ok('PUT', '/api/settings', { modules: mods });
  await h.ok('POST', '/api/customers', { name: '只有管理員看得到的客戶' });
  const adminHash = JSON.parse(text(await rawGet(h.base, '/api/data', { Authorization: 'Bearer ' + h.token, 'X-Data-Proto': '2' }))).dataHash;
  const role = await h.ok('POST', '/api/roles', { name: '倉管', perms: ['inv.view'] });
  await h.ok('POST', '/api/users', { username: 'clerk', name: '倉管', password: 'clerk-pass-123', roleId: role.id });
  const clerk = (await h.ok('POST', '/api/login', { username: 'clerk', password: 'clerk-pass-123', company: 'default' }, null)).token;
  // The clerk claims to hold the admin's version: the delta must turn it into exactly the clerk's data.
  const d = JSON.parse(text(await rawGet(h.base, '/api/data', { Authorization: 'Bearer ' + clerk, 'X-Data-Proto': '2', 'X-Data-Base': adminHash })));
  const body = JSON.stringify(d);
  assert.doesNotMatch(body, /只有管理員看得到的客戶/, 'no admin-only document in the response');
  if (d.delta) assert.ok(d.delta.customers?.del?.length || d.delta.customers?.value || d.delta.customers?.drop, 'admin customers are removed');
});

test('frontend uses protocol 2 and clears the data copy on the login screen', () => {
  assert.match(html, /'X-Data-Proto': '2'/);
  assert.match(html, /'X-Data-Base': lastDataHash/);
  assert.match(html, /\/api\/data\/full\?h=/);
  assert.match(html, /function showLogin\(msg\) \{\n  dataStore = null; lastDataHash = '';/);
});

test('read cache: writes from another connection are seen; cached and uncached reads give identical data', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const path = await import('node:path');
  const h = await start(); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
  const c = await h.ok('POST', '/api/customers', { name: '快取客戶' });
  const s = await session(h);
  await s.sync();
  const ext = new DatabaseSync(path.join(h.dir, 'erp.db')); ext.exec('PRAGMA busy_timeout=5000');
  const row = ext.prepare("SELECT data FROM docs WHERE col='customers' AND id=?").get(c.id);
  ext.prepare("UPDATE docs SET data=? WHERE col='customers' AND id=?").run(JSON.stringify({ ...JSON.parse(row.data), name: '別的行程改的' }), c.id);
  ext.prepare("INSERT INTO docs (col,id,data,updated_at) VALUES ('customers','ext-1',?,?)").run(JSON.stringify({ id: 'ext-1', name: '別的行程新增的' }), '2026-06-01');
  ext.close();
  const d = await s.sync();  // session() asserts the rebuilt copy equals the full data
  assert.ok(d.delta.customers.set.length >= 2);
  assert.ok(JSON.stringify(d.delta).includes('別的行程改的'));

  const plain = await start('server', { dir: h.dir, env: { XERP_DOC_CACHE: '0' } });
  t.after(() => plain.close(false));
  const a = (await h.ok('GET', '/api/data')).data, b = (await plain.ok('GET', '/api/data')).data;
  assert.deepEqual(a, b, 'cache on and off give the same visible data');
});

test('read cache: cached documents are frozen and the change log is maintained by triggers', () => {
  const src = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  for (const t of ['docs_change_ins', 'docs_change_upd', 'docs_change_del']) assert.match(src, new RegExp('CREATE TRIGGER IF NOT EXISTS ' + t));
  assert.match(src, /obj: deepFreeze\(JSON\.parse\(r\.data\)\)/);
  assert.match(src, /DOC_CACHE\.on = false; DOC_CACHE\.cols\.clear\(\); visible = visibleData\(ctx\);/, 'falls back to plain reads');
  const vd = src.slice(src.indexOf('function visibleData(ctx) {'), src.indexOf('\nconst AUTO_CATS'));
  assert.doesNotMatch(vd, /(?<![\w.])list\(/, 'visibleData reads through listV');
});
