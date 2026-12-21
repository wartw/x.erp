// Fork (req 9): a configurable profit rate used only for a "cost + profit" reference price shown
// alongside the stored price (in products and sales orders). It is a setting; it never rewrites prices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers/audit-v2182.mjs';

test('profitMarkup setting round-trips, validates range, and clears', async t => {
  const h = await setup(t);
  await h.ok('PUT', '/api/settings', { profitMarkup: 11 });
  assert.equal((await h.ok('GET', '/api/data')).settings.profitMarkup, 11, 'saved and exposed to the UI');

  assert.equal((await h.admin('PUT', '/api/settings', { profitMarkup: 150 })).status, 400, 'over 100 rejected');
  assert.equal((await h.admin('PUT', '/api/settings', { profitMarkup: -1 })).status, 400, 'negative rejected');
  assert.equal((await h.ok('GET', '/api/data')).settings.profitMarkup, 11, 'a rejected write leaves the value unchanged');

  await h.ok('PUT', '/api/settings', { profitMarkup: '' });
  assert.equal((await h.ok('GET', '/api/data')).settings.profitMarkup, undefined, 'empty clears it');
});
