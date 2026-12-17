'use strict';
// Fork (see AGENTS.md): the administrator's own name, icon, login-page text and footer, kept in brand.json in
// the portal's data folder (companies read the same file through XERP_BRAND_FILE) or in a single company's
// data folder. The server writes the title, icon and description into the page it sends, so tabs, bookmarks
// and link previews show them; the page applies the rest (login card, sidebar, footer) from window.XERP_BRAND.
const fs = require('fs');

const LIMITS = { systemName: 40, subtitle: 80, loginNotice: 1000, footer: 120, copyright: 160 };
const ICON_RE = /^data:image\/(png|jpeg|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/;
const ICON_MAX = 256 * 1024;

class BrandError extends Error { constructor(m) { super(m); this.status = 400; } }
const text = (v, n) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function clean(b = {}, old = {}) {
  const out = {};
  for (const [k, n] of Object.entries(LIMITS)) out[k] = text(b[k] ?? old[k] ?? '', n);
  let icon = b.icon === '' || b.clearIcon ? '' : (b.icon ?? old.icon ?? '');
  icon = String(icon || '');
  if (icon) {
    if (!ICON_RE.test(icon)) throw new BrandError('图标须为 PNG、JPG、WebP、GIF、SVG 或 ICO 图片');
    if (Buffer.byteLength(icon) > ICON_MAX) throw new BrandError('图标太大，请小于 180 KB');
    if (/^data:image\/svg/.test(icon)) {
      const svg = Buffer.from(icon.split(',')[1], 'base64').toString('utf8');
      if (/<script|\son\w+\s*=|javascript:|<foreignObject|xlink:href\s*=\s*["']?(?!#)/i.test(svg)) throw new BrandError('SVG 图标不能包含脚本或外部链接');
    }
  }
  out.icon = icon;
  return out;
}

function createBranding(file) {
  let cache = null, cacheAt = 0, cacheM = -1;
  function read() {
    if (!file) return clean({});
    if (cache && Date.now() - cacheAt < 2000) return cache;
    let m = -1; try { m = fs.statSync(file).mtimeMs; } catch (e) {}
    if (cache && m === cacheM) { cacheAt = Date.now(); return cache; }
    let raw = {}; try { raw = m >= 0 ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}; } catch (e) {}
    try { cache = clean(raw); } catch (e) { cache = clean({ ...raw, icon: '' }); }
    cacheM = m; cacheAt = Date.now();
    return cache;
  }
  function save(b) {
    if (!file) throw new BrandError('无法保存品牌设置');
    const next = clean(b, read());
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(next)); fs.renameSync(tmp, file);
    cache = null;
    return next;
  }
  // The page sent to browsers: title, icon, description and window.XERP_BRAND.
  function apply(html) {
    const b = read(), set = Object.entries(b).some(([k, v]) => v);
    if (!set) return html;
    let out = html;
    if (b.systemName) out = out.replace(/<title>[^<]*<\/title>/, `<title>${esc(b.systemName)}</title>`);
    if (b.icon) out = out.replace(/<link rel="icon" href="[^"]*">/, `<link rel="icon" href="${esc(b.icon)}"><link rel="apple-touch-icon" href="${esc(b.icon)}">`);
    const desc = [b.subtitle, b.footer].filter(Boolean).join(' · ');
    const pub = { ...b, icon: b.icon ? 1 : 0 };
    out = out.replace('<head>', `<head>${desc ? `<meta name="description" content="${esc(desc)}">` : ''}<script>window.XERP_BRAND=${JSON.stringify(pub).replace(/</g, '\\u003c')};</script>`);
    return out;
  }
  const icon = () => read().icon;
  return { read, save, apply, icon };
}

module.exports = { createBranding, clean, LIMITS, BrandError };
