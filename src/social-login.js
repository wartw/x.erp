'use strict';
// Fork (see AGENTS.md): sign in with Google / LINE / Facebook, BIND-ONLY. A third-party account can only be
// used to sign in once it has been linked from inside an already-authenticated session; there is no
// self-registration — an unknown third-party identity is refused. Linking requires the account to already
// have a second factor (enforced by the caller via auth-policy.canLinkSocial). These are the only outbound
// connections this module makes, all to the provider the operator configured, and all off by default.
//
// Flow (the device fingerprint lives in the browser, so the server never auto-completes a redirect):
//   1) browser hits /api/portal/social/<p>/start  -> 302 to the provider's consent page (state kept server-side)
//   2) provider redirects back to /api/portal/social/<p>/callback?code&state
//        the server exchanges the code for the identity, stores a short-lived TICKET, and 302s back to the
//        app with #social_ticket=<id> (bind tickets add &bind=1)
//   3) the browser reads the ticket and POSTs it to /api/portal/social/login (with login extras) or
//        /api/portal/social/bind (while signed in) — where 2FA and device checks happen.
const crypto = require('node:crypto');

class SocialError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

// Provider definitions. Endpoints are overridable by env for tests (never used in production).
const PROVIDERS = {
  google: {
    label: 'Google', scope: 'openid email profile', idToken: true,
    authUrl: () => process.env.XERP_GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: () => process.env.XERP_GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
  },
  line: {
    label: 'LINE', scope: 'openid profile', idToken: true,
    authUrl: () => process.env.XERP_LINE_AUTH_URL || 'https://access.line.me/oauth2/v2.1/authorize',
    tokenUrl: () => process.env.XERP_LINE_TOKEN_URL || 'https://api.line.me/oauth2/v2.1/token',
  },
  facebook: {
    label: 'Facebook', scope: 'public_profile', idToken: false,
    authUrl: () => process.env.XERP_FACEBOOK_AUTH_URL || 'https://www.facebook.com/v19.0/dialog/oauth',
    tokenUrl: () => process.env.XERP_FACEBOOK_TOKEN_URL || 'https://graph.facebook.com/v19.0/oauth/access_token',
    meUrl: () => process.env.XERP_FACEBOOK_ME_URL || 'https://graph.facebook.com/v19.0/me',
  },
};
const PROVIDER_IDS = Object.keys(PROVIDERS);
const isProvider = p => Object.prototype.hasOwnProperty.call(PROVIDERS, p);

// Decode a JWT payload WITHOUT verifying the signature. This is safe here because the id_token is obtained by
// a direct server-to-server TLS call to the provider's own token endpoint using the client secret — the
// channel, not the signature, is the trust anchor (Google and LINE both document this for the code flow).
function jwtPayload(tok) {
  const parts = String(tok || '').split('.');
  if (parts.length < 2) throw new SocialError('第三方登录响应格式不正确', 502);
  try { return JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); }
  catch { throw new SocialError('第三方登录响应格式不正确', 502); }
}

