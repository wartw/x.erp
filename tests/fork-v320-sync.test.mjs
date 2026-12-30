// fork: behaviour added or changed while taking in upstream 3.2.0.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { start, root } from './helpers/open-api.mjs';

const require = createRequire(import.meta.url), html = fs.readFileSync(path.join(root, 'src/index.html'), 'utf8');
const TW = { XERP_BASE_CURRENCY: 'TWD', XERP_DATA_LOCALE: 'zh-TW' };

test('customer phone: Taiwanese extensions pass, the Taiwan mobile rule is enforced', async t => {
  const h = await start(); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'sales', 'parties'] });
  const add = phone => h.admin('POST', '/api/customers', { name: 'c' + Math.random(), phone });
  for (const ok of ['02-1234-5678', '02-1234-5678 分機 123', '(02)1234-5678#12', '02-12345678 ext. 9', '+886 912 345 678']) assert.equal((await add(ok)).status, 200, ok);
  for (const bad of ['王小姐 0912345678', 'abc', '分機 12']) assert.equal((await add(bad)).status, 400, bad);
  await h.ok('PUT', '/api/settings', { customerPhoneMode: 'tw_mobile' });
  for (const ok of ['0912345678', '0912-345-678', '+886912345678']) assert.equal((await add(ok)).status, 200, ok);
  for (const bad of ['13800001111', '02-12345678', '091234567']) assert.equal((await add(bad)).status, 400, bad);
});

test('a slow regular expression in a scan rule is cut off instead of stopping the server', async t => {
  const h = await start(); t.after(() => h.close());
  const rule = pattern => ({ code: 'a'.repeat(40) + '!', rules: [{ id: 'r1', name: 'r', mode: 'regex', pattern, skuGroup: 1 }] });
  const t0 = Date.now();
  for (const p of ['^(a|a)*$', '^(a|aa)+$', '^(?:(a|a))*b']) assert.notEqual((await h.admin('POST', '/api/scan-rules/test', rule(p))).status, 500, p);
  assert.ok(Date.now() - t0 < 4000, 'took ' + (Date.now() - t0) + ' ms');
  const good = await h.ok('POST', '/api/scan-rules/test', { code: 'SKU77-LOT5', rules: [{ id: 'r1', name: 'r', mode: 'regex', pattern: '^(\\w+)-(\\w+)$', skuGroup: 1, batchGroup: 2 }] });
  assert.equal(JSON.stringify(good).includes('SKU77'), true);
});

test('pre-printed templates need no code: saved, read back, and only users with the print permission may save', async t => {
  const h = await start(); t.after(() => h.close());
  const c = vm.createContext({ ppFieldLabel: k => '欄位 ' + k });
  vm.runInContext(html.slice(html.indexOf('const PP_STARTERS = {'), html.indexOf('const PP_FREE_FIELDS')) + ';globalThis.S=PP_STARTERS;globalThis.f=ppStarterTpl', c);
  const d = await h.ok('GET', '/api/data');
  for (const key of Object.keys(c.S)) {
    const tpl = JSON.parse(JSON.stringify(c.f(key, { title: '銷售單', meta: { no: true, date: true }, cols: d.settings.printTpl?.sales?.cols || [] })));
    assert.equal(tpl.preprint, true); assert.ok(tpl.boxes.length >= 5);
    const saved = (await h.ok('PUT', '/api/settings/print', { kind: 'sales', tpl })).sales;
    assert.equal(saved.preprint, true, key); assert.equal(saved.boxes.length, tpl.boxes.length, key + ' keeps every box');
    assert.deepEqual(saved.boxes.map(b => [b.bind, b.x, b.y]), tpl.boxes.map(b => [b.bind, b.x, b.y]), key);
  }
  assert.equal((await h.ok('GET', '/api/data')).settings.printTpl.sales.preprint, true);
  await h.ok('POST', '/api/users', { username: 'reader', name: 'reader', password: 'Password123!', roleId: 'r_read' });
  const tok = (await h.ok('POST', '/api/login', { username: 'reader', password: 'Password123!' }, null)).token;
  assert.equal((await h.admin('PUT', '/api/settings/print', { kind: 'sales', tpl: { preprint: true } }, tok)).status, 403);
});

test('TWD books: scrap and special material defaults are Traditional and amounts are whole', async t => {
  const h = await start('server', { env: TW }); t.after(() => h.close());
  await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'finance', 'reports'] });
  const d = await h.ok('GET', '/api/data');
  assert.equal(d.settings.baseCurrency ?? d.settings.currency?.base ?? 'TWD', 'TWD');
const cfg = await h.ok('GET', '/api/settings/scrap-config');
  await h.ok('PUT', '/api/settings/scrap-config', { ...cfg, enabled: true });
  const { categories } = await h.ok('GET', '/api/settings/scrap-config');
  assert.ok(categories.length);
  const rec = await h.ok('POST', '/api/scrap-records', { dir: 'in', category: categories[0], itemName: '舊料', qty: 3, unit: '公斤', unitPrice: 10.35, price: 10.35, amount: 31.05, residualValue: 31.05 });
  for (const k of Object.keys(rec).filter(k => /amount|value|income/i.test(k))) if (typeof rec[k] === 'number') assert.equal(rec[k], Math.round(rec[k]), k + ' ' + rec[k]);
  assert.doesNotMatch(JSON.stringify(rec), /[废旧铁铜铝仓类]/, 'no Simplified text is written: ' + JSON.stringify(rec));
});

test('the hidden maintenance account never shows in the Windows password recovery and cannot be reset there', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-maint-rec-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const h = await start('portal', { dir }); await h.close(false);
  const reg = new DatabaseSync(path.join(dir, 'registry.db'));
  reg.prepare("INSERT OR IGNORE INTO users (id, username, name, salt, hash, admin, created, maintenance) VALUES ('maint','__maintenance__','維運','x','x',1,'',1)").run(); reg.close();
  const rec = require('../windows/win-admin-recovery.js'), ins = rec.inspectDataDir(dir);
  assert.ok(ins.activeAdmins.some(a => a.username === 'admin'));
  assert.doesNotMatch(JSON.stringify([ins.activeAdmins, ins.disabledAdmins]), /__maintenance__/);
  assert.throws(() => rec.applyAdminRecovery({ dataDir: dir, username: '__maintenance__', password: 'NewValidPassword1234', confirmLocalAdmin: true, isPrivileged: true, serviceRunning: false }), e => e.code === 'TARGET_NOT_FOUND');
});

test('page helpers that upstream left undefined are replaced: rejecting a scrap record and the code table upload', () => {
  assert.doesNotMatch(html, /promptBox|parseSheetRows/);
  assert.match(html, /await readSheet\(f\), names = head\.map/);
});
