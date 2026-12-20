// Fork: real client IP behind a reverse proxy / Docker bridge (AGENTS.md req 1 IP fix).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CI = require(path.join(root, 'src', 'client-ip.js'));

const TRUST = { XERP_TRUST_PROXY: '1' };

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

test('trust is opt-in: by default proxy headers are ignored, only the stripped peer is used', () => {
  const headers = { 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '5.6.7.8' };
  // trusted-looking private peer, but no XERP_TRUST_PROXY -> headers ignored (anti-spoofing)
  assert.equal(CI.resolveClientIp(headers, '::ffff:172.17.0.1', {}), '172.17.0.1');
  assert.equal(CI.resolveClientIp(headers, '127.0.0.1', {}), '127.0.0.1');
});

test('untrusted (public) peer: proxy headers are ignored even with XERP_TRUST_PROXY=1', () => {
  const headers = { 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '5.6.7.8' };
  assert.equal(CI.resolveClientIp(headers, '203.0.113.9', TRUST), '203.0.113.9');
});

test('behind the Docker bridge with trust enabled: CF-Connecting-IP wins', () => {
  const headers = { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '203.0.113.9, 172.17.0.1' };
  assert.equal(CI.resolveClientIp(headers, '::ffff:172.17.0.1', TRUST), '203.0.113.9');
});

test('no CF header: X-Forwarded-For leftmost non-private is used (trust enabled)', () => {
  const headers = { 'x-forwarded-for': '203.0.113.9, 10.0.0.5, 172.17.0.1' };
  assert.equal(CI.resolveClientIp(headers, '172.17.0.1', TRUST), '203.0.113.9');
});

test('X-Forwarded-For all private: leftmost is used (intranet, trust enabled)', () => {
  const headers = { 'x-forwarded-for': '192.168.1.20, 172.17.0.1' };
  assert.equal(CI.resolveClientIp(headers, '172.17.0.1', TRUST), '192.168.1.20');
});

test('trusted peer but no proxy headers: falls back to the peer, stripped', () => {
  assert.equal(CI.resolveClientIp({}, '::ffff:127.0.0.1', TRUST), '127.0.0.1');
});

test('extra trusted proxy prefixes via env (no XERP_TRUST_PROXY needed)', () => {
  const env = { XERP_TRUST_PROXY_IPS: '198.51.100.' };
  assert.equal(CI.resolveClientIp({ 'cf-connecting-ip': '203.0.113.9' }, '198.51.100.7', env), '203.0.113.9');
  // same peer without the env entry is untrusted
  assert.equal(CI.resolveClientIp({ 'cf-connecting-ip': '203.0.113.9' }, '198.51.100.7', {}), '198.51.100.7');
});

test('garbage header values are rejected (trust enabled)', () => {
  const headers = { 'cf-connecting-ip': 'not an ip', 'x-forwarded-for': 'also bad, 203.0.113.9' };
  assert.equal(CI.resolveClientIp(headers, '172.17.0.1', TRUST), '203.0.113.9');
});
