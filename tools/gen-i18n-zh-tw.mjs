#!/usr/bin/env node
/*
 * Generates src/vendor/i18n-zh-TW.json (Simplified source text -> Traditional Chinese, Taiwan usage).
 *
 *   node tools/gen-i18n-zh-tw.mjs <path-to-OpenCC/data/dictionary>
 *
 * The catalog is built from every Chinese fragment in src/ (the same fragments the
 * English catalog must cover), so re-running it after an upstream update picks up new
 * UI text automatically. Conversion follows OpenCC s2twp (phrases first, then Taiwan
 * phrases and variants) plus the ERP terminology overrides below.
 * OpenCC dictionaries: https://github.com/BYVoid/OpenCC (Apache-2.0).
 */
import fs from 'node:fs';
import path from 'node:path';

const dictDir = process.argv[2];
if (!dictDir || !fs.existsSync(path.join(dictDir, 'STPhrases.txt'))) {
  console.error('Usage: node tools/gen-i18n-zh-tw.mjs <OpenCC/data/dictionary>');
  process.exit(2);
}
const root = new URL('..', import.meta.url);
const out = new URL('src/vendor/i18n-zh-TW.json', root);

// Simplified source -> final Taiwan wording. Applied before OpenCC, longest match wins.
// Only unambiguous UI/ERP terms; words that also mean something else in ERP data
// (项目, 文件, 批量, 接口 ...) are left to the standard conversion.
const OVERRIDES = {
  '默认': '預設', '缺省': '預設', '信息': '資訊', '提示信息': '提示訊息', '错误信息': '錯誤訊息',
  '数据': '資料', '数据库': '資料庫', '大数据': '大數據', '设置': '設定', '保存': '儲存', '另存': '另存',
  '打印': '列印', '打印机': '印表機', '用户': '使用者', '用户名': '使用者名稱', '登录': '登入', '退出登录': '登出',
  '注销': '登出', '账号': '帳號', '帐号': '帳號', '账户': '帳戶', '帐户': '帳戶', '菜单': '選單', '搜索': '搜尋',
  '导出': '匯出', '导入': '匯入', '模板': '範本', '字段': '欄位', '服务器': '伺服器', '网络': '網路', '在线': '線上',
  '离线': '離線', '网页': '網頁', '浏览器': '瀏覽器', '软件': '軟體', '硬件': '硬體', '程序': '程式', '小程序': '小程式',
  '支持': '支援', '激活': '啟用', '链接': '連結', '视频': '影片', '屏幕': '螢幕', '鼠标': '滑鼠', '图标': '圖示',
  '文本': '文字', '文本框': '文字方塊', '内存': '記憶體', '缓存': '快取', '端口': '連接埠', '短信': '簡訊',
  '二维码': 'QR Code', '质量': '品質', '质检': '品檢', '运行': '執行', '智能': '智慧', '刷新': '重新整理',
  '上传': '上傳', '下载': '下載', '地址栏': '網址列', '回车': 'Enter', '优化': '最佳化', '发货': '出貨',
  '发货单': '出貨單', '待发货': '待出貨', '已发货': '已出貨', '未发货': '未出貨', '部分发货': '部分出貨',
  '视图': '檢視', '对象': '物件', '光标': '游標', '硬盘': '硬碟', '磁盘': '磁碟', '文件夹': '資料夾',
  '人工智能': '人工智慧', '日志': '日誌', '操作日志': '操作紀錄', '博客': '部落格',
  // Keep ERP meanings that OpenCC's IT vocabulary would change.
  '审核': '審核', '审批': '審批', '项目': '項目', '项目管理': '專案管理', '权限': '權限', '参数': '參數',
  '实例': '實例', '全局': '全域', '扩展': '擴充', '映射': '對應', '类型': '類型', '镜像': '鏡像', '发布': '發布',
  '天后': '天後', '分区': '分區', '代码': '代碼', '程序代码': '程式碼', '源代码': '原始碼', '网卡': '網卡'
};
// Final character fixes for common Taiwan usage (OpenCC keeps the formal 臺).
const FINAL_CHARS = { '臺': '台' };

function readDict(file) {
  const map = new Map();
  for (const line of fs.readFileSync(path.join(dictDir, file), 'utf8').split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const [key, values] = line.split('\t');
    if (key && values) map.set(key, values.split(' ')[0]);
  }
  return map;
}
function matcher(map) {
  let longest = 1;
  for (const k of map.keys()) longest = Math.max(longest, [...k].length);
  return s => {
    const chars = [...s];
    let result = '';
    for (let i = 0; i < chars.length;) {
      let hit = null, len = 0;
      for (let n = Math.min(longest, chars.length - i); n >= 1; n--) {
        const piece = chars.slice(i, i + n).join('');
        if (map.has(piece)) { hit = map.get(piece); len = n; break; }
      }
      if (hit === null) { result += chars[i]; i++; } else { result += hit; i += len; }
    }
    return result;
  };
}

const stChars = readDict('STCharacters.txt');
const stMap = new Map([...stChars, ...readDict('STPhrases.txt')]);
const twPhrases = readDict('TWPhrases.txt');
const twVariants = new Map([...readDict('TWVariants.txt'), ...Object.entries(FINAL_CHARS)]);
const step1 = matcher(stMap), step2 = matcher(twPhrases), step3 = matcher(twVariants);
const opencc = s => step3(step2(step1(s)));
// Overrides are final: split them out first so the Taiwan phrase step cannot rewrite them.
const overrideKeys = Object.keys(OVERRIDES).sort((a, b) => b.length - a.length);
const overrideRe = new RegExp(overrideKeys.join('|'), 'g');
const convert = s => { let out = '', last = 0; for (const m of s.matchAll(overrideRe)) { out += opencc(s.slice(last, m.index)) + OVERRIDES[m[0]]; last = m.index + m[0].length; } return out + opencc(s.slice(last)); };

// Every Chinese fragment shipped in src/, plus the English catalog keys.
const src = new URL('src/', root);
const keys = new Set(Object.keys(JSON.parse(fs.readFileSync(new URL('vendor/i18n-en.json', src), 'utf8'))));
for (const file of ['index.html', ...fs.readdirSync(src).filter(f => f.endsWith('.js'))])
  for (const m of fs.readFileSync(new URL(file, src), 'utf8').matchAll(/[一-鿿]+/g)) keys.add(m[0]);
const corpus = [...keys].join('\n');

const catalog = {};
// Single characters and the phrases that occur in the app let the runtime convert
// text assembled at run time (longest match, no spaces between pieces).
for (const [k] of stChars) { const v = convert(k); if (v !== k) catalog[k] = v; }
for (const k of [...stMap.keys(), ...overrideKeys]) if ([...k].length > 1 && corpus.includes(k)) {
  const v = convert(k), charwise = [...k].map(c => catalog[c] ?? c).join('');
  if (v !== charwise) catalog[k] = v;
}
for (const k of [...keys].sort()) catalog[k] = convert(k);

fs.writeFileSync(out, JSON.stringify(catalog, null, 2) + '\n');
console.log(`Wrote ${Object.keys(catalog).length} entries to ${path.relative(process.cwd(), out.pathname)}`);
