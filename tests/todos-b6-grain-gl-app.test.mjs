import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { start } from './helpers/open-api.mjs';

test('#247 grain invoicing: purchase/drying/settlement single & multi-doc linking, unapproved guard & delete block', async () => {
  const h = await start();
  try {
    await h.ok('PUT', '/api/settings', {
      modules: ['inventory', 'products', 'parties', 'finance', 'agri'],
      agriApproval: { farm: false, grain: false }
    });
    const prod = await h.ok('POST', '/api/products', { sku: 'G100', name: '玉米', unit: 'kg', cost: 2, price: 3 });
    const wh = (await h.ok('GET', '/api/data')).data.warehouses[0];
    const g1 = await h.ok('POST', '/api/graindocs', {
      dir: 'in', productId: prod.id, wh: wh.id, farmerName: '粮户甲', categories: ['烘干'],
      grossWeight: 1500, tareWeight: 500, unitPrice: 2, moisture: 20, stdMoisture: 14, grainType: 'wet'
    });
    const g2 = await h.ok('POST', '/api/graindocs', {
      dir: 'in', productId: prod.id, wh: wh.id, farmerName: '粮户甲', categories: ['烘干'],
      grossWeight: 2500, tareWeight: 500, unitPrice: 2, moisture: 20, stdMoisture: 14, grainType: 'wet'
    });

    // Drying settlements: d1 pending (blocked), d2 approved (allowed)
    const d1 = await h.ok('POST', '/api/drying-settlements', { docIds: [g1.id], partyName: '烘干厂A', rate: 100, rateUnit: '元/吨' });
    const d2 = await h.ok('POST', '/api/drying-settlements', { docIds: [g2.id], partyName: '烘干厂A', rate: 100, rateUnit: '元/吨' });

    const blockPending = await h.admin('POST', '/api/invoices', {
      dir: 'out', invNo: 'INV-DRY-P', partyName: '烘干厂A', amount: d1.totalAmount, status: '已开具',
      orderLinks: [{ orderKind: 'drying', orderId: d1.id }]
    });
    assert.equal(blockPending.status, 400);
    assert.match(blockPending.data.error, /待审核/);

    // Approve both drying settlements and issue ONE merged invoice
    await h.ok('POST', `/api/drying-settlements/${d1.id}/approve`, {});
    await h.ok('POST', `/api/drying-settlements/${d2.id}/approve`, {});
    const totalDry = +(d1.totalAmount + d2.totalAmount).toFixed(2);
    const invMerge = await h.ok('POST', '/api/invoices', {
      dir: 'out', invNo: 'INV-DRY-MERGE-01', invType: '增值税专用发票', taxRate: 9,
      partyName: '烘干厂A', amount: totalDry, status: '已开具',
      orderLinks: [{ orderKind: 'drying', orderId: d1.id }, { orderKind: 'drying', orderId: d2.id }]
    });
    assert.equal(invMerge.orderLinks.length, 2);

    // Grain purchase invoice (in)
    const invGrain = await h.ok('POST', '/api/invoices', {
      dir: 'in', invNo: 'INV-GR-01', invType: '农产品收购发票', taxRate: 9,
      partyName: '粮户甲', amount: g1.totalAmount, status: '已收票',
      orderLinks: [{ orderKind: 'grain', orderId: g1.id }]
    });
    assert.equal(invGrain.dir, 'in');

    // Status API reflects 已开票 accurately
    const st = await h.ok('GET', '/api/grain/invoice-status');
    assert.equal(st.drying[d1.id].invStatus, '已开票');
    assert.equal(st.drying[d2.id].invStatus, '已开票');
    assert.equal(st.drying[d1.id].invoices[0].taxRate, 9);
    assert.equal(st.grain[g1.id].invStatus, '已开票');

    // Deleting drying settlement blocked while active invoice links to it
    const delBlocked = await h.admin('DELETE', `/api/drying-settlements/${d1.id}`);
    assert.equal(delBlocked.status, 409);
  } finally {
    await h.close();
  }
});

