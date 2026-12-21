'use strict';
// Fork (see AGENTS.md): derive the real client IP when the server sits behind a reverse proxy
// (Cloudflare, nginx, Caddy) or a Docker bridge. Without this, requests record the proxy address
// (e.g. ::ffff:172.17.0.1 on the Docker bridge) instead of the real visitor.
//
// Shared by portal.js and server.js so that login logging, sign/approval audit and punch-clock
// all record the same, correct source IP.
//
// Precedence (only when the direct peer is a trusted proxy):
//   1. CF-Connecting-IP   (Cloudflare sets this authoritatively and strips client-supplied copies)
//   2. X-Forwarded-For    leftmost non-private address (the original client)
//   3. socket remoteAddress
// The ::ffff: IPv4-mapped prefix is always stripped.
//
// Trusting proxy headers is OPT-IN, to avoid header spoofing from a directly-connecting client:
//   - XERP_TRUST_PROXY=1       trusts a private / loopback / Docker-bridge peer (reverse proxy in front)
//   - XERP_TRUST_PROXY_IPS=... extra exact IPs or string prefixes to trust (comma-separated)
// With neither set (the default) no peer is trusted and the stripped socket address is used as-is;
// behind Cloudflare / nginx / a Docker bridge, set XERP_TRUST_PROXY=1 to record the real client IP.

// Strip the IPv6-mapped IPv4 prefix: ::ffff:1.2.3.4 -> 1.2.3.4
function stripMapped(ip) {
  return String(ip == null ? '' : ip).trim().replace(/^::ffff:/i, '');
}

// Private / loopback / link-local address: an internal hop we treat as a trusted proxy by default.
function isPrivateIp(ip) {
  const a = stripMapped(ip).toLowerCase();
  if (!a) return false;
  if (a === '::1' || a === '127.0.0.1' || a === '0.0.0.0' || a === '::') return true;
  if (/^127\./.test(a)) return true;                       // loopback
  if (/^10\./.test(a)) return true;                        // 10.0.0.0/8
  if (/^192\.168\./.test(a)) return true;                  // 192.168.0.0/16
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(a)) return true;   // 172.16.0.0/12 (incl. Docker bridge 172.17)
  if (/^169\.254\./.test(a)) return true;                  // link-local
  if (/^(fe80:|fc|fd)/.test(a)) return true;               // IPv6 link-local / unique-local
  return false;
}

// Extra trusted-proxy prefixes from the environment (or an explicit list), matched as a string prefix
// on the stripped address. Empty by default.
function extraTrusted(env) {
  const raw = (env && env.XERP_TRUST_PROXY_IPS) || '';
  return String(raw).split(',').map(s => s.trim()).filter(Boolean);
}

// Is the direct socket peer allowed to speak for the client via proxy headers?
// Trust is OPT-IN so that forged headers from a directly-connecting client are never believed:
//   - XERP_TRUST_PROXY=1 trusts a private / loopback / Docker-bridge peer (a reverse proxy in front)
//   - XERP_TRUST_PROXY_IPS lists extra exact IPs or string prefixes to trust (e.g. a public proxy)
// With neither set (the default) no peer is trusted and proxy headers are ignored.
function peerIsTrustedProxy(peer, env) {
  const a = stripMapped(peer);
  if (!a) return false;
  const e = env || {};
  for (const p of extraTrusted(e)) if (a === p || a.startsWith(p)) return true;
  if (e.XERP_TRUST_PROXY === '1' && isPrivateIp(a)) return true;
  return false;
}

// Basic sanity for a value pulled out of a header.
function looksLikeIp(ip) {
  const a = stripMapped(ip);
  if (!a || a.length > 64) return false;
  return /^[0-9a-f:.]+$/i.test(a);
}

// Resolve the real client IP for a Node http request.
//   headers: a plain headers object (keys lower-cased, as Node delivers them)
//   peer:    req.socket.remoteAddress
// Returns the stripped address, or '' if nothing usable.
function resolveClientIp(headers, peer, env) {
  const e = env || process.env;
  const h = headers || {};
  const sock = stripMapped(peer);
  if (!peerIsTrustedProxy(peer, e)) return sock; // untrusted peer: never believe spoofable headers
  // 1. Cloudflare
  const cf = stripMapped(h['cf-connecting-ip']);
  if (cf && looksLikeIp(cf)) return cf;
  // 2. X-Forwarded-For: leftmost non-private, else leftmost
  const xff = String(h['x-forwarded-for'] || '').split(',').map(s => stripMapped(s)).filter(looksLikeIp);
  if (xff.length) {
    const client = xff.find(ip => !isPrivateIp(ip));
    return client || xff[0];
  }
  // 3. direct peer
  return sock;
}

module.exports = { stripMapped, isPrivateIp, peerIsTrustedProxy, resolveClientIp };
