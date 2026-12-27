// Fork: clock-in verification by GPS geofence, company Wi-Fi or NFC tag (off by default).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers/audit-v2182.mjs';

const allModules = async h => h.ok('PUT', '/api/settings', { modules: Object.keys((await h.ok('GET', '/api/data')).meta.modules) });
const RULES = {
  enabled: true, methods: { gps: true, wifi: true, nfc: true }, maxAccuracy: 80,
  sites: [{ name: '台北總公司', lat: 25.0330, lng: 121.5654, radius: 150 }],
  wifi: [{ name: '辦公室', ssid: 'XERP-Office', bssid: 'AA-BB-CC-DD-EE-FF' }, { name: '倉庫', ssid: 'XERP-WH' }],
  nfcTags: [{ name: '大門', id: '04:A2:3B:1C:5D:80' }]
};

test('punch without rules keeps working; rules off by default', async t => {
  const h = await setup(t); await allModules(h);
  const u = await h.user([]);
  const p = await h.ok('POST', '/api/punch', {}, u.token);
  assert.equal(p.type, 'in'); assert.equal(p.method, undefined);
});

test('only admin can save punch rules; non-admins never see places, networks or tag ids', async t => {
  const h = await setup(t); await allModules(h);
  const u = await h.user(['hr']);
  assert.equal((await h.admin('PUT', '/api/settings/punch-rules', RULES, u.token)).status, 403);
  const r = await h.ok('PUT', '/api/settings/punch-rules', RULES);
  assert.deepEqual(r.active, ['gps', 'wifi', 'nfc']);
  assert.equal(r.punchRules.wifi[0].bssid, 'aa:bb:cc:dd:ee:ff');
  assert.equal(r.punchRules.nfcTags[0].id, '04A23B1C5D80');
  const mine = (await h.ok('GET', '/api/data', undefined, u.token)).settings.punchRules;
  assert.deepEqual(mine.active, ['gps', 'wifi', 'nfc']);
  assert.equal(mine.sites, undefined); assert.equal(mine.wifi, undefined); assert.equal(mine.nfcTags, undefined);
  const adm = (await h.ok('GET', '/api/data')).settings.punchRules;
  assert.equal(adm.sites.length, 1);
});

test('punch must pass one active method; record keeps how it passed', async t => {
  const h = await setup(t); await allModules(h);
  await h.ok('PUT', '/api/settings/punch-rules', RULES);
  const u = await h.user([]);
  const bad = await h.admin('POST', '/api/punch', {}, u.token);
  assert.equal(bad.status, 403); assert.match(bad.data.error, /(验证|驗證)未通过|驗證未通過/);
  // far away
  assert.equal((await h.admin('POST', '/api/punch', { verify: { gps: { lat: 22.6273, lng: 120.3014, accuracy: 10 } } }, u.token)).status, 403);
  // mock location and poor accuracy are refused
  assert.equal((await h.admin('POST', '/api/punch', { verify: { gps: { lat: 25.0331, lng: 121.5655, accuracy: 10, mock: true } } }, u.token)).status, 403);
  assert.equal((await h.admin('POST', '/api/punch', { verify: { gps: { lat: 25.0331, lng: 121.5655, accuracy: 500 } } }, u.token)).status, 403);
  const g = await h.ok('POST', '/api/punch', { verify: { gps: { lat: 25.0335, lng: 121.5657, accuracy: 20 } } }, u.token);
  assert.equal(g.method, 'gps'); assert.equal(g.site, '台北總公司'); assert.ok(g.distance < 150);
  // Wi-Fi: BSSID wins when configured, so a same-name hotspot elsewhere is refused
  assert.equal((await h.admin('POST', '/api/punch', { verify: { wifi: { ssid: '"XERP-Office"', bssid: '11:22:33:44:55:66' } } }, u.token)).status, 403);
  const w = await h.ok('POST', '/api/punch', { verify: { wifi: { ssid: '"XERP-Office"', bssid: 'aa:bb:cc:dd:ee:ff' } } }, u.token);
  assert.equal(w.method, 'wifi'); assert.equal(w.wifiName, '辦公室');
  const w2 = await h.ok('POST', '/api/punch', { verify: { wifi: { ssid: 'XERP-WH' } } }, u.token);
  assert.equal(w2.method, 'wifi');
  // NFC
  assert.equal((await h.admin('POST', '/api/punch', { verify: { nfc: { id: 'DEADBEEF00' } } }, u.token)).status, 403);
  const n = await h.ok('POST', '/api/punch', { verify: { nfc: { id: '04a23b1c5d80' } } }, u.token);
  assert.equal(n.method, 'nfc'); assert.equal(n.nfcTag, '大門');
});

test('a method switched on without places/networks/tags does not lock everyone out', async t => {
  const h = await setup(t); await allModules(h);
  await h.ok('PUT', '/api/settings/punch-rules', { enabled: true, methods: { nfc: true }, nfcTags: [] });
  const u = await h.user([]);
  assert.equal((await h.ok('POST', '/api/punch', {}, u.token)).type, 'in');
  await h.ok('PUT', '/api/settings/punch-rules', { ...RULES, enabled: false });
  assert.equal((await h.ok('POST', '/api/punch', {}, u.token)).type, 'out');
});