function createSocialLogin({ db, log = () => {}, fetchImpl } = {}) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  db.exec(`
    CREATE TABLE IF NOT EXISTS social_binding (provider TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '', created TEXT NOT NULL, PRIMARY KEY (provider, subject));
    CREATE INDEX IF NOT EXISTS social_binding_user ON social_binding(user_id);
    CREATE TABLE IF NOT EXISTS social_conf (k TEXT PRIMARY KEY, v TEXT NOT NULL);`);
  const Q = {
    getBind: db.prepare('SELECT user_id FROM social_binding WHERE provider = ? AND subject = ?'),
    ofUser: db.prepare('SELECT provider, email, created FROM social_binding WHERE user_id = ? ORDER BY provider'),
    insBind: db.prepare('INSERT INTO social_binding (provider, subject, user_id, email, created) VALUES (?,?,?,?,?) ' +
      'ON CONFLICT(provider, subject) DO UPDATE SET user_id = excluded.user_id, email = excluded.email'),
    delBind: db.prepare('DELETE FROM social_binding WHERE provider = ? AND user_id = ?'),
    userHas: db.prepare('SELECT 1 FROM social_binding WHERE provider = ? AND user_id = ? LIMIT 1'),
    getConf: db.prepare('SELECT v FROM social_conf WHERE k = ?'),
    setConf: db.prepare('INSERT INTO social_conf (k, v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'),
  };

  function conf() {
    const out = {};
    for (const p of PROVIDER_IDS) {
      let c = {}; try { c = JSON.parse(Q.getConf.get(p)?.v || '{}'); } catch {}
      out[p] = { enabled: !!c.enabled && !!c.clientId && !!c.clientSecret, clientId: String(c.clientId || ''), clientSecret: String(c.clientSecret || '') };
    }
    return out;
  }
  const mask = s => s ? '•'.repeat(Math.min(8, String(s).length)) : '';
  // What the admin settings page sees: secrets masked.
  function adminConf() {
    const c = conf(), out = {};
    for (const p of PROVIDER_IDS) out[p] = { label: PROVIDERS[p].label, enabled: c[p].enabled, clientId: c[p].clientId, clientSecret: mask(c[p].clientSecret) };
    return out;
  }
  // What the login page sees: only which providers are usable.
  function publicConf() { const c = conf(); return PROVIDER_IDS.filter(p => c[p].enabled).map(p => ({ id: p, label: PROVIDERS[p].label })); }

  function saveConf(input) {
    const b = input || {};
    for (const p of PROVIDER_IDS) {
      if (!(p in b)) continue;
      const cur = conf()[p], v = b[p] || {};
      const clientId = String(v.clientId ?? cur.clientId).trim().slice(0, 300);
      // A new value replaces the secret; an empty field or the masked placeholder keeps the stored one.
      let secret = cur.clientSecret;
      const sv = v.clientSecret === undefined ? '' : String(v.clientSecret).trim();
      if (sv && !/^•+$/.test(sv)) secret = sv.slice(0, 400);
      Q.setConf.run(p, JSON.stringify({ enabled: !!v.enabled, clientId, clientSecret: secret }));
    }
    return adminConf();
  }

  /* bindings */
  const resolve = (provider, subject) => Q.getBind.get(provider, String(subject))?.user_id || null;
  const listFor = userId => Q.ofUser.all(userId).map(r => ({ provider: r.provider, label: PROVIDERS[r.provider]?.label || r.provider, email: r.email, created: r.created }));
  function bind(userId, provider, subject, email) {
    if (!isProvider(provider)) throw new SocialError('不支持的登录方式', 400);
    const other = resolve(provider, subject);
    if (other && other !== userId) throw new SocialError('这个第三方账号已经绑定到其他账号', 409);
    Q.insBind.run(provider, String(subject), userId, String(email || '').slice(0, 200), new Date().toISOString());
    return listFor(userId);
  }
  function unbind(userId, provider) { Q.delBind.run(provider, userId); return listFor(userId); }

  /* OAuth */
  const states = new Map();  // state -> { provider, mode, userId, redirectUri, nonce, exp }
  function sweep() { const t = Date.now(); for (const [k, v] of states) if (v.exp < t) states.delete(k); if (states.size > 5000) states.delete(states.keys().next().value); }
  // origin: scheme://host of the request, used to build the redirect_uri the provider calls back.
  function startUrl(provider, { mode = 'login', userId = '', origin }) {
    if (!isProvider(provider)) throw new SocialError('不支持的登录方式', 400);
    const c = conf()[provider];
    if (!c.enabled) throw new SocialError('这个登录方式尚未启用', 400);
    if (!origin) throw new SocialError('无法确定回调地址', 400);
    sweep();
    const state = crypto.randomBytes(24).toString('hex'), nonce = crypto.randomBytes(16).toString('hex');
    const redirectUri = origin.replace(/\/$/, '') + '/api/portal/social/' + provider + '/callback';
    states.set(state, { provider, mode, userId, redirectUri, nonce, exp: Date.now() + 10 * 60e3 });
    const q = new URLSearchParams({ client_id: c.clientId, redirect_uri: redirectUri, response_type: 'code', scope: PROVIDERS[provider].scope, state });
    if (PROVIDERS[provider].idToken) q.set('nonce', nonce);
    return PROVIDERS[provider].authUrl() + '?' + q.toString();
  }

  async function exchange(provider, code, redirectUri) {
    const c = conf()[provider], def = PROVIDERS[provider];
    const r = await doFetch(def.tokenUrl(), {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({ grant_type: 'authorization_code', code: String(code), redirect_uri: redirectUri, client_id: c.clientId, client_secret: c.clientSecret }),
    });
    let j = null; try { j = await r.json(); } catch {}
    if (!r.ok || !j) throw new SocialError('第三方登录失败：无法获取授权令牌', 502);
    return j;
  }
  // Exchange the code and return the verified identity { subject, email, name }.
  async function identity(provider, code, redirectUri, nonce) {
    const tok = await exchange(provider, code, redirectUri);
    if (PROVIDERS[provider].idToken) {
      const p = jwtPayload(tok.id_token);
      if (nonce && p.nonce && p.nonce !== nonce) throw new SocialError('第三方登录校验失败', 502);
      if (!p.sub) throw new SocialError('第三方登录未提供账号标识', 502);
      return { subject: String(p.sub), email: String(p.email || ''), name: String(p.name || '') };
    }
    // Facebook: fetch the user id with the access token.
    const u = new URL(PROVIDERS.facebook.meUrl());
    u.searchParams.set('fields', 'id,name,email'); u.searchParams.set('access_token', tok.access_token || '');
    const r = await doFetch(u.toString(), { signal: AbortSignal.timeout(10000) });
    let j = null; try { j = await r.json(); } catch {}
    if (!r.ok || !j || !j.id) throw new SocialError('第三方登录失败：无法获取账号信息', 502);
    return { subject: String(j.id), email: String(j.email || ''), name: String(j.name || '') };
  }

  /* one-time tickets handed back to the browser after a callback */
  const tickets = new Map();  // id -> { provider, subject, email, name, mode, userId, exp }
  function putTicket(t) { const id = crypto.randomBytes(24).toString('hex'); for (const [k, v] of tickets) if (v.exp < Date.now()) tickets.delete(k); tickets.set(id, { ...t, exp: Date.now() + 5 * 60e3 }); return id; }
  function takeTicket(id) { const v = tickets.get(String(id)); if (v) tickets.delete(String(id)); if (!v || v.exp < Date.now()) throw new SocialError('第三方登录已过期，请重试', 400); return v; }
  // Look at a ticket without consuming it, so a sign-in that still needs a second factor can be retried.
  function peekTicket(id) { const v = tickets.get(String(id)); if (!v || v.exp < Date.now()) throw new SocialError('第三方登录已过期，请重试', 400); return v; }
  function dropTicket(id) { tickets.delete(String(id)); }

  // Handle the provider's redirect back. Returns { redirect } — a URL to send the browser to (always back to
  // the app; a ticket on success, an error code otherwise). Never establishes a session itself.
  async function callback(provider, query, origin) {
    const home = (origin || '').replace(/\/$/, '') || '';
    const fail = code => ({ redirect: home + '/#social_error=' + encodeURIComponent(code) });
    if (!isProvider(provider)) return fail('provider');
    const st = query.state && states.get(query.state);
    if (query.state) states.delete(query.state);
    if (!st || st.provider !== provider || st.exp < Date.now()) return fail('state');
    if (query.error) return fail('denied');
    if (!query.code) return fail('code');
    let who;
    try { who = await identity(provider, query.code, st.redirectUri, st.nonce); }
    catch (e) { log('第三方登录失败：' + e.message); return fail('verify'); }
    const id = putTicket({ provider, subject: who.subject, email: who.email, name: who.name, mode: st.mode, userId: st.userId });
    return { redirect: home + '/#social_ticket=' + id + (st.mode === 'bind' ? '&bind=1' : '') };
  }

  return { PROVIDER_IDS, isProvider, conf, adminConf, publicConf, saveConf,
    resolve, listFor, bind, unbind, hasBinding: (provider, userId) => !!Q.userHas.get(provider, userId),
    startUrl, callback, takeTicket, peekTicket, dropTicket, SocialError };
}

module.exports = { createSocialLogin, PROVIDERS, SocialError };
