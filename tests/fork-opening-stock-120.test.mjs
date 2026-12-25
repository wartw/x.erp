// Fork (ported from upstream #120): opening stock (期初库存) must count as opening balance (期初结存),
// not as period inbound (本期入库), in stockSummary, the material-detail ledger, and the account ledger.
// Upstream's own test evaluates buildMaterialDetailSummary(), a material-detail-report function the fork
// does not yet have (belongs to a later batch), so this fork test verifies the fix is wired in all paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const HTML = fs.readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');

test('#120 opening-stock fix is wired: isOpeningLog + exclude from period inbound', () => {
  // the helper that identifies an opening-stock log
  assert.match(HTML, /const isOpeningLog = l => \['期初库存', '期初入库', '期初冲回'\]\.includes\(l\.kind\);/);
  // stockSummary: an opening log seeds the opening balance (costBegin) instead of period inbound
  assert.match(HTML, /if \(isOpeningLog\(l\)\) \{ openQ \+= l\.qty;.*if \(costBegin == null && l\.costAfter != null\) costBegin = l\.costAfter; \}/);
  // material-detail log list: opening logs are filtered out of the period rows
  assert.match(HTML, /\.filter\(l => l\.date >= from && l\.date <= to && !isOpeningLog\(l\)/);
  // the opening log still seeds the begin cost when scoped to another warehouse
  assert.match(HTML, /isOpeningLog\(l\) && costBegin == null/);
});
