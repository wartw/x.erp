import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { start } from './helpers/open-api.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');

test('#54 warehouse multi-level bins CRUD, uniqueness, and product defaultBin', async t => {
  const h = await start();
  t.after(() => h.close());

  const bin = await h.ok('POST', '/api/warehouse-bins', { whId: 'w1', room: 'A房', shelf: '01架', bin: '02位', note: '五金区' });
  assert.equal(bin.code, 'A房-01架-02位');

  // Duplicate code in same warehouse rejected with 409
  const dup = await h.admin('POST', '/api/warehouse-bins', { whId: 'w1', room: 'A房', shelf: '01架', bin: '02位' });
  assert.equal(dup.status, 409);

  // Update bin
  const upd = await h.ok('PUT', `/api/warehouse-bins/${bin.id}`, { room: 'A房', shelf: '02架', bin: '05位', code: 'A房-02架-05位' });
  assert.equal(upd.code, 'A房-02架-05位');

  // Product defaultBin saved
  const prod = await h.ok('POST', '/api/products', { sku: 'BIN-P1', name: '货位商品', unit: '个', defaultBin: upd.code });
  assert.equal(prod.defaultBin, 'A房-02架-05位');

  const d = (await h.ok('GET', '/api/data')).data;
  assert.ok(d.warehouseBins.some(b => b.id === bin.id && b.code === 'A房-02架-05位'));

  // Bound bin is protected from deletion until unassigned (#80)
  assert.equal((await h.admin('DELETE', `/api/warehouse-bins/${bin.id}`)).status, 409);
  await h.ok('PUT', `/api/products/${prod.id}`, { ...prod, defaultBin: '' });
  await h.ok('DELETE', `/api/warehouse-bins/${bin.id}`);
  const d2 = (await h.ok('GET', '/api/data')).data;
  assert.equal(d2.warehouseBins.length, 0);
});

// Fork (wartw/x.erp): upstream's #59 plain-text WebDAV push is replaced by the encrypted WebDAV target of the
// off-site backup; its test lives in tests/fork-webdav-offsite.test.mjs.

test('#53 Spanish (es) locale registered, served by /vendor/i18n-es.json, and translates core ERP terms', async t => {
  const createI18n = require(path.join(ROOT, 'src/vendor/i18n.js'));
  assert.ok(createI18n.LANGUAGES.es);
  assert.equal(createI18n.LANGUAGES.es.label, 'Español');
  assert.equal(createI18n.LANGUAGES.es.locale, 'es-ES');

  const esCatalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/vendor/i18n-es.json'), 'utf8'));
  assert.equal(esCatalog['销售订单'], 'Pedidos de Venta');
  assert.equal(esCatalog['仓库'], 'Almacén');
  assert.equal(esCatalog['日历与待办清单'], 'Calendario y Tareas');

  const h = await start();
  t.after(() => h.close());
  const res = await fetch(h.base + '/vendor/i18n-es.json');
  assert.equal(res.status, 200);
  const served = await res.json();
  assert.equal(served['商品管理'], 'Gestión de Productos');
});
