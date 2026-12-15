// Fork: Telegram (auto setup through getUpdates) and LINE (Messaging API) reminder channels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
const CHAT = createRequire(import.meta.url)('../src/notify-chat.js');

const TOKEN = '123456789:AAbbccddeeffgghhiijjkkllmmnnooppqq';
function mock() {
  const got = { tg: [], line: [] };
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => {
      const j = body ? JSON.parse(body) : null, send = (code, o) => { res.statusCode = code; res.end(JSON.stringify(o)); };
      const m = req.url.match(/^\/bot([^/]+)\/(\w+)$/);
      if (m) {
        if (m[1] !== TOKEN) return send(401, { ok: false, description: 'Unauthorized' });
        if (m[2] === 'getMe') return send(200, { ok: true, result: { username: 'xerp_bot' } });
        if (m[2] === 'getUpdates') return send(200, { ok: true, result: [{ update_id: 1, message: { chat: { id: 111, type: 'private', first_name: 'Wang' } } }, { update_id: 2, my_chat_member: { chat: { id: -100222, type: 'supergroup', title: '倉管群' } } }] });
        if (m[2] === 'sendMessage') { got.tg.push(j); return send(200, { ok: true, result: {} }); }
      }
      if (req.url.startsWith('/v2/bot/')) {
        if (req.headers.authorization !== 'Bearer line-token-abcdefghijklmnopqrstuvwxyz') return send(401, { message: 'Authentication failed' });
        if (req.url === '/v2/bot/info') return send(200, { displayName: 'x.erp 通知', basicId: '@123abcd' });
        if (req.url === '/v2/bot/message/quota') return send(200, { type: 'limited', value: 200 });
        if (req.url === '/v2/bot/message/quota/consumption') return send(200, { totalUsage: 3 });
        if (/message\/(push|broadcast)$/.test(req.url)) { got.line.push({ url: req.url, ...j }); return send(200, {}); }
      }
      send(404, { message: 'not found' });
    });
  });
  return { srv, got };
}

test('long reminders are split on line breaks', () => {
  const parts = CHAT.chunks(('第一行\n').repeat(2000), 4000);
  assert.ok(parts.length > 1 && parts.every(p => p.length <= 4000));
  assert.equal(parts.join('\n').split('第一行').length - 1, 2000, 'nothing lost');
  assert.ok(parts.every(p => !p.startsWith('\n')));
});

test('Telegram auto setup, LINE broadcast / push, tokens never sent back to the browser', async t => {
  const { srv, got } = mock();
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  const api = 'http://127.0.0.1:' + srv.address().port;
  const { start } = await import('./helpers/open-api.mjs');
  const h = await start('server', { env: { XERP_TELEGRAM_API: api, XERP_LINE_API: api } }); t.after(() => h.close());

  assert.equal((await h.admin('POST', '/api/settings/notify/telegram-detect', { token: 'bad' })).status, 400);
  assert.equal((await h.admin('POST', '/api/settings/notify/telegram-detect', { token: '123456789:AAzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz' })).status, 400, 'wrong token');
  const d = await h.ok('POST', '/api/settings/notify/telegram-detect', { token: TOKEN });
  assert.equal(d.bot, '@xerp_bot'); assert.equal(d.chatId, '-100222', 'the latest chat: the group the bot was added to'); assert.equal(d.chats.length, 2);

  const lc = await h.ok('POST', '/api/settings/notify/line-check', { token: 'line-token-abcdefghijklmnopqrstuvwxyz' });
  assert.equal(lc.name, 'x.erp 通知'); assert.deepEqual(lc.quota, { type: 'limited', limit: 200, used: 3 });

  const body = { enabled: true, time: '08:30', events: { lowStock: true }, webhook: { enabled: false, url: '' }, mail: { enabled: false },
    telegram: { enabled: true, token: TOKEN, chatId: d.chatId, chatTitle: d.chatTitle }, line: { enabled: true, token: 'line-token-abcdefghijklmnopqrstuvwxyz', to: '' } };
  await h.ok('PUT', '/api/settings/notify', body);
  const nf = (await h.ok('GET', '/api/data')).settings.notify;
  assert.equal(nf.telegram.token, ''); assert.equal(nf.telegram.hasToken, true); assert.equal(nf.telegram.chatTitle, '倉管群');
  assert.equal(nf.line.token, ''); assert.equal(nf.line.hasToken, true);

  // Saving again with blank tokens keeps them; the test message goes out on both channels.
  await h.ok('PUT', '/api/settings/notify', { ...body, telegram: { ...body.telegram, token: '' }, line: { ...body.line, token: '' } });
  const r = await h.ok('POST', '/api/settings/notify/test', { telegram: { enabled: true, token: '', chatId: d.chatId }, line: { enabled: true, token: '', to: '' } });
  assert.deepEqual(r.results.map(x => [x.channel, x.ok]), [['telegram', true], ['line', true]]);
  assert.equal(got.tg[0].chat_id, '-100222'); assert.match(got.tg[0].text, /测试/);
  assert.equal(got.line[0].url, '/v2/bot/message/broadcast', 'no recipient: every friend');

  const to = 'U' + 'a'.repeat(32);
  await h.ok('POST', '/api/settings/notify/test', { line: { enabled: true, token: '', to } });
  assert.equal(got.line.at(-1).url, '/v2/bot/message/push'); assert.equal(got.line.at(-1).to, to);
  assert.equal((await h.admin('PUT', '/api/settings/notify', { ...body, line: { enabled: true, token: '', to: 'x' } })).status, 400, 'bad LINE recipient id');
  assert.equal((await h.admin('PUT', '/api/settings/notify', { ...body, telegram: { enabled: true, token: '', chatId: '' } })).status, 400, 'Telegram on without a chat id');
});
