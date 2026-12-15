import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { uploadRelease } from '../tools/upload-release.mjs';
async function fixture(t, handler) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xerp-release-upload-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'package test.apk'), bytes = Buffer.from('signed package fixture');
  await fs.writeFile(file, bytes);
  const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  const calls = [], release = { tag_name: 'v2.18.2', draft: true, upload_url: 'https://uploads.github.com/test{?name}', assets: [{ id: 7, name: path.basename(file) }] };
  const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (handler) return handler({ url, options, calls, release, response, digest, bytes });
    if (url.includes('/releases?')) return response([release]);
    if (options.method === 'DELETE') return response(null, 204);
    return response({ size: bytes.length, digest });
  };
  return { run: () => uploadRelease({ tag: 'v2.18.2', files: [file], repository: 'owner/repo', token: 'test-token', fetchImpl }), calls, digest };
}
test('发布上传：从列表定位草稿，替换同名资产并核对哈希及大小', async t => {
  const f = await fixture(t), result = await f.run();
  assert.deepEqual(f.calls.map(c => c.options.method || 'GET'), ['GET', 'DELETE', 'POST']);
  assert.match(f.calls[2].url, /name=package%20test.apk$/);
  assert.equal(result[0].digest, f.digest);
});
test('发布上传：找不到草稿时不删除、不上传任何资产', async t => {
  const f = await fixture(t, ({ response }) => response([]));
  await assert.rejects(f.run, /not found/);
  assert.equal(f.calls.length, 1);
});
test('发布上传：删除失败立即终止，不误报上传成功', async t => {
  const f = await fixture(t, ({ options, release, response }) => options.method === 'DELETE' ? response({}, 403) : response([release]));
  await assert.rejects(f.run, /403/);
  assert.equal(f.calls.length, 2);
});
test('发布上传：服务器返回的校验值不符时必须失败', async t => {
  const f = await fixture(t, ({ url, options, release, response, bytes }) => url.includes('/releases?') ? response([release]) : options.method === 'DELETE' ? response(null,204) : response({ size:bytes.length,digest:'sha256:wrong' }));
  await assert.rejects(f.run, /integrity mismatch/);
});

// Fork: CI creates the release when missing, so a pushed tag is enough to publish.
async function createFixture(t, { postStatus = 201, listAfterPost = true } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xerp-release-create-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'x.fpk'), bytes = Buffer.from('fpk'), digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  await fs.writeFile(file, bytes);
  const made = { tag_name: 'v2.21.5.1', upload_url: 'https://uploads.github.com/new{?name}', assets: [] };
  let posted = false; const calls = [];
  const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', body: options.body });
    if (url.includes('/releases?')) return response(posted && listAfterPost ? [made] : []);
    if (url.endsWith('/releases') && options.method === 'POST') { posted = true; return postStatus === 201 ? response(made, 201) : response({ message: 'Validation Failed' }, postStatus); }
    return response({ size: bytes.length, digest });
  };
  const run = create => uploadRelease({ tag: 'v2.21.5.1', files: [file], repository: 'wartw/x.erp', token: 't', fetchImpl, create });
  return { run, calls };
}
test('發布上傳（fork）：Release 不存在且允許建立時，先建立再上傳', async t => {
  const f = await createFixture(t);
  const r = await f.run({ name: 'x.erp v2.21.5.1', body: '- 介面預設繁體' });
  assert.deepEqual(f.calls.map(c => c.method), ['GET', 'POST', 'POST']);
  const sent = JSON.parse(f.calls[1].body);
  assert.equal(sent.tag_name, 'v2.21.5.1'); assert.equal(sent.draft, false); assert.equal(sent.body, '- 介面預設繁體');
  assert.match(f.calls[2].url, /^https:\/\/uploads\.github\.com\/new\?name=x\.fpk$/);
  assert.equal(r[0].name, 'x.fpk');
});
test('發布上傳（fork）：同時有別的建置先建好 Release（422）時，改用已存在的那個', async t => {
  const f = await createFixture(t, { postStatus: 422 });
  await f.run({ name: 'x', body: '' });
  assert.deepEqual(f.calls.map(c => c.method), ['GET', 'POST', 'GET', 'POST']);
});
test('發布上傳（fork）：建立失敗（非 422）時中止，不上傳', async t => {
  const f = await createFixture(t, { postStatus: 403 });
  await assert.rejects(() => f.run({ name: 'x', body: '' }), /POST release failed \(403\)/);
  assert.equal(f.calls.filter(c => c.url.includes('uploads.github.com')).length, 0);
});
