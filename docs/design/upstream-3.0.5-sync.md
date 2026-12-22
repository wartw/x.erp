# 上游 v3.0.5 同步計畫與進度

> 本文件追蹤把上游 `Zyc009234/x.erp` v3.0.0～v3.0.5 的更新**逐功能移植**進本 fork 的工作。
> 依 AGENTS.md §1/§2/§3/§3a 進行：只吸收有用功能、剔除所有付費／雲端／遙測、保護 fork 自有功能。
> 工作分支：`sync/upstream-3.0.5`（從 main v2.22.1.6 開出）。發佈前不動 main。

## 為什麼不能直接 merge
- 合併基準 `7afb740`（2.22.1）之後，雙方各自大改：`server.js` ~+3650、`index.html` ~+3200 行，直接 `git merge` 是上萬行無法自動解的衝突。
- 上游 3.x 把 fork 已拔除的付費／雲端／遙測整包帶回，且新增雲端 AI 助手。
- 作法：**開 sync 分支，一次 cherry-pick／手動移植一個功能**，剔掉雲端/付費部分，補 i18n，跑 `fork-no-paid`＋`api`＋相關測試，綠了再進下一個。

## 絕不移植（§3a，`fork-no-paid` 會把關）
- 雲端 AI 助手：`src/ai-helper.js`、`src/help-kb.json`、`XERP_CLOUD_URL`、`/api/ai*`、`cloudBind`/`cloudAuth`、連 `zhaoyoucai.xyz`
- 遙測 `STATS_URL`/`statsTick`、雲端備份／隧道 `/api/cloud`・`cloudTunnel`、啟用碼 `FEATURE_PUBKEY`・`/api/settings/redeem`、問題回報 `FEEDBACK_URL`、打賞
- 1688 外掛價格同步 (#109)：屬中國平台 → 併進 `CN_ROUTES`/`cnOn()` 開關（發行版預設關），不是直接移植

## 必須保護（§3，衝突時以 fork 為準）
- i18n 預設繁體、語言註冊表、協定2（`/api/data` 只傳變更）、幣別（`BASE_CUR`/`baseCurrency`）、登入二階/防護/第三方、異地備份、歸檔 `archiveCarry`、破壞性備份、req6/req9/req10/req12/req15 等 fork 自有功能（見 AGENTS 功能表）。
- 移植時：視圖函式被抽到隔離環境測試 → 引用新全域要用 `typeof fn==='function'?fn():…` 守衛。
- `visibleData` 內讀取用 `listV` 不用 `list`，且不可改到 `listV` 回傳的凍結物件（要 `{...o}`）。

## 上游 3.x 功能清單（移植對照）

| # | 功能 | 主要 commit | 類別 | 狀態 |
| --- | --- | --- | --- | --- |
| #97 | 訂單明細發票已開具橫幅＋對帳單已開票狀態 | `8298b3b` | 可移植 | **完成**：訂單橫幅；對帳單「開票狀態」欄（畫面、列印、CSV）隨 #107 一起補上（先前誤標為已隨 #82 完成） |
| #98 | GCash 付款方式＋PHP 資金帳戶 | `02bafa7` | 菲律賓專用 | **完成**（非台灣的付款方式清單有 GCash；帳戶依 #121 改為銷售幣別 PHP 時才建立一次，`seedGcashAccount`） |
| #83 | 儀表板金額眼睛切換 | `7dcbeb2` | 可移植 | **完成**（per-account localStorage 遮罩、權限連動卡片隱藏；保留 fork 日期語系） |
| #82 | 對帳單已付狀態徽章／跨期日期／篩選／列印／CSV | `baa5694` | 可移植（較大） | **完成**（statementPayMeta/statementPayCell/statementMatchPayFilter；對帳單加「收款狀態」欄＋篩選下拉 all/unpaid/paid＋列印純文字＋CSV 收款欄位；保留 fork baseCurrency 折合；fork 未移植 #72 維修進對帳單，故不含維修列，測試改 fork-statement-paid-badge） |
| #101 | 可搜尋商品下拉 combobox | `f631caf`＋`8b361f2`／`3ea69ce` 的元件部分 | 與 fork req14 合併 | **完成**：採用上游 `fselectHtml`＋`wireFormCombos`，fork 的 `type:'search'` 欄位改用同一元件，移除 `wireFormSearch` |
| #102 | 商品體積 CBM＋海運依體積/重量分攤運費 | `92b8a24` | 可移植（金額，已謹慎併入） | **完成**：商品 volume(CBM) 欄＋`productVolumeCbm`/`prodCbm`（尺寸自動換算）；引入 `LANDED_METHODS`＝amount/qty/line/weight/volume/volume_weight 與 `landedItemMeasure`/`landedAllocWeights`；`uxLandedCost` 由只支援 amount/qty 擴充為全部六種（保留 fork `seesCost` 成本權限、`gap.priceOrder` inclusive、整數幣別 gap.money）；採購批次運費分攤路由 `/api/purchase-batches/:id/allocate-freight`（volume_weight W/M、已入庫攔截）；訂單檢視加運費分攤/到岸成本欄；商品匯入加 volume/size 欄。只加 volume，未引入 color/isBundle/udiDi 等 fork 無的欄位。測試改 fork-product-volume-freight-alloc（已入庫攔截改用 fork 原生關聯入庫單，取代未移植的 PO 收貨動作）。全套件僅 4 既有基線＋效能 flaky。 |
| #99 | 共用倉庫（門市隔離庫存單/流水/盤點） | `f74c209`＋`fb3deeb` | 可移植（大） | **完成**（isSharedWarehouse/userWhScope 真版/assertWhAllowed/resolveDocStoreId；shared 欄位＋UI；saveStockDoc/updateStockDoc/createCheck 閘控；visibleData 以 whScope 過濾倉庫/庫位/序號/批次；剔除 fork 未移植的逐倉盤點與 PO 到貨收貨基礎；fb3deeb 補來源單/審核/作廢/列印隔離與盤點樂觀鎖；取代 #103 的 userWhScope 樁） |
| #100 | 採購明細空運／船運：運輸方式、預計到貨、運單、行運費、拆行、在途彙總 | `61ec4b9`＋`14e7bc6`＋`595c7f3` | 可移植 | **完成**：行運費自動成為整單運雜費並按行計入到岸成本；fork 差異：已另填整單運雜費且分攤方式不同時會擋下並提示，不會默默忽略行運費；逾期以各行預計到貨日判斷 |
| #103 | 商品色彩/尺寸變體、標籤置中、維修重複/序號追蹤 | `ce7a9c5` | 可移植 | **完成**（多色多碼批次建檔 `prodVariantModal`、標籤置中 `is4020`/`centerText`、序號全鏈路追溯 `/api/serials/trace`＋`prodVariantModal` 重複送修識別；剔除同 commit 夾帶的 #109 1688 按鈕；fork 以門市隔離，另補 `userWhScope()→null`，倉庫層不另限制） |
| #104 | 週期待辦、訂單商品欄加寬、附件範圍/明細 | `e4890f2`＋`dc3c445` | 可移植 | **完成**：待辦可編輯與重複（逾期由 `rollRecurringTodos` 每 10 分鐘補一期，讀取資料時不寫入）；訂單明細列設定與欄寬（#71 訂單視窗部分）；附件選單依頁面過濾、清單顯示附件數（`documentFiles` 摘要在 `visibleData` 最後依可見單據產生）；訂單內頁沿用 fork 自己的 `#ovAttach` |
| #107 | 對帳單雙日期 | `277f104` | 可移植 | **完成**：對帳單整段改以上游 v3.0.6 為底（含 #82 後續修正：跨幣別、同單金額不重複、篩選小計與全量餘額分開），本位幣用 `baseCurrency()`；維修單不併入應收（上游 #72 未移植） |
| #108 | 一張發票關聯多張訂單、重號智慧附加 | `66361f5` | 可移植 | **完成**（orderLinks 多單關聯、重號智慧追加/防重複統計、invoiceOrderLinks/invoiceOrderShare；與 #97 invoiceSummary 相容；剔除同 commit 夾帶的 #82 statementPayMeta） |
| #109 | 1688 自動採價插件（含 #60 外部比價監控頁） | `e56a2a8`＋`f631caf`＋`9d0534d`＋`a105a44` | 中國專用 | **完成，歸在「中國大陸專用功能」開關下**（台灣版預設關閉）。fork 差異：人民幣報價先依匯率換成基準幣別再比較；沒有成本權限的帳號，警示不依成本計算；修正上游插件商品搜尋字無效 |
| #78 | 採購到貨核銷（v3.0.0，額外選項） | `b3bec12`＋`dbbfe9e`＋`bd7cd29` | 可移植 | **完成（重寫）**：「入庫」原流程不變，旁邊多一個「到貨核銷」。實際入庫走同一個 `createOrderFulfillment`，只多記差異原因與差額結案；結案跟著入庫單走（審核通過才生效、駁回或作廢就還原，`settleLineClose`）；結案後應付（含稅額、分攤運費）由伺服器算好存在 `settled`。未含：貨位（#80）、銷售單直轉採購與到貨提醒發貨 |
| #116 | 採購單列印/匯出帶商品圖、商品型錄圖匯出 | `4344875` | 可移植 | **完成**（exportProductsWithImages 帶圖導出、PO 帶圖列印；剔除同 commit 夾帶的 #109 1688 行情監控按鈕） |
| #118 | 通用分類範本下載、預覽驗證批次匯入、安全批次刪除 | `4abcfda` | 可移植 | **完成**（import/batch-delete 路由與 UI；剔除同 commit 夾帶的 seed-33／migrate-legacy，屬 #121 尚未移植） |
| #120 | 期初庫存計入期初結存（修正） | `73b9dac` | 修正 | **完成**（isOpeningLog：stockSummary/明細帳/總帳把期初庫存算期初結存不算本期入庫；上游測試依賴 fork 尚無的 buildMaterialDetailSummary，改用 fork 原始碼斷言測試） |
| #121 | P0+P1 行業預設通用化（含 #77 的 33 大類分類樹） | `5861b88`＋`9042ecb`＋`c51858c` | 可移植 | **完成**：33 大類預設（依 `--data-locale` 用繁體名）、舊分類歸併、商品三級分類選擇、分類上限 1000、收發存按大類歸集、匯入欄名別名；農產品收購類型隨農業模組顯示；GCash 只在銷售幣別為 PHP 時建立；Shopee 原表依表頭幣別。**不適用**：員工國籍／外幣薪資、期初成本外幣（屬 #73、#92，fork 沒有）；#76 四張報表未移植 |
| — | 241×93.1mm 三聯點陣紙 | `320a6ee` | 可移植（小） | **完成**（PAPERS.third／printStyle／pin-feed；補 fork 第三聯簽名欄 flex） |
| — | 預設關閉公網 IPv6＋管理員 opt-in | `84c1420` | 安全 | **完成**（CLI_HOST/EXPLICIT_HOST、網路設定卡、/api/settings/network；剔除隨附的 config.cloud 與匿名統計卡；無 IPv6 環境的端到端測試自動略過） |
| — | 大量 Codex 稽核修正（fix 類） | 多 | 修正 | 擇與 fork 不衝突者吸收 |

## 建議移植順序（低風險先）
1. 小而獨立：三聯紙、公網 IPv6 預設、儀表板眼睛切換
2. 獨立新功能：#118 分類批次、#102 體積運費、#116 圖片匯出、#120 期初修正、#108 多單發票
3. 與 fork 重疊的調和：#101 搜尋下拉 vs req14、#104 附件 vs req12
4. 較大：#82 對帳單徽章（含 #97 對帳單部分）、#99 共用倉、#100 空海運
5. 中國平台類：#109 1688 併進 cnOn

> **#109（2026-12-22）**：連同 #60 比價監控頁一起移植完成，見上表。
> - **#60**（`e56a2a8`，與 #73 海外員工在地化**混在同一 commit**，需拆分）：行情監控頁＋資料模型（server +212、index +125 行）。
> - **#101**（`f631caf`）行情監控的搜尋下拉 combobox（本已列「待調和」，與 fork req14 重疊）。
>
> 即整條中國平台子系統，且發行版（`--data-TW`）預設關閉，對 fork 主力台灣用戶價值為零。**建議：除非使用者確實需要完整 1688 子系統，否則比照 #98 暫緩（非直接移植）。** 目前先剔除夾帶的 1688 按鈕（已於 #116/#103 處理），不引入殘缺的半套。

## 稽核修正吸收紀錄
- `8ac092e`：匯入表頭以正式欄名優先、「單位」欄不再被當成往來單位、明細欄寬可觸控拖曳、維修收款記門市並檢查門市權限、從別頁開採購申請不再找不到。
- `dbbfe9e`：匯入採購／銷售單用包裝單位且未填價時，價格乘上換算率；糧食車輛／運輸頁重畫不再重複掛點擊事件；複製採購單保留行運費。
- `bd7cd29`：首頁卡片、待辦與新增按鈕依權限顯示，隱藏金額時分類圓餅圖也一併隱藏。
- `1cf85bb`：附件下載帶檔名與 `nosniff`；Android App 開 PDF 附件改用系統應用（舊 App 仍可存檔）。
- `3ea69ce`：入出庫單取消關聯來源單時清掉來源行。`fbee5ab`（#65、#70）：申請人在「任一人簽」的步驟會自動排除自己、車輛搜尋不再失去焦點。`f3fb253`：列印頁尾留出簽收空間。
- `d8fe728`、`36aa93e`、`0e045ff`、`beebad3`、`216ff9d`、`2633822`、`4daecd3`、`486a5c7`、`45d50c1`：逐段比對，其餘都是修 fork 沒有的功能（#60 以外的 #73～#96、#119、#122～#128），不套用。
- 未採用：`dbbfe9e` 對沒有成本權限的採購員隱藏採購單價（會讓採購員看不到自己開的單價）。
- 比對時另外修掉的錯（上游與 v2.22.1.6 都有）：單據附件的檔名被上傳者姓名蓋掉；訂單詳情的附件區讀不到檔案；發票附件按鈕無反應。另修本分支移植 #103 帶進來的錯：變體建檔未填單位時報錯。
- `3beee3c`（b4）：序號追溯權限（客戶、電話、維修金額依權限遮罩）、只有完全相符才帶出客戶。測試 `fork-serial-trace-permission`。
- `700932e`（b2）：變體建檔負數價格擋下、分類下拉修正。
- `f060baf`（b6）：帶圖匯出權限（`inv.export`／`project.cost`）、倉庫範圍、分批載圖。
- `a105a44`（b8）的 #108 部分：發票門市隔離、金額分配 `allocatedAmount`、不同幣別不可合開（預設幣別走 `invoiceLinkCurrency`）；#109 部分隨 #109 移植。

## 已移植明細
### #97 訂單明細「發票已開具」橫幅（commit 待記）
- 伺服器 `visibleData`：為 sales/salesReturn/purchase/purchaseReturn 附上 `invoiceSummary`（state/label/count/invNos/latestDate，有金額權限才帶金額）。沿用 fork 既有 maskOrder（只遮 sales/salesReturn），purchases 僅附 summary 不改遮罩；用 `listV` 不用 `list`。保留上游 `saveInvoice`/`deleteInvoice`/`data.invoices` 的 storeScope 強化（fork 已有 storeScope）。
- 前端 `orderInvoiceMeta`/`orderInvoiceBanner`：訂單明細顯示紅色「發票已開具/已收到」橫幅；金額幣別改用 `currencyFor`/`baseCurrency`（不寫死 CNY）。在 `orderView` #ovAttach 前以 `typeof` 守衛呼叫。
- **未移植**：#97 的「對帳單已開票狀態」部分（`statementPayMeta`/`statementInvCell`/對帳單改版），相依上游對帳單功能（#82/#107），留待那批一起做。
- 測試：`tests/fork-invoice-badge.test.mjs`（刪除上游 `invoice-issued-badge.test.mjs`，因其含未移植的對帳單斷言）。
