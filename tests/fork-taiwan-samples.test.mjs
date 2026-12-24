// fork: Taiwan sample data and templates — templates written in the interface language can be imported again,
// Taiwan addresses are recognised, generated notes are stored in Traditional Chinese.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const root = path.resolve(import.meta.dirname, '..'), HTML = fs.readFileSync(path.join(root, 'src/index.html'), 'utf8');
const createI18n = createRequire(import.meta.url)(path.join(root, 'src/vendor/i18n.js'));
const cut = (a, b) => { const i = HTML.indexOf(a); assert.ok(i >= 0, a); return HTML.slice(i, HTML.indexOf(b, i) + b.length); };
const context = async lang => {
  const factory = createI18n.createI18n || createI18n, I = factory({ defaultLanguage: lang, catalog: JSON.parse(fs.readFileSync(path.join(root, `src/vendor/i18n-${lang}.json`), 'utf8')) });
  await I.setLanguage(lang);
  const ctx = { XerpI18n: I, uiDefault: v => I.text(v), META: {}, console }; vm.createContext(ctx);
  vm.runInContext(cut('const IMPORT_COLS = [', '];\n') + cut('const DOC_IMPORT_COLS = [', '];\n') + cut('const WH_BIN_IMPORT_COLS = [', '];\n') + cut('const DEMAND_HEADS = [', '];\n') + cut('function importedHeaders(rows)', '\n}\n') + cut('function parseSmartAddr(raw)', '\n}\n'), ctx);
  return ctx;
};
const HEADS = {
  party: ['客户名称', '联系人', '电话', '邮箱', '等级', '期初应收', '地址', '备注', '营业执照号', '许可证号', '许可证有效期'], supplier: ['供应商名称', '联系人', '电话', '邮箱', '主营类目', '期初应付', '地址', '备注'],
  employee: ['工号', '姓名', '性别', '部门', '职位', '手机号', '身份证号', '月薪', '入职日期', '状态'], sales: ['订单分组号', '客户', '收货人', '电话', '收货地址', '货品编号或条码', '数量', '单价', '日期', '备注'],
  shipment: ['快递单号', '快递公司', '客户', '收件人', '电话', '收货地址', '重量', '日期', '备注'], rate: ['省份', '首重重量kg', '首重价格', '续重价格(每kg)', '附加费'], bands: ['省份', '0.5kg', '1kg', '2kg', '3kg', '续重价格(每kg)'],
  price: ['客户名称', '商品编码', '专属价'], category: ['一级分类', '二级分类', '三级分类', '分类路径(可选，与前三列二选一)'], count: ['商品编码', '实盘数量', '单位'], bank: ['渠道流水号', '日期', '方向', '金额', '备注'],
};
test('every template header written in zh-TW is understood again on import', async () => {
  const ctx = await context('zh-TW');
  for (const [name, head] of Object.entries(HEADS)) {
    const shown = head.map(ctx.uiDefault), row = head.map((_, i) => i ? '個' : '現金'), back = ctx.importedHeaders([shown, row]);
    assert.equal(back[0].join('|'), head.join('|'), name);
    assert.equal(back[1].join('|'), row.join('|'), name + ': data rows stay as typed');
    assert.equal(ctx.importedHeaders([head, row]).flat().join('|'), [...head, ...row].join('|'), name + ': Simplified headers are untouched');
  }
});
test('smart paste reads Taiwan phones and addresses', async () => {
  const ctx = await context('zh-TW'); ctx.META.provinces = ['台北', '台中'];
  for (const [raw, phone] of [['王小明 0912-345-678 台北市信義區範例路100號', '0912-345-678'], ['王小明 0912345678 台北市信義區範例路100號', '0912345678'], ['王小明 02-2345-6789 台北市信義區範例路100號', '02-2345-6789'], ['收貨人：王小明 電話：(04)2345-6789 台北市信義區範例路100號', '(04)2345-6789']]) {
    const r = ctx.parseSmartAddr(raw); assert.deepEqual([r.name, r.phone, r.address, r.province], ['王小明', phone, '台北市信義區範例路100號', '台北'], raw);
  }
});
test('samples no longer show mainland addresses or phone numbers', () => {
  const ph = [...HTML.matchAll(/(?:placeholder="|\bph: ?')([^"']*)/g)].map(m => m[1]).filter(x => /广东|深圳|浙江|杭州|广州|1[35]8\d{8}|工商银行|微信/.test(x));
  assert.doesNotMatch(HTML, /如：[\u4e00-\u9fff][A-Z]\d{4,5}/, 'mainland plate');
  for (const m of HTML.matchAll(/如：([A-Z]{3}-\d+)/g)) assert.match(m[1], /^[A-HJ-NP-Z]{3}-[0-35-9]{4}$/, 'Taiwan plates have no I, O or 4');
  assert.deepEqual(ph.filter(x => !/浙江省|杭州市/.test(x)), [], 'only the mainland e-waybill sender form keeps its own');
});
test('Taiwan mode: demo data, address recognition, notes, whole address kept', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xerp-tws-')), port = 39100 + Math.floor(Math.random() * 300), base = `http://127.0.0.1:${port}`, env = { ...process.env, XERP_BASE_CURRENCY: 'TWD', XERP_DATA_LOCALE: 'zh-TW' }; delete env.XERP_NO_DEMO;
  const child = spawn(process.execPath, [path.join(root, 'src/server.js'), '--data', dir, '--port', String(port), '--host', '127.0.0.1'], { stdio: 'ignore', env });
  t.after(async () => { child.kill('SIGKILL'); await new Promise(r => child.exitCode == null && child.signalCode == null ? child.once('exit', r) : r()); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 9, retryDelay: 100 }); });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/ping')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  let tok = '';
  const ok = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok }, body: b && JSON.stringify(b) }), j = await r.json(); assert.equal(r.status, 200, p + JSON.stringify(j)); return j; };
  tok = (await ok('POST', '/api/login', { username: 'admin', password: 'admin123' })).token;
  const load = async () => { const d = await ok('GET', '/api/data'); return { ...d, ...(d.db || d.data || {}) }; };
  let d = await load(); const M = d.meta.modules;
  await ok('PUT', '/api/settings', { modules: Array.isArray(M) ? M.map(x => Array.isArray(x) ? x[0] : x.key || x.id || x) : Object.keys(M) }); d = await load();
  assert.equal(d.settings.company, '範例科技股份有限公司');
  for (const c of [...d.customers, ...d.suppliers]) { assert.match(c.address, /^(台北市|新北市|桃園市|新竹市|台中市|台南市|高雄市|宜蘭縣)/); assert.match(c.phone, /^09\d\d-\d{3}-\d{3}$/); }
  assert.ok(d.meta.provinces.includes('台北') && !d.meta.provinces.includes('广东'));
  assert.deepEqual(d.carriers[0].zones[1].provinces, ['澎湖', '金門', '連江']);
  const p = d.products.find(x => x.stock > 20), quote = a => ok('POST', '/api/ship/quote', { address: a }).then(r => r.province);
  for (const [a, want] of [['台北市信義區範例路100號', '台北'], ['臺中市西屯區', '台中'], ['110 台灣台北市信義區', '台北'], ['(880)澎湖縣馬公市', '澎湖'], ['馬祖南竿鄉', '連江'], ['新北市中山路1號', '新北'], ['云林县斗六市', '雲林'], ['王小明 屏東縣恆春鎮', '屏東']]) assert.equal(await quote(a), want, a);
  await ok('POST', '/api/orders/sales/import', { rows: [{ orderNo: 'G1', receiver: '王小明', phone: '0912-345-678', address: '台北市信義區範例路100號', code: p.sku, qty: 1 }] });
  d = await load(); assert.equal(d.sales.find(o => o.importOrderNo === 'G1').address, '台北市信義區範例路100號');
  // Values typed the way the screen shows them.
  const imp = await ok('POST', '/api/stockdocs/import', { rows: [{ doc: 'TW-1', date: d.meta.businessDate, dir: '入庫', type: '採購入庫', sku: p.sku, qty: 2, unit: p.unit, price: 5 }, { doc: 'TW-2', date: d.meta.businessDate, dir: '出庫', type: '領料出庫', sku: p.sku, qty: 1, unit: p.unit }] });
  const types = (await ok('GET', '/api/stockdocs?pageSize=50').catch(() => ({}))).rows?.map(x => x.type) || (await load()).stockDocs.map(x => x.type);
  assert.ok(types.includes('采购入库') && types.includes('领料出库'), JSON.stringify([imp, types]).slice(0, 400));
  await ok('POST', '/api/employees', { name: '工', salary: 30000, status: '在职' });
  const pay = await ok('POST', '/api/payrolls/generate', { month: d.meta.businessDate.slice(0, 7) }); await ok('POST', `/api/payrolls/${pay.id}/pay`, { account: d.accounts[0].id });
  d = await load(); assert.match(d.finance.find(f => f.ref === pay.no).note, /工資發放（\d+ 人 · TWD）/);
});
test('wording: no characters picked from the wrong word', () => {
  const tw = Object.values(JSON.parse(fs.readFileSync(path.join(root, 'src/vendor/i18n-zh-TW.json'), 'utf8')));
  assert.deepEqual(tw.filter(v => /髮(放|生)|隻(影響|能|有|採|記|改|剩)|折幹|[溼]|[會待或補核]籤|籤核|簽位元組|衝抵|維修裝置/.test(v)), []);
});
