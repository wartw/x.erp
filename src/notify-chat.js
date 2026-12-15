'use strict';
// Fork (see AGENTS.md): Telegram and LINE channels for the daily business reminders.
// Only used when the administrator turns a channel on; tokens stay on the server.
//
// Telegram: a bot token from @BotFather. "Auto setup" reads the bot's recent updates (getUpdates) and
// takes the chat that last wrote to the bot, or the group it was added to, so nobody has to look up a chat id.
// LINE: LINE Notify ended on 2025-03-31, so this uses the Messaging API of a LINE Official Account with a
// channel access token. Without a recipient id the message is broadcast to every friend of the account;
// with a user / group / room id it is pushed to that chat only.

const TG_API = () => (process.env.XERP_TELEGRAM_API || 'https://api.telegram.org').replace(/\/+$/, '');
const LINE_API = () => (process.env.XERP_LINE_API || 'https://api.line.me').replace(/\/+$/, '');
const TG_TOKEN = /^\d{5,16}:[\w-]{30,80}$/;
const TG_CHAT = /^(-?\d{1,20}|@[A-Za-z]\w{3,63})$/;
const LINE_TO = /^[UCR][0-9a-f]{32}$/;

function chunks(text, size) {
  const out = []; let rest = String(text || '');
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size / 2) cut = size;
    out.push(rest.slice(0, cut)); rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest) out.push(rest);
  return out.length ? out : [''];
}
async function call(url, opt, label) {
  let r;
  try { r = await fetch(url, { ...opt, signal: AbortSignal.timeout(15000) }); }
  catch (e) { throw new Error(label + '：连不上服务器（' + (e.cause && e.cause.code || e.message) + '）'); }
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) {}
  return { status: r.status, ok: r.ok, j, t };
}

// ---------- Telegram ----------
function tgToken(token) {
  const t = String(token || '').trim();
  if (!TG_TOKEN.test(t)) throw new Error('Telegram 机器人 Token 格式不正确（应像 123456789:AA...）');
  return t;
}
async function tg(token, method, body) {
  const r = await call(TG_API() + '/bot' + tgToken(token) + '/' + method, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}, 'Telegram');
  if (!r.j || !r.j.ok) {
    if (r.status === 401 || r.status === 404) throw new Error('Telegram：机器人 Token 无效');
    throw new Error('Telegram：' + (r.j?.description || 'HTTP ' + r.status));
  }
  return r.j.result;
}
async function telegramSend(cfg, text) {
  const chat = String(cfg.chatId || '').trim();
  if (!TG_CHAT.test(chat)) throw new Error('Telegram：还没有聊天 ID，请先按「自动设置」');
  for (const part of chunks(text, 4000)) await tg(cfg.token, 'sendMessage', { chat_id: chat, text: part, disable_web_page_preview: true });
}
// Finds the chat to send to: the latest private message, group message, channel post or "bot added to group".
async function telegramDetect(token) {
  const me = await tg(token, 'getMe');
  let updates;
  try { updates = await tg(token, 'getUpdates', { limit: 100, timeout: 0, allowed_updates: ['message', 'channel_post', 'my_chat_member'] }); }
  catch (e) {
    if (/webhook/i.test(e.message)) throw new Error('Telegram：这个机器人设置了 Webhook，无法自动读取，请改填聊天 ID 或换一个机器人');
    throw e;
  }
  const chats = [];
  for (const u of updates || []) {
    const c = (u.message || u.channel_post || u.my_chat_member || {}).chat;
    if (c && c.id != null) chats.push({ id: String(c.id), type: c.type, title: c.title || [c.first_name, c.last_name].filter(Boolean).join(' ') || (c.username ? '@' + c.username : String(c.id)) });
  }
  if (!chats.length) throw new Error('Telegram：还没收到消息。请在 Telegram 打开 @' + me.username + ' 按「开始」或传一则消息（群组：把机器人加进群并在群里发言），再按一次自动设置');
  const last = chats[chats.length - 1], seen = new Map();
  for (const c of chats) seen.set(c.id, c);
  return { bot: '@' + me.username, chatId: last.id, chatTitle: last.title, chatType: last.type, chats: [...seen.values()].reverse().slice(0, 10) };
}

// ---------- LINE Messaging API ----------
function lineToken(token) {
  const t = String(token || '').trim();
  if (!/^[\w+/=.-]{20,400}$/.test(t)) throw new Error('LINE Channel access token 格式不正确');
  return t;
}
async function line(token, path, body) {
  const r = await call(LINE_API() + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + lineToken(token), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }, 'LINE');
  if (!r.ok) {
    if (r.status === 401) throw new Error('LINE：Channel access token 无效');
    if (r.status === 429) throw new Error('LINE：本月免费讯息数已用完或发送太频繁');
    throw new Error('LINE：' + (r.j?.message || 'HTTP ' + r.status) + (r.j?.details?.[0]?.message ? '（' + r.j.details[0].message + '）' : ''));
  }
  return r.j || {};
}
async function lineSend(cfg, text) {
  const to = String(cfg.to || '').trim();
  if (to && !LINE_TO.test(to)) throw new Error('LINE：接收对象 ID 格式不正确（U、C 或 R 开头加 32 位）');
  const messages = chunks(text, 4900).slice(0, 5).map(t => ({ type: 'text', text: t }));
  await line(cfg.token, to ? '/v2/bot/message/push' : '/v2/bot/message/broadcast', to ? { to, messages } : { messages });
}
async function lineCheck(token) {
  const info = await line(token, '/v2/bot/info');
  let quota = null;
  try {
    const q = await line(token, '/v2/bot/message/quota'), used = await line(token, '/v2/bot/message/quota/consumption');
    quota = { type: q.type, limit: q.value ?? null, used: used.totalUsage ?? null };
  } catch (e) {}
  return { name: info.displayName || '', basicId: info.basicId || '', quota };
}

module.exports = { telegramSend, telegramDetect, lineSend, lineCheck, chunks, TG_TOKEN, TG_CHAT, LINE_TO };
