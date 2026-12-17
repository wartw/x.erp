// Fork: own system name, icon, login-page text and footer (src/branding.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

for (const kind of ['server', 'portal']) {
  test(`${kind}: brand in the page, login text, footer; admin only`, async t => {
    const { start } = await import('./helpers/open-api.mjs');
    const h = await start(kind); t.after(() => h.close());
    const base = kind === 'portal' ? '/api/portal' : '/api';
    const b = await h.ok('PUT', base + '/brand', { systemName: '宏遠 ERP', subtitle: '進銷存管理', loginNotice: '客服 02-1234-5678', footer: '宏遠股份有限公司 ERP 系統', copyright: '© 2026 宏遠股份有限公司 版權所有', icon: PNG });
    assert.equal(b.systemName, '宏遠 ERP');
    const html = await (await fetch(h.base + '/')).text();
    assert.match(html, /<title>宏遠 ERP<\/title>/);
    assert.ok(html.includes(`<link rel="icon" href="${PNG}">`));
    assert.match(html, /<meta name="description" content="進銷存管理 · 宏遠股份有限公司 ERP 系統">/);
    assert.match(html, /window\.XERP_BRAND=\{[^<]*"copyright":"© 2026 宏遠股份有限公司 版權所有"/);
    assert.equal((await (await fetch(h.base + base + '/brand')).json()).loginNotice, '客服 02-1234-5678', 'readable before sign-in');
    assert.equal((await h.admin('PUT', base + '/brand', { icon: 'data:image/svg+xml;base64,' + Buffer.from('<svg onload="alert(1)"/>').toString('base64') })).status, 400, 'no scripts in SVG');
    assert.equal((await h.admin('PUT', base + '/brand', { icon: 'https://evil.example/x.png' })).status, 400);
    const cleared = await h.ok('PUT', base + '/brand', { icon: '' });
    assert.equal(cleared.icon, ''); assert.equal(cleared.systemName, '宏遠 ERP', 'other fields kept');
    await h.ok('POST', '/api/users', { username: 'staff3', name: 'staff3', password: 'pass-3333', roleId: 'r_wh' });
    const lg = await (await fetch(h.base + (kind === 'portal' ? '/api/portal/login' : '/api/login'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'staff3', password: 'pass-3333', ...(kind === 'portal' ? { company: 'default' } : {}) }) })).json();
    assert.equal((await fetch(h.base + base + '/brand', { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + lg.token }, body: '{"systemName":"x"}' })).status, 403);
    if (kind === 'portal') assert.equal((await h.admin('PUT', '/api/brand', { systemName: 'x' })).status, 403, 'company servers do not change the installation brand');
  });
}
