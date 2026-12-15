// 生成应用内「检查更新」用的 updates.json（打完 fpk / exe / apk 后运行）
// 用法：node tools/updates.mjs
// 本 fork 从自己的 GitHub 检查更新：先把安装包上传到 GitHub Release（标签 v<版本>），
// 再提交仓库根目录的 updates.json 到 main。服务端只接受 https://github.com/<repo>/releases/download/ 下的安装包。
// 仓库可用环境变量 XERP_UPDATE_REPO 覆盖（默认 wartw/x.erp），Docker 镜像可用 XERP_DOCKER_IMAGE 覆盖。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = Object.fromEntries(fs.readFileSync(path.join(ROOT, 'fnos/pkg/manifest'), 'utf8').split(/\r?\n/)
  .map(l => /^(\w+)\s*=\s*(.*)$/.exec(l)).filter(Boolean).map(m => [m[1], m[2].trim()]));
const ver = manifest.version;
const repo = process.env.XERP_UPDATE_REPO || 'wartw/x.erp';
const base = `https://github.com/${repo}/releases/download/v${ver}/`;
const dockerImage = process.env.XERP_DOCKER_IMAGE || `ghcr.io/${repo.split('/')[0].toLowerCase()}/xerp`;
const pkg = (file, kind) => {
  const f = path.join(ROOT, 'dist', file);
  if (!fs.existsSync(f)) throw new Error('找不到 ' + f + '，先把对应安装包打出来');
  const buf = fs.readFileSync(f);
  return { version: ver, url: base + file, sha256: crypto.createHash('sha256').update(buf).digest('hex'), size: buf.length, file, kind };
};
const notes = String(manifest.changelog || '').replace(/^.*?：/, '').split(/[；;]\s*/).map(s => s.replace(/^\d+）\s*/, '').trim()).filter(Boolean);
const vp = ver.split('.').map(Number), versionCode = (vp[0] || 0) * 10000 + (vp[1] || 0) * 100 + (vp[2] || 0);
const out = {
  schema: 1,
  latest: ver,
  publishedAt: new Date(Date.now() + 8 * 3600e3).toISOString().replace(/\.\d+Z$/, '+08:00'),
  notes,
  packages: {
    fnos: pkg(`xerp-${ver}.fpk`, 'fpk'),
    windows: pkg(`xerp-${ver}-windows-x64-setup.exe`, 'exe'),
    android: { ...pkg(`xerp-${ver}-android.apk`, 'apk'), versionCode },
    docker: { version: ver, kind: 'docker', image: `${dockerImage}:${ver}`,
      offline: [base + `xerp-${ver}-docker-amd64.tar.gz`, base + `xerp-${ver}-docker-arm64.tar.gz`],
      note: '也可以下载离线包 docker load' }
  }
};
const file = path.join(ROOT, 'dist', 'updates.json');
fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
fs.writeFileSync(path.join(ROOT, 'updates.json'), JSON.stringify(out, null, 2) + '\n');
console.log('已生成', file, '和仓库根目录 updates.json ·', ver);
