// Simplified -> Traditional Chinese (Taiwan usage) converter shared by the fork's tools:
// tools/gen-i18n-zh-tw.mjs (UI catalog) and tools/readme-zh-tw.mjs (README).
// OpenCC s2twp (phrases, then Taiwan phrases and variants) plus ERP terminology overrides.
// OpenCC dictionaries: https://github.com/BYVoid/OpenCC (Apache-2.0), data/dictionary.
import fs from 'node:fs';
import path from 'node:path';

// Simplified source -> final Taiwan wording. Applied before OpenCC, longest match wins.
// Only unambiguous UI/ERP terms; words that also mean something else in ERP data
// (项目, 文件, 批量, 接口 ...) are left to the standard conversion.
export const OVERRIDES = {
  // v3.2.0: payroll, tax and materials wording used in Taiwan.
  '社保/公积金': '勞健保／勞退', '社保': '勞健保', '公积金': '勞退', '参保': '投保', '缴费基数': '投保薪資', '个税': '所得稅', '纳税人身份': '營業人身分', '一般纳税人': '一般營業人', '小规模纳税人': '小規模營業人', '小企业会计准则': '商業會計處理準則', '企业会计准则': '企業會計準則', '工作区': '工作區', '套打': '套印', '预印纸': '預印紙', '改码': '更改編碼', '废旧物资': '廢舊物料', '专项物资': '專用物料', '专项标签': '專用標籤', '专项仓库': '專用倉庫', '专项分类': '專用分類', '节能': '省電', '轮播': '輪播', '送货单': '送貨單',
  '检测到模拟定位': '偵測到模擬定位', '身份证字号': '身分證字號', '发件人': '寄件人', '群机器人': '群組機器人', '企业邮箱': '公司信箱', '公司邮箱': '公司信箱', '发件邮箱': '寄件信箱', '邮箱': '信箱', '邮编': '郵遞區號', '反馈': '回饋', '纳税人识别号': '統一編號', '税号': '統編', '开票抬头': '發票抬頭', '营业执照': '營業登記', '法定代表人': '負責人', '应用程序密码': '應用程式密碼',
  '新建项目': '新增專案', '项目名称': '專案名稱',
  '库房': '倉庫', '供货商': '供應商',
  '项目重命名': '專案重新命名', '重命名项目': '重新命名專案', '项目总数': '專案總數', '项目进度': '專案進度', '项目文件': '專案文件', '点击项目名称查看详情': '點選專案名稱檢視詳情', '暂无项目': '暫無專案', '该项目已关联业务数据': '該專案已關聯業務資料', '即将删除项目': '即將刪除專案', '暂停的项目仅允许重命名': '暫停的專案僅允許重新命名', '未关联业务的项目可直接': '未關聯業務的專案可直接', '恢复默认预设': '恢復預設值', '客商合一': '客戶兼供應商', '防手填严格模式': '限用預設科目', '已开启防手填': '已限用預設科目', '防手填': '限用預設科目', '行多计划歧义': '行對應到多個計劃', '反结账': '重新開帳', '反记账': '取消過帳',
  '裸货款': '不含運費貨款', '供应商裸价': '供應商未含運單價', '裸价': '未含運單價', '货代运费': '貨運承攬費', '货代': '貨運承攬', '销毁': '銷毀', '对表': '對表', '脱敏': '遮蔽', '挂接': '連結', '兜底': '預設', '下钻': '展開明細', '抹零': '去零頭', '幂等键': '防重複碼', '置为': '設為', '反向冲销': '反向沖銷',
  '营销推广': '行銷推廣', '并发言': '並發言', '群晖': '群暉', '营销': '行銷', '演示报价': '範例報價', '演示': '示範', '开放接口服务': '開放 API 服務', '进口干红葡萄酒': '進口紅酒',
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
  '前缀': '前綴', '超时': '逾時', '丢失': '遺失', '备份恢复': '備份還原', '无法恢复': '無法還原', '存储桶': '儲存貯體', '只读': '唯讀', '通行金钥': '通行金鑰', '网域': '網域', '条码': '條碼', '复制': '複製', '妥善保存': '妥善保存', '新台币': '新台幣', '新西兰': '紐西蘭', '本位币': '本位幣', '接收对象': '接收對象', '门店': '門市', '令牌': '權杖', '网盘': '雲端硬碟', '日程': '行程', '新建': '新增', '掺混对象': '摻混對象', '录入': '輸入', '跟踪': '追蹤', '运营': '營運', '热敏': '感熱', '字号': '字型大小', '货位': '儲位', '登 录': '登 入', '加载已解压的扩展程序': '載入未封裝項目', '开发者模式': '開發人員模式', '浏览器插件': '瀏覽器擴充功能', '域名': '網域名稱', '证书': '憑證', '移动网络': '行動網路', '移动数据': '行動數據', '当前': '目前',
  '人工智能': '人工智慧', '日志': '日誌', '操作日志': '操作紀錄', '博客': '部落格',
  // Keep ERP meanings that OpenCC's IT vocabulary would change.
  '审核': '審核', '审批': '審批', '项目': '項目', '项目管理': '專案管理', '权限': '權限', '参数': '參數',
  '实例': '實例', '全局': '全域', '扩展': '擴充', '映射': '對應', '类型': '類型', '镜像': '鏡像', '发布': '發布',
  '天后': '天後', '分区': '分區', '代码': '代碼', '程序代码': '程式碼', '源代码': '原始碼', '网卡': '網卡',
  // Taiwan developer / IT wording used in the README and UI.
  '客户端': '用戶端', '服务端': '伺服器端', '镜像': '映像', '构建': '建置', '网关': '閘道', '局域网': '區域網路',
  '摄像头': '相機', '安卓': 'Android', '企业资源计划': '企業資源規劃', '教程': '教學', '后台服务': '背景服務',
  // Account linking: Taiwan software says 綁定 (not OpenCC's data-binding 繫結).
  '绑定': '綁定', '解除绑定': '解除綁定', '回调': '回呼',
  // Taiwan says 合約 (contract), not mainland 合同.
  '合同': '合約',
  // Taiwan invoice / tax terminology (發票 not 開票, 統一編號 not 納稅人識別號, 登記 not 註冊).
  '开票抬头': '發票抬頭', '开票注册地址': '發票登記地址', '开票注册电话': '發票登記電話',
  // In Taiwan \u5217 is a table row; a column is \u6b04\u4f4d.
  '列设置已保存': '欄位設定已儲存', '列设置': '顯示欄位', '保存列设置': '儲存欄位設定', '已恢复默认列设置': '已恢復預設欄位', '自定义表格列': '自訂表格欄位',
  '勾选要显示的列': '勾選要顯示的欄位', '使用上下箭头调整列顺序': '用上下箭頭調整欄位順序', '自定义显示隐藏列与列顺序': '自訂要顯示的欄位與順序', '请至少保留一列显示': '請至少保留一個欄位',
  '按状态': '依狀態', '按设备': '依設備', '按故障': '依故障', '按维修员': '依維修人員', '电子邮箱': '電子郵件',
  '纳税人识别号': '統一編號', '注册地址': '登記地址', '注册电话': '登記電話',
  // Taiwan uses 營業稅 (business tax), not mainland 增值稅; bank reference is 帳號, not 卡號.
  '增值税': '營業稅', '银行卡号': '銀行帳號', '银行卡': '金融卡',
  // Taiwan says 聯絡 (contact), not OpenCC's 聯繫.
  '联系电话': '聯絡電話', '联系人': '聯絡人', '联系方式': '聯絡方式',
  // Cut in the wrong place: only / measure word, hair / issue, dry / stem, slip / sign, clock, wet, offset, wizard, loop.
  '只影响': '只影響', '只有': '只有', '最多只': '最多只', '只采集': '只採集', '只记录': '只記錄', '只改': '只改', '只剩': '只剩',
  '发放': '發放', '发生': '發生', '金额发': '金額發', '折干': '折乾', '干湿': '乾濕', '湿': '濕', '钟': '鐘',
  '签核': '簽核', '会签': '會簽', '或签': '或簽', '待签': '待簽', '加签': '加簽', '签字': '簽字', '签字节点': '簽字節點', '添加签字节点': '新增簽字節點', '签': '簽', '标签': '標籤', '标签纸': '標籤紙', '书签': '書籤', '签筒': '籤筒',
  '车牌号': '車牌號碼', '行驶证': '行車執照', '驾驶证': '駕駛執照', '厢式货车': '廂式貨車',
  '台斤': '台斤', '检斤单': '過磅單', '检斤': '過磅',
  '冲抵': '沖抵', '向导': '精靈', '循环': '循環', '回滚': '復原',
  // Machines are \u8a2d\u5099; phones and browsers that sign in are \u88dd\u7f6e.
  '设备': '設備', '这台设备': '這台裝置', '新设备': '新裝置', '旧设备': '舊裝置', '陌生设备': '陌生裝置', '多台设备': '多台裝置', '其他设备': '其他裝置', '设备指纹': '裝置指紋', '设备与设备指纹': '裝置與裝置指紋', '设备与指纹': '裝置與指紋',
  '设备或指纹': '裝置或指紋', '设备的指纹': '裝置的指紋', '设备定位': '裝置定位', '设备当前位置': '裝置目前位置', '验证过的设备': '驗證過的裝置', '共享设备': '共享裝置', '设备码': '裝置碼', '设备上完成身份验证': '裝置上完成身分驗證',
  // Words OpenCC cuts in the wrong place or turns into IT terms.
  '存盘点': '存盤點', '汇总': '彙總', '循环引用': '循環引用', '折合': '折合', '冲回': '沖回', '自定义': '自訂', '身份证': '身分證', '统一归口': '統一歸屬',
  '按部门': '依部門', '按使用部门': '依使用部門', '按仓库': '依倉庫', '按商品汇总': '依商品彙總', '按货位': '依儲位', '按需求单位': '依需求單位', '按大类': '依大類', '按此价': '依此價', '按建议': '依建議', '库位': '儲位',
  '手机号码': '手機號碼', '手机号': '手機號碼', '会话': '工作階段', '移动版': '行動版', '经典版': '經典版', '宫格首页': '九宮格首頁',
  '省份': '縣市', '其余省份': '其餘縣市', '云林': '雲林', '转账后五码': '轉帳後五碼', '示例': '範例', '家具': '家具',
  '码回车入库': '碼後按 Enter 入庫', '请提供核销分配明细': '請填寫核銷分配明細', '行级保留': '每列保留',
  // Office: Taiwan says \u7528\u5370, \u9a57\u8eca, \u4fdd\u990a; a document is \u6587\u4ef6, a computer file \u6a94\u6848.
  '用章': '用印', '用章文件': '用印文件', '用章文件名称': '用印文件名稱', '文件名称': '文件名稱', '文件份数': '文件份數', '印章档案': '印章資料', '人事档案': '人事資料', '临工档案': '臨時工資料', '车辆档案': '車輛資料',
  '公章': '大章', '公司公章': '公司大章', '法人章': '負責人章', '年检': '驗車', '维保中': '保養中', '审批留痕': '簽核紀錄', '材料不全': '資料不齊', '国际货代': '國際貨運承攬', '普货': '一般貨物'
};
// Final character fixes for common Taiwan usage (OpenCC keeps the formal 臺).
const FINAL_CHARS = { '臺': '台', '賬': '帳' };

export function makeConverter(dictDir) {
  if (!dictDir || !fs.existsSync(path.join(dictDir, 'STPhrases.txt'))) throw new Error('OpenCC data/dictionary not found: ' + dictDir);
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
  // Override results are fixed tokens too, so converting text that is already converted changes
  // nothing (OpenCC's Taiwan IT phrases would otherwise turn 權限 into 許可權, 實例 into 例項, ...).
  const fixed = [...new Set([...overrideKeys, ...Object.values(OVERRIDES)])].sort((a, b) => b.length - a.length);
  const overrideRe = new RegExp(fixed.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  const convert = s => { let out = '', last = 0; for (const m of s.matchAll(overrideRe)) { out += opencc(s.slice(last, m.index)) + (OVERRIDES[m[0]] ?? m[0]); last = m.index + m[0].length; } return out + opencc(s.slice(last)); };
  return { convert, stChars, stMap, overrideKeys };
}
