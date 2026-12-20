// Fork: real client IP behind a reverse proxy / Docker bridge (AGENTS.md req 1 IP fix).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CI = require(path.join(root, 'src', 'client-ip.js'));

test('strips ::ffff: IPv4-mapped prefix everywhere', () => {
  assert.equal(CI.stripMapped('::ffff:172.17.0.1'), '172.17.0.1');
  assert.equal(CI.stripMapped('::ffff:127.0.0.1'), '127.0.0.1');
  assert.equal(CI.stripMapped('203.0.113.9'), '203.0.113.9');
  assert.equal(CI.stripMapped(undefined), '');
});

test('private / loopback / bridge addresses are recognised', () => {
  for (const ip of ['127.0.0.1', '::1', '10.1.2.3', '192.168.0.9', '172.17.0.1', '::ffff:172.17.0.1', '169.254.1.1'])
    assert.equal(CI.isPrivateIp(ip), true, ip + ' should be private');
  for (const ip of ['203.0.113.9', '8.8.8.8', '1.1.1.1'])
    assert.equal(CI.isPrivateIp(ip), false, ip + ' should be public');
});

test('untrusted (public) peer: proxy headers are ignored to prevent spoofing', () => {
  const headers = { 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '5.6.7.8' };
  assert.equal(CI.resolveClientIp(headers, '203.0.113.9'), '203.0.113.9');
});

test('behind the Docker bridge: CF-Connecting-IP wins', () => {
  const headers = { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '203.0.113.9, 172.17.0.1' };
  assert.equal(CI.resolveClientIp(headers, '::ffff:172.17.0.1'), '203.0.113.9');
});

test('no CF header: X-Forwarded-For leftmost non-private is used', () => {
  const headers = { 'x-forwarded-for': '203.0.113.9, 10.0.0.5, 172.17.0.1' };
  assert.equal(CI.resolveClientIp(headers, '172.17.0.1'), '203.0.113.9');
});

test('X-Forwarded-For all private: leftmost is used (intranet)', () => {
  const headers = { 'x-forwarded-for': '192.168.1.20, 172.17.0.1' };
  assert.equal(CI.resolveClientIp(headers, '172.17.0.1'), '192.168.1.20');
});

test('trusted peer but no proxy headers: falls back to the peer, stripped', () => {
  assert.equal(CI.resolveClientIp({}, '::ffff:127.0.0.1'), '127.0.0.1');
});

test('extra trusted proxy prefixes via env', () => {
  const env = { XERP_TRUST_PROXY_IPS: '198.51.100.' };
  assert.equal(CI.resolveClientIp({ 'cf-connecting-ip': '203.0.113.9' }, '198.51.100.7', env), '203.0.113.9');
  // same peer without the env entry is untrusted
  assert.equal(CI.resolveClientIp({ 'cf-connecting-ip': '203.0.113.9' }, '198.51.100.7', {}), '198.51.100.7');
});

test('garbage header values are rejected', () => {
  const headers = { 'cf-connecting-ip': 'not an ip', 'x-forwarded-for': 'also bad, 203.0.113.9' };
  assert.equal(CI.resolveClientIp(headers, '172.17.0.1'), '203.0.113.9');
});
