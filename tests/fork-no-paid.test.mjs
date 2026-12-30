// Fork guard: upstream's paid features (cloud backup, remote tunnel, activation codes, bundled
// encrypted template presets) and telemetry are removed in this fork and must not come back on sync.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { start } from './helpers/open-api.mjs';

const read = f => fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8');

test('no paid or telemetry endpoints, keys or vendor URLs in the shipped source', () => {
  const server = read('server.js'), html = read('index.html');
  for (const [name, re] of [
    ['cloud API', /\/api\/cloud\//], ['tunnel client', /cloudTunnelStart|tunnelForward/],
    ['cloud backup crypto', /cloudEncrypt|cloudDecrypt|CLOUD_MAGIC/], ['activation route', /\/api\/settings\/redeem/],
    ['feature-unlock public key', /FEATURE_PUBKEY/], ['activation wording', /激活码|XP-XXXX|mod_inventory_lite|hasFeature/], ['AI relay', /\/api\/ai-helper|AI_RELAY/], ['encrypted template vault', /ENCRYPTED_TPL_VAULT|decryptVaultPreset/],
    ['telemetry', /statsTick|STATS_URL|101\.201\.141\.121/], ['upstream cloud/redeem/ping URLs', /zhaoyoucai\.xyz\/(xerp-cloud|xerp\/api\/(redeem|ping))/],
  ]) { assert.doesNotMatch(server, re, 'server.js: ' + name); assert.doesNotMatch(html, re, 'index.html: ' + name); }
  assert.doesNotMatch(html, /data-act="cloud|pageCloud|redeemCode|sRedeemCode/, 'no cloud page or activation UI');
  assert.equal(fs.existsSync(new URL('../cloud', import.meta.url)), false, 'cloud/ relay server removed');
});

test('no upstream author endpoints: feedback, donation and update source point only to this fork', () => {
  const srcDir = new URL('../src/', import.meta.url);
  for (const f of fs.readdirSync(srcDir).filter(f => /\.(js|html)$/.test(f)))
    assert.doesNotMatch(fs.readFileSync(new URL(f, srcDir), 'utf8'), /zhaoyoucai\.xyz/, 'src/' + f + ' must not contact the upstream author site');
  const server = read('server.js'), html = read('index.html');
  assert.doesNotMatch(server, /FEEDBACK_URL|fbPost|fbTick|\/api\/feedback/, 'feedback to the author removed');
  assert.doesNotMatch(html, /pageFeedback|tipModal|WECHAT_PAY|请作者喝杯咖啡/, 'feedback page and donation removed');
  assert.match(server, /UPDATE_REPO = \(process\.env\.XERP_UPDATE_REPO \|\| 'wartw\/x\.erp'\)/);
  assert.match(server, /if \(!u\.href\.startsWith\(UPDATE_PKG_PREFIX\)/, 'packages must be this repo\'s release assets');
  assert.doesNotMatch(server, /UPDATE_HOSTS/);
  const android = fs.readFileSync(new URL('../android/src/com/xerp/client/MainActivity.java', import.meta.url), 'utf8');
  assert.doesNotMatch(android, /zhaoyoucai\.xyz/);
  assert.match(android, /UPDATE_REPO = "wartw\/x\.erp"/);
  assert.match(android, /url\.startsWith\(UPDATE_PKG_PREFIX\)/);
  // fork: the 行動版 app (android-mobile, upstream 3.1.0) follows the same rule.
  const mobile = fs.readFileSync(new URL('../android-mobile/src/com/xerp/mobile/MainActivity.java', import.meta.url), 'utf8');
  assert.doesNotMatch(mobile, /zhaoyoucai\.xyz/);
  assert.match(mobile, /UPDATE_REPO = "wartw\/x\.erp"/);
  assert.match(mobile, /url\.startsWith\(UPDATE_PKG_PREFIX\)/);
  const manifest = JSON.parse(fs.readFileSync(new URL('../updates.json', import.meta.url), 'utf8'));
  for (const p of Object.values(manifest.packages)) {
    for (const u of [p.url, ...(p.offline || [])].filter(Boolean)) assert.ok(u.startsWith('https://github.com/wartw/x.erp/releases/download/'), u);
    if (p.image) assert.doesNotMatch(p.image, /zyc009234/i);
  }
  assert.equal(fs.existsSync(new URL('../payrelay', import.meta.url)), false, 'paid-cloud payment relay app removed');
});

test('distribution stays on this fork\'s GitHub: GHCR only, own releases, own FnDepot source', () => {
  const root = new URL('../', import.meta.url), readRoot = f => fs.readFileSync(new URL(f, root), 'utf8');
  for (const f of ['.github/workflows/docker.yml', '.github/workflows/windows.yml', '.github/workflows/android.yml', '.github/workflows/android-scanner.yml',
    'docker-compose.yml', 'Dockerfile', 'unraid/xerp.xml', 'windows/xerp.iss', 'windows/build-windows.ps1', 'tools/fnpack.mjs', 'tools/updates.mjs', 'fnpack.json', 'updates.json'])
    assert.doesNotMatch(readRoot(f), /zhaoyoucai\.xyz|zyc009234|101\.201\.141\.121/i, f + ' must not point at the upstream author');
  const docker = readRoot('.github/workflows/docker.yml');
  assert.match(docker, /IMAGE: ghcr\.io\/wartw\/xerp/);
  assert.doesNotMatch(docker, /docker\.io|HUB_IMAGE|DOCKERHUB/, 'images are not pushed to Docker Hub');
  const src = JSON.parse(readRoot('fnpack.json'));
  assert.equal(src.apps.xerp.maintainer_url, 'https://github.com/wartw/x.erp');
  for (const r of Object.values(src.apps.xerp.releases)) assert.ok(r.packages.all.download_url.startsWith('https://github.com/wartw/x.erp/releases/download/'));
});

test('paid endpoints are gone at runtime, and what upstream sells works without a code', async t => {
  const h = await start(); t.after(() => h.close());
  for (const [m, u] of [['GET', '/api/cloud/status'], ['POST', '/api/cloud/activate'], ['POST', '/api/settings/redeem']])
    assert.equal((await h.admin(m, u, m === 'POST' ? { code: 'XP-AAAA-BBBB-CCCC' } : undefined)).status, 404, u);
  const d = await h.ok('GET', '/api/data');
  assert.equal('features' in d.settings, false); assert.equal('featureDetails' in d.settings, false); assert.equal('deviceCode' in d.settings, false);
  const r = await h.admin('PUT', '/api/settings/print', { kind: 'sales', tpl: { preprint: true } });
  assert.equal(r.status, 200, 'pre-printed templates are built in');
  assert.deepEqual(d.settings.workspaceProfile.available.map(x => x.id), ['inventory_lite'], 'the slim workspace is built in');
});