test('#221 GL split: small/general books, delete empty vs posted guard, opening trial balance, voucher attachments & intangible asset amortization', async () => {
  const h = await start();
  try {
    await h.ok('PUT', '/api/settings', { modules: ['inventory', 'products', 'finance', 'reports'] });
    const b1 = await h.ok('POST', '/api/accounting/books', { code: 'BSMALL', name: '小企业账', standard: 'small', startDate: '2026-01-01', idempotencyKey: 'gl-b6-b1' });
    const b2 = await h.ok('POST', '/api/accounting/books', { code: 'BGEN', name: '企业准则账', standard: 'general', startDate: '2026-01-01', idempotencyKey: 'gl-b6-b2' });
    assert.equal(b1.standard, 'small');
    assert.equal(b2.standard, 'general');

    const subsGen = await h.ok('GET', `/api/accounting/books/${b2.id}/subjects`);
    assert.ok(subsGen.some(s => s.code === '1701' && s.name === '无形资产'));
    assert.ok(subsGen.some(s => s.code === '1101' && s.name === '交易性金融资产'));

    // Set balanced opening balances on b2 and verify reflected in report & balance sheet
    const obPut = await h.ok('PUT', `/api/accounting/books/${b2.id}/opening-balances`, {
      idempotencyKey: 'gl-b6-ob1',
      items: [
        { subjectCode: '1002', debitCents: 100000, creditCents: 0 },
        { subjectCode: '4001', debitCents: 0, creditCents: 100000 }
      ]
    });
    assert.equal(obPut.balanced, true);
    const st = await h.ok('GET', `/api/accounting/books/${b2.id}/statements?from=2026-01-01&to=2026-12-31`);
    assert.equal(st.balance.balanced, true);
    assert.equal(st.balance.totalAssetsCents, 100000);

    // Open period on b2, create intangible asset, run depreciation/amortization with autoVoucher
    await h.ok('POST', `/api/accounting/books/${b2.id}/periods`, { start: '2026-12-01', end: '2026-12-31', idempotencyKey: 'gl-b6-p1' });
    const ia = await h.ok('POST', '/api/fixed-assets', { assetKind: 'intangible', name: 'ERP软件著作权', category: '软件专利', origValue: 60000, buyDate: '2026-12-01' });
    assert.equal(ia.assetKind, 'intangible');
    assert.equal(ia.lifeMonths, 60);
    const dep = await h.ok('POST', '/api/fixed-assets/depreciate', { month: '2026-12', autoVoucher: true, bookId: b2.id });
    assert.equal(dep.intangAmort, 1000);
    assert.ok(dep.voucherId);

    // Voucher attachment upload works via document-files
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const up = await h.ok('POST', `/api/document-files/glVouchers/${dep.voucherId}`, { idempotencyKey: 'gl-b6-att-001', files: [{ name: 'amort.png', data: png }] });
    assert.equal(up.length, 1);

    // Delete empty book b1 succeeds; last remaining book b2 blocked (409)
    await h.ok('DELETE', `/api/accounting/books/${b1.id}`);
    const delLast = await h.admin('DELETE', `/api/accounting/books/${b2.id}`);
    assert.equal(delLast.status, 409);
  } finally {
    await h.close();
  }
});

test('#243 server history: each native client keeps its own storage (fork: no HarmonyOS client)', () => {
  // Static isolation audit across all 3 native client trees
  const classic = fs.readFileSync(new URL('../android/src/com/xerp/client/MainActivity.java', import.meta.url), 'utf8');
  const mobile = fs.readFileSync(new URL('../android-mobile/src/com/xerp/mobile/MainActivity.java', import.meta.url), 'utf8');
  const scanner = fs.readFileSync(new URL('../android-scanner/src/com/xerp/scanner/AppStore.java', import.meta.url), 'utf8');
  assert.match(classic, /getSharedPreferences\("xerp"/);
  assert.match(mobile, /getSharedPreferences\("xerp_mobile"/);
  assert.match(scanner, /getSharedPreferences\("xerp_scanner"/);
  for (const s of [classic, mobile]) {
    assert.match(s, /MAX_SERVER_HISTORY = 8/);
    assert.match(s, /tryAutoSwitchHistory/);
    assert.match(s, /autoSwitchAttempted/);
  }
  assert.match(scanner, /serverTokens/);
  assert.match(scanner, /pickAutoSwitchUrl/);
});
