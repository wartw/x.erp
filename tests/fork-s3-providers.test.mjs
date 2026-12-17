// Fork: S3 provider presets for the off-site backup (AWS S3, Cloudflare R2, Vultr Object Storage, custom).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const B = createRequire(import.meta.url)('../src/backup-offsite.js');
const norm = s3 => B.normalize({ passphrase: 'backup pass 123', s3: { enabled: true, bucket: 'erp-bak', accessKey: 'AK', secretKey: 'SK', ...s3 } }).s3;

test('AWS S3: regional endpoint, virtual-hosted addressing', () => {
  const s = norm({ provider: 'aws', region: 'ap-northeast-1' });
  assert.equal(s.endpoint, 'https://s3.ap-northeast-1.amazonaws.com'); assert.equal(s.region, 'ap-northeast-1'); assert.equal(s.pathStyle, false);
  const t = B.s3Target(s, 'x-erp/a.xbk', {});
  assert.equal(t.host, 'erp-bak.s3.ap-northeast-1.amazonaws.com'); assert.equal(t.canonicalUri, '/x-erp/a.xbk');
  assert.equal(norm({ provider: 'aws', region: 'nowhere-1' }).region, 'ap-northeast-1', 'unknown region falls back');
});

test('Cloudflare R2: account endpoint, region auto, jurisdictions', () => {
  const id = '0123456789abcdef0123456789abcdef';
  const s = norm({ provider: 'r2', accountId: id.toUpperCase() });
  assert.equal(s.endpoint, `https://${id}.r2.cloudflarestorage.com`); assert.equal(s.region, 'auto'); assert.equal(s.pathStyle, true);
  assert.equal(B.s3Target(s, 'k', {}).host, `${id}.r2.cloudflarestorage.com`);
  assert.equal(norm({ provider: 'r2', accountId: id, jurisdiction: 'eu' }).endpoint, `https://${id}.eu.r2.cloudflarestorage.com`);
  assert.throws(() => norm({ provider: 'r2', accountId: 'not-an-id' }), /32/);
  assert.throws(() => norm({ provider: 'r2', accountId: '' }), /S3/, 'enabled without an account ID is refused');
});

test('Vultr Object Storage: location hostname', () => {
  const s = norm({ provider: 'vultr', vultrHost: 'sgp1' });
  assert.equal(s.endpoint, 'https://sgp1.vultrobjects.com'); assert.equal(s.pathStyle, true);
  assert.equal(B.s3Target(s, 'k', {}).host, 'sgp1.vultrobjects.com');
  assert.throws(() => norm({ provider: 'vultr', vultrHost: 'x.evil.com' }), /Vultr/);
});

test('custom (and settings saved before presets) keep what was typed', () => {
  const s = norm({ endpoint: 'https://minio.local:9000', region: 'home', pathStyle: true });
  assert.equal(s.provider, 'custom'); assert.equal(s.endpoint, 'https://minio.local:9000'); assert.equal(s.region, 'home');
});
