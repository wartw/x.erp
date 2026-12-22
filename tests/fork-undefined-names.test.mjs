// fork: other tests run single functions in a VM and miss a helper that was dropped while merging upstream code
// (an order list once stayed empty because poBatchOf was gone). This looks for calls to names nobody declares.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
const root = path.resolve(import.meta.dirname, '..'), read = f => fs.readFileSync(path.join(root, 'src', f), 'utf8');
const KNOWN = new Set(`if for while switch catch return typeof function await async void delete in of new else do yield throw super import case
  Number String Boolean Object Array Date Promise Map Set Error BigInt Symbol RegExp Proxy parseInt parseFloat isNaN isFinite encodeURIComponent decodeURIComponent
  setTimeout clearTimeout setInterval clearInterval setImmediate queueMicrotask structuredClone requestAnimationFrame cancelAnimationFrame fetch alert confirm prompt
  removeEventListener repeat minmax translateY rotate rgba var
  atob btoa getComputedStyle matchMedia open print require escape unescape addEventListener scrollTo getSelection`.split(/\s+/));
export function undeclaredCalls(code) {
  // Drop comments and plain strings; template literals stay because they contain code.
  const s = code.replace(/\/\*[\s\S]*?\*\/|(^|[\s;{}(,])\/\/[^\n]*/g, '$1 ').replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, '""');
  const called = new Set([...s.matchAll(/(?<![\w$.\u4e00-\u9fff#/\\-])([A-Za-z_$][\w$]*)\(/g)].map(m => m[1]).filter(n => !KNOWN.has(n) && !/^[A-Z]|_/.test(n)));  // constructors, SQL
  return [...called].filter(n => {
    const id = n.replace(/\$/g, '\\$');
    return !new RegExp(`(?:function\\*?|const|let|var|class)\\s+${id}(?![\\w$])|(?<![\\w$.])${id}\\s*(?:=(?!=)|=>)|[({,\\[]\\s*(?:\\.\\.\\.)?${id}\\s*[,)}\\]]|:\\s*${id}\\s*[,}]|(?<![\\w$.])${id}\\([^()\\n]*\\)\\s*\\{`).test(code);
  });
}
test('the check itself notices a missing helper', () => {
  assert.deepEqual(undeclaredCalls('function a(){ return gone(1) + here(2); } const here = x => x;'), ['gone']);
});
for (const f of ['index.html', ...fs.readdirSync(path.join(root, 'src')).filter(f => f.endsWith('.js'))]) test(`every function called in ${f} exists`, () => {
  const code = f.endsWith('.html') ? [...read(f).matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n;') : read(f);
  assert.deepEqual(undeclaredCalls(code), []);
});
test('order attachments ask for the collection name the server knows', () => {
  const html = read('index.html');
  assert.match(html, /docAttachInline\(\$\('#ovAttach'\), C\.db, o\.id\)/);
  assert.doesNotMatch(html, /\bC\.col\b/, 'ORD on the page has db, not col');
});
test('the page script parses', () => { for (const [, code] of read('index.html').matchAll(/<script>([\s\S]*?)<\/script>/g)) new vm.Script(code); });
