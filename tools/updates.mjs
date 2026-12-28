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
const manifest = Object.fromEntries(fs.readFileSync(process.env.XERP_MANIFEST || path.join(ROOT, 'fnos/pkg/manifest'), 'utf8').split(/\r?\n/)
  .map(l => /^(\w+)\s*=\s*(.*)$/.exec(l)).filter(Boolean).map(m => [m[1], m[2].trim()]));
const ver = manifest.version;
const repo = process.env.XERP_UPDATE_REPO || 'wartw/x.erp';
const base = `https://github.com/${repo}/releases/download/v${ver}/`;
const dockerImage = process.env.XERP_DOCKER_IMAGE || `ghcr.io/${repo.split('/')[0].toLowerCase()}/xerp`;
const pkg = (file, kind) => {
  const f = path.join(ROOT, 'dist', file);
  if (!fs.existsSync(f)) { console.warn('跳过（dist 里没有）：' + file); return null; }
  const buf = fs.readFileSync(f);
  return { version: ver, url: base + file, sha256: crypto.createHash('sha256').update(buf).digest('hex'), size: buf.length, file, kind };
};
// The changelog may use full-width (v3.0.8：1）…；) or half-width (v3.1.0: 1) ...;) punctuation.
const notes = String(manifest.changelog || '').replace(/^v?[\d.]+\s*[：:]\s*/, '').split(/[；;]\s*/).map(s => s.replace(/^\d+[）)]\s*/, '').trim()).filter(Boolean);
// Same formula as android/build-android.ps1: a.b.c.d → a*1000000 + b*10000 + c*100 + d (fork revisions use the 4th part).
const vp = ver.split('.').map(Number), versionCode = (vp[0] || 0) * 1000000 + (vp[1] || 0) * 10000 + (vp[2] || 0) * 100 + (vp[3] || 0);
const out = {
  schema: 1,
  latest: ver,
  publishedAt: new Date(Date.now() + 8 * 3600e3).toISOString().replace(/\.\d+Z$/, '+08:00'),
  notes,
  packages: {}
};
// Platforms without a built package in dist/ are left out (e.g. no APK when Android signing is not set up).
const apk = pkg(`xerp-${ver}-android.apk`, 'apk');
const scanner = pkg(`xerp-scanner-${ver}-android.apk`, 'apk');
const mobile = pkg(`xerp-mobile-${ver}-android.apk`, 'apk');  // x.erp 行動版 (android-mobile), only when built
const found = { fnos: pkg(`xerp-${ver}.fpk`, 'fpk'), windows: pkg(`xerp-${ver}-windows-x64-setup.exe`, 'exe'), android: apk && { ...apk, versionCode }, androidMobile: mobile && { ...mobile, versionCode }, scanner: scanner && { ...scanner, versionCode } };
for (const [k, v] of Object.entries(found)) if (v) out.packages[k] = v;
const app = pkg(`xerp-app-${ver}.json.gz`, 'app');  // one-click update (src/self-update.js), the same for every platform
if (app) out.packages.app = app;
const tars = ['amd64', 'arm64'].map(a => `xerp-${ver}-docker-${a}.tar.gz`).filter(f => fs.existsSync(path.join(ROOT, 'dist', f)));
if (tars.length) out.packages.docker = { version: ver, kind: 'docker', image: `${dockerImage}:${ver}`, offline: tars.map(f => base + f), note: '也可以下载离线包 docker load' };
else console.warn('跳过 docker（dist 里没有离线镜像包）');
if (!Object.keys(out.packages).length) throw new Error('dist 里一个安装包都没有，先把安装包下载或打出来');
const file = path.join(ROOT, 'dist', 'updates.json');
fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
fs.writeFileSync(path.join(ROOT, 'updates.json'), JSON.stringify(out, null, 2) + '\n');
console.log('已生成', file, '和仓库根目录 updates.json ·', ver);
