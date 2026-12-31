# AI 協作規範 / AI Contribution Guidelines

本檔適用於所有在本 fork（`wartw/x.erp`）上工作的 AI 助理（Claude、Codex、Copilot 等）。
This file governs every AI assistant working on this fork. Read it before making any change.

本 fork 由上游 `Zyc009234/x.erp` 分支而來，並在其上**額外新增了自有功能**（目前：網頁介面多語系／繁體中文）。
**原作者以簡體中文為主；本 fork 以繁體中文（台灣用語）為主**：介面預設繁體、README 與文件以繁體撰寫。
維護目標有三：跟上原作者的更新、確保安全、保住本 fork 多出來的功能。

---

## 1. 只同步原作者的更新 / Sync upstream only

- 預設**只做同步原作者（upstream）的更新**，不主動改動與同步無關的程式碼、相依套件、設定或版本號。
- 同步流程：
  1. `git fetch upstream main`（upstream = `https://github.com/Zyc009234/x.erp`）。
  2. 先看 `git log` / `git diff` 了解這次 upstream 改了什麼，寫成一句話摘要。
  3. 依第 2、3 節檢查後再合併。
- 不新增功能、不重構、不升級套件，除非使用者明確要求。
- 不自行 `git push`、不自行建 tag、不自行發 release，除非使用者明確要求。

## 2. 同步前先檢查資安與後門 / Security gate before merging

把 upstream 的新變更合併進來**之前**，必須先檢查，發現問題先修正或攔下，不要先合併再說：

- **外連與資料外洩**：有沒有新的對外連線、上傳、telemetry、把業務資料或憑證送到第三方網域的程式碼。
- **後門**：有沒有寫死的帳密、隱藏管理員、萬用密碼、可被繞過的授權檢查、`eval`／動態載入遠端程式碼、可疑的 `child_process`／`exec`。
- **憑證**：有沒有把 token、private key、API key 寫進 repo。
- **相依套件**：`package.json` / lockfile / vendor 目錄有沒有被換成可疑來源。
- 發現疑似後門或資安風險：**先停下來回報使用者**，在修正或移除之前不要合併該變更。
- 既有的安全設計（例如 `src/server.js` 的 vendor 白名單、路徑穿越防護）不可被放寬。

## 3. 保護本 fork 新增的功能 / Protect this fork's additions

同步時要做**差異判斷**，不能讓原作者的更新直接覆蓋掉本 fork 多出來的功能。

本 fork 目前的自有新增（更新時務必保留，衝突時以保留本功能為原則，再讓兩者相容）：

| 功能 | 關鍵檔案 |
| --- | --- |
| 網頁介面多語系（可擴充語言） | `src/vendor/i18n.js`（語言註冊表 `LANGUAGES`） |
| 繁體中文詞庫 | `src/vendor/i18n-zh-TW.json` |
| 繁中詞庫產生器 | `tools/gen-i18n-zh-tw.mjs` |
| 簡轉繁共用規則（OpenCC＋台灣 ERP／資訊用語校正，結果可重複轉換不變） | `tools/zh-tw-convert.mjs` |
| 介面預設繁體中文（未主動選過語言者一律繁體；`languageChosen` 標記主動選擇） | `src/vendor/i18n.js` 的 `defaultLanguage:'zh-TW'`；`src/index.html` 的 `setInterfaceLanguage` |
| 繁體 README 與轉換工具 | `README.md`、`tools/readme-zh-tw.mjs` |
| 語言資源白名單 | `src/server.js` 的 `VENDOR` 陣列 |
| 設定頁語言選單 | `src/index.html`（`#sLanguage`，由註冊表動態產生） |
| 多語系測試 | `tests/i18n-zh-tw.test.mjs`、`tests/i18n-en.test.mjs` |
| 回應壓縮（gzip／brotli） | `src/server.js` 的 `sendBody`、`COMPRESSIBLE` |
| 商品分類用上下層記錄存（`{id,name,parentId}`，meta `categoryTree`；商品 `categoryId`；名稱不含「/」）；`product.category`／`settings.categories` 的斜線路徑只是自動產生的相容副本，原作者的路徑程式照常可用，由 `put('products')`／`setMeta('settings')` 掛勾同步回分類記錄；升級時備份 `pre-category-tree-*.db` 再轉換，不改寫商品原文字；分類管理改為名稱＋上級（新增子分類、改名、移動、合併）；畫面顯示「A > B」 | `src/category-tree.js`；`src/server.js` 的 `catTree`、`put`／`setMeta` 掛勾、`writeAll` 的 `afterRestore`、`backup()` 的 `categoryTree`、`saveEntity` 的 `categoryId`、`publicSettings` 的 `categoryTree`、`/api/category-tree*`；`src/index.html` 的 `catTreeNodes`／`catTreeIndex`／`catText`／`catShown`、`nlManage` 的 `catTreeRowsHtml`、`nlTree*`；`docs/categories.md`；`tests/fork-category-tree.test.mjs`。同步原作者的分類程式時：新寫入商品分類的地方照常寫路徑即可（掛勾會關聯），但不要讓名稱含「/」的資料繞過 `categoryName` |
| `/api/data` 資料雜湊與快取（沒變就不重傳） | `src/server.js` 的 `apiDataFor`、`dbRevision`、`apiDataHead`；`src/index.html` 的 `reload()`、`api()` 的 `opts` |
| 資料量擴充測試 | `tests/fork-db-scaling.test.mjs` |
| `/api/data` 只傳變更（協定 2：`X-Data-Proto: 2`、`X-Data-Base`；回 `delta` 或 `dataFull`，完整資料走 `/api/data/full` 並快取壓縮結果） | `src/server.js` 的 `apiDataBuild`、`apiDataDelta`、`apiDataJson`、`/api/data/full`；`src/index.html` 的 `loadData`、`dataStore*`；`tests/data-delta.test.mjs` |
| 單據讀取快取（觸發器記錄變更到 `doc_changes`，只重讀有變的單據；快取物件凍結，被修改時自動退回一般讀取） | `src/server.js` 的 `DOC_CACHE`、`docCacheSync`、`listV`、`docMemo`；`visibleData` 一律用 `listV` 讀取 |
| 異地備份（外部資料夾、S3 相容儲存，AES-256-GCM 加密、保留天數、還原；Docker 預設 `XERP_BACKUP_DIR=/backup`，沒掛載到主機不准啟用） | `src/backup-offsite.js`（SigV4、加密、排程）；`src/server.js` 的 `offsite`、`/api/offsite-backups*` 路由、`autoBackup` 裡的 `offsite.tick`、`pmRestoreDatabase` 保留 `offsiteBackup` 設定；`src/index.html` 的 `uxOffsiteBackups`；`tools/backup-decrypt.mjs`；`docs/backup.md`；`tests/backup-offsite.test.mjs` |
| 預設密碼 `admin123` 只能從伺服器本機登入（遠端用它登入一律 403，改過密碼即解除；示範模式除外） | `src/server.js` 的 `login`（`DEFAULT_ADMIN_PWD`、`isLoopbackIp`）；`src/portal.js` 的 `/api/portal/login`；`tests/fork-default-password.test.mjs` |
| 兩步驟驗證（TOTP＋備用碼）與通行金鑰（WebAuthn），入口與帳套伺服器各自檢查 | `src/auth-factors.js`；`src/server.js` 的 `factors`、`login` 的 `secondFactor`、`issueSession`、`/api/auth/*`；`src/portal.js` 的 `factors`、`portalAuthFactors`、`finishPortalLogin`（入口自己處理 `/api/auth/*`，不轉給帳套）；`src/index.html` 的 `afterLogin`、`passkeyLogin`、`uxAuthFactors`；`docs/login-security.md`；`tests/auth-factors.test.mjs` |
| 預設帳套名稱「預設公司」（新安裝直接使用；從原作者版本升級、名稱沒改過的自動改名，使用者取的名稱不動） | `src/portal.js` 的 `DEFAULT_COMPANY_NAME`、`migrateDefaultCompanyName`；`tests/portal.test.mjs` 三處斷言改為「預設公司」；`tests/fork-default-company.test.mjs` |
| 系統預設值跟著介面語言：首位管理員名稱「管理员」當介面文字翻譯（資料不改，原作者測試照舊）；列印簽名欄預設值在設定頁顯示為介面語言、未修改時仍存原文；繁體「製單」「經手」等也能自動填名 | `src/index.html` 的 `I18N_SYSTEM_NAMES`、`uiDefault`／`fromUiDefault`、`SIGN_TW`；`tests/fork-system-defaults.test.mjs` |
| 可設定本位幣（本 fork 發行版為 TWD）與任意幣別匯率表；總帳自動核算支援所有有匯率的幣別，入帳時鎖定整張匯率表（`eventBase`／`eventRates`）。沒設定本位幣時行為與原作者相同（人民幣、人民幣對比索） | `src/currency.js`（`base`、`rates`、`finmindRate`）；`src/server.js` 的 `forkBaseCurrency`（啟動時一次改標 CNY→TWD，先備份）、`refreshRates`／`/api/currency/refresh`（FinMind，使用者要求、預設關閉、只送幣別代碼）；發行版帶 `--base-currency TWD`（`Dockerfile`、`windows/xerp-service.ps1`、`fnos/pkg/cmd/main`）；前端 `fxRatesCard`、`curSym`；`docs/currency.md`；`src/server.js` 的 `BASE_CUR`；`src/accounting.js` 的 `BASE`、`B`；`src/index.html` 的 `baseCurrency`、`currencyOptions`、`convertCurrency`；`tests/fork-currency.test.mjs` |
| 整數幣別（TWD、JPY、KRW、VND、IDR，`currency.js` `PLACES`）金額到整數；單據存 `amountStep`（分）與 `amountRound`（`half` 四捨五入／`up` 進位，只用於行金額）；`tax-money.js` `toStep`／`portionStep`／`splitStep`；總帳跨幣別換算後取整數 | `src/currency.js`、`src/tax-money.js`、`src/gap-features.js` `priceOrder`／`taxPortion`、`src/server.js` `stepRound`／`orderAmountStep`、`src/index.html` `CUR_PLACES`／`stepRoundUi`、`tests/fork-amount-rounding.test.mjs` |
| 年度／季度歸檔（已結清單據移到 `archive/<年>.db`；互相引用的單據一起移動；帳戶 `archiveCarry` 結轉、庫存 `归档结转` 流水；先備份、可撤銷最近一次；歷史查詢分頁、月度匯總、Excel） | `src/archive.js`（含 `backupFiles`／`reconcile`／`importYear`）；`src/server.js` 的 `archive`、`/api/archive*`、`pmRestoreDatabase` 結尾的 `archive.reconcile()`、異地還原取回缺少的歸檔年度、`acctBalance` 加 `archiveCarry`、主檔刪除檢查 `archive.references`；`src/index.html` 的 `acctCarry`、`uxArchiveAdmin`、`uxArchiveHistory`；`docs/archive.md`；`tests/archive.test.mjs` |
| Android 兩個 App 建置時轉成台灣繁體（`tools/zh-tw-android.mjs` + 已提交的 `tools/android-zh-TW.json`；`盘点中`、`在库`、`示例` 這些要和伺服器資料比對的字串不轉，見 `KEEP`）；伺服器收到 `X-Xerp-Lang: zh-TW` 時錯誤訊息轉繁體 | `tools/zh-tw-android.mjs`、`tools/android-zh-TW.json`、兩個 `build-*.ps1`、`src/server.js` `zhTwText`、`tests/android-zh-tw.test.mjs` |
| 系統寫入的資料用繁體（發行版啟動參數 `--data-locale zh-TW`／`XERP_DATA_LOCALE`）：管理員名稱、內建角色、主倉庫、預設資金帳戶、預設單位；舊安裝一次把沒改過的簡體預設改名（先備份 `pre-data-locale-*.db`，單據裡記錄的管理員名稱一起改）。open-api.js 的機器角色在伺服器端改名，不改原作者檔案 | `src/server.js` 的 `DATA_TW`、`zhTwText`（移到檔案開頭）、`sysName`、`DEF_UNIT`、`ADMIN_NAMES`、`forkDataLocale`；`src/portal.js` 的 `ADMIN_ROLE_NAME`；`Dockerfile`、`windows/xerp-service.ps1`、`fnos/pkg/cmd/main`；`tests/fork-data-locale.test.mjs` |
| 示範資料庫（`seed()`）在 `--data-locale zh-TW` 時，業務自由文字（商品／客戶／供應商／員工／快遞名稱、分類、單位、地址、費用類別與備註、示範公司名）轉繁體（`twD`）；狀態／出入庫類型／收付款別／員工在職狀態／DOC_KINDS 財務類別等**列舉值不轉**（canonical，由 i18n 顯示）。這些欄位介面上是 `data-i18n-user` 不經執行期翻譯，故須存繁體 | `src/server.js` 的 `twD`、`seed()`（各業務欄位包 `twD`）、首次啟動 `setMeta('settings',{company:twD(...)})`；`tests/fork-default-db-zhtw.test.mjs` |
| 訊息通知新增 Telegram（`getUpdates` 自動找聊天 ID）與 LINE（Messaging API，broadcast 或 push；LINE Notify 已停用）；Token 不回傳前端 | `src/notify-chat.js`（測試用 `XERP_TELEGRAM_API`／`XERP_LINE_API`）；`src/server.js` 的 `chatChannels`、`deliverNotify`、`/api/settings/notify/telegram-detect`、`/api/settings/notify/line-check`、`publicSettings` 的遮罩；`src/index.html` 的 `notifyChatBody`、`notifyTgDetect`、`notifyLineCheck`；`docs/notify.md`；`tests/fork-notify-chat.test.mjs` |
| 瀏覽器擴充功能（原作者的 `extensions/xerp-order-importer`）放進所有安裝包，設定頁可下載 zip，Release 也附 zip | `src/zip-lite.js`（只用內建模組的 zip 寫入器）；`src/server.js` 的 `/api/plugin-extension.zip`；`src/index.html` 的 `#ptExtBtn`；`tools/pack-extension.mjs`；`Dockerfile`（`COPY extensions`）、`.dockerignore`、`windows/build-windows.ps1`、`fnos/build-fnos.ps1`、`.github/workflows/docker.yml`；`tests/fork-extension-package.test.mjs` |
| 首頁靜態內容（登入畫面、頂部列）由伺服器先轉成繁體再送出，網址列預覽與載入瞬間不會出現簡體；選了其他語言的瀏覽器（cookie `xerp_lang`）拿到原文，由前端翻譯；切換語言時若不一致會重新載入一次 | `src/server.js` 的 `indexHtmlFor`、`zhTwFull`；`src/index.html` 的 `syncShellLanguage`；`tests/fork-shell-zh-tw.test.mjs` |
| 密碼最長 256 字元、任何符號都可；表單不再修剪密碼前後空白；入口的成員視窗填密碼給已有帳號會真的重設（以前被忽略卻顯示已儲存），同步到所有帳套並登出 | `src/server.js`（`createUser`、`/api/password`、`PUT /api/users/:id`）；`src/portal.js` 的 `pwdProblem`、`setAccountPassword`、`/api/portal/members*`；`src/index.html` 的 `readForm`、`fieldHtml`；`tests/fork-password-length.test.mjs` |
| 異地備份 S3 服務商預設（AWS S3、Cloudflare R2、Vultr、其他相容） | `src/backup-offsite.js` 的 `S3_PROVIDERS`、`s3Preset`；`src/index.html` 的 `#offS3Prov`、`s3Show`；`docs/backup.md`；`tests/fork-s3-providers.test.mjs` |
| 登入記錄（帳號、結果、方式、IP、裝置、裝置 ID、指紋、新裝置）與登入防護（帳號／IP 失敗次數鎖定，依記錄計算；Cloudflare Turnstile 或 Google reCAPTCHA v2，擇一，預設關閉，是使用者要求的對外連線）；入口與單一帳套共用同一個模組 | `src/login-guard.js`（`captchaProvider`、`verifyCaptcha`、`XERP_TURNSTILE_URL`／`XERP_RECAPTCHA_URL` 測試用）；`src/server.js` 的 `guardedLogin`、`/api/login-guard`、`/api/login-log`、`/api/ping` 的 `turnstileSiteKey`；`src/portal.js` 的 `portalGuardBefore`、`portalGuardRecord`、`/api/portal/login-guard`、`/api/portal/login-log`、`/api/portal/info`；`src/index.html` 的 `deviceInfo`、`setupTurnstile`、`loginExtras`、`uxLoginLog`、`uxLoginGuard`；`docs/login-security.md`；`tests/fork-login-guard.test.mjs` |
| 品牌：系統名稱、圖示、登入頁副標題與說明、頁尾（系統歸屬、版權標注）；存在 `brand.json`（入口設 `XERP_BRAND_FILE` 讓各帳套共用，只有全域管理員能改），伺服器把標題、圖示、描述寫進送出的網頁；頁尾固定保留一行連到本程式原始碼（AGPL-3.0） | `src/branding.js`；`src/server.js` 的 `brand`、`/api/brand`；`src/portal.js` 的 `/api/portal/brand`；`src/index.html` 的 `applyBrand`、`uxBrand`、`SOURCE_URL`；`tests/fork-branding.test.mjs` |
| 隱藏維護管理員（給維運者，無密碼、只能 YubiKey/FIDO2 登入，可多把、可增刪；登記限伺服器本機或一次性 `maint-enroll` 檔案；不是後門：無內建金鑰）：入口層級，登入後是全域管理員 | `src/maintenance-admin.js`；`src/portal.js` 的 `maint`、`maintKeys`、`/api/portal/maintenance*`、`users.maintenance` 欄位、密碼登入擋 `__maintenance__`、`syncCompanyUsers` 跳過；`src/server.js` 的 `/api/users` 與 `createUser` 保留名；`src/index.html` 的 `uxMaintenance`（`#maint`）；`docs/login-security.md`；`tests/fork-maintenance-admin.test.mjs` |
| 採購到貨核銷（額外選項，不取代「入庫」）：逐行填實收、差異原因、差額結案；應付金額按實際到貨計算 | `src/server.js` 的 `receivePurchaseOrder`、`settleLineClose`、`settledOf`；`src/index.html` 的 `purchaseReceiveModal`、`poArrivalStats`；`tests/fork-purchase-receive.test.mjs` |
| 中國大陸專用功能開關（快遞鳥電子面單、淘寶／拼多多／京東／抖音匯入、瀏覽器擴充功能與 1688 外部比價監控）：發行版（`--data-locale zh-TW`）預設關閉，關閉時畫面隱藏、相關 API 回 403；沒有該參數時預設開啟（原作者行為） | `src/server.js` 的 `CN_ROUTES`、`cnEnabled`、`/api/settings` 的 `cnFeatures`；`src/index.html` 的 `cnOn`、`CN_PLATFORMS`、`#sCnOn`；`tests/fork-cn-features.test.mjs` |
| 二次驗證政策（未驗證過的裝置才需要第二因素，TOTP 或通行金鑰皆可；管理員用密碼登入時一定要有第二因素，沒有就強制設定 `mustSetup2fa`；已成功登入過的裝置免驗，依登入記錄的裝置 ID／指紋判斷）：入口與單一帳套共用 | `src/auth-policy.js`（`decide`、`canLinkSocial`）；`src/auth-factors.js` 的 `hasSecond`、`secondPasskey`、`loginOptions`；`src/login-guard.js` 的 `deviceSeen`；`src/portal.js` 的 `secondGate`、`finishPortalLogin` 的 `mustSetup2fa`；`src/server.js` 的 `login` 第二因素段、`guardedLogin` 的 prompt 不計失敗；`src/index.html` 的 `show2fa`、`PENDING_2FA`、`loginPasskey2fa`、`#l2faPasskey`；`tests/fork-social-login.test.mjs` |
| 維護管理員的帳套模組上限（維護管理員 > 一般管理員）：維護管理員可限定每個帳套能用的模組，一般管理員的 `/api/settings` 只能在上限內開關、不可超出；上限存在帳套自己的 `settings.moduleCap`、由帳套伺服器強制，入口以「每次啟動產生、只傳給子行程」的共用密鑰（`XERP_PORTAL_SECRET`）寫入 | `src/server.js` 的 `moduleCap`、`enabledModules` 取交集、`/api/settings` modules 過濾、`fromPortalMaint`、`/api/module-cap`（`auth:false`，驗密鑰）、`apiDataHead` 帶 `moduleCap`、`PORTAL_SECRET`；`src/portal.js` 的 `PORTAL_SECRET`（spawn env 傳子行程）、`/api/portal/maintenance/module-cap`；`src/index.html` 的設定頁模組鎖、`uxModuleCap`；`tests/fork-module-cap.test.mjs` |
| 第三方帳號登入（Google／LINE／Facebook，**只綁定**：登入頁按鈕只讓已綁定的帳號登入，不自動註冊新帳號；綁定要先有第二因素；是使用者要求的對外連線，預設關閉，密鑰存入口、遮罩不回傳前端；OAuth 授權碼流程，id_token 由伺服器對供應商 TLS 直連取得故不另驗簽） | `src/social-login.js`（`startUrl`、`callback`、`peekTicket`／`takeTicket`、`resolve`／`bind`／`unbind`、`adminConf`／`publicConf`／`saveConf`、`XERP_*_AUTH_URL`／`XERP_*_TOKEN_URL`／`XERP_FACEBOOK_ME_URL` 測試用）；`src/portal.js` 的 `social`、`/api/portal/social/*`、`reqOrigin`、`/api/portal/info` 的 `social`；`src/index.html` 的 `renderSocialButtons`、`handleSocialReturn`、`socialBindStart`、`uxSocialConfig`、`#lSocial`；`docs/login-security.md`；`tests/fork-social-login.test.mjs` |
| 真實客戶端 IP 解析（反向代理／Docker 橋接後，優先 `CF-Connecting-IP`、次 `X-Forwarded-For` 最左側非私有、再退回 socket；去除 `::ffff:` 前綴；信任代理來源可設定、非信任 peer 忽略標頭；供登入記錄／簽核稽核／打卡共用） | `src/client-ip.js`（`stripMapped`、`isPrivateIp`、`peerIsTrustedProxy`、`resolveClientIp`、`XERP_TRUST_PROXY_IPS`）；`src/portal.js` 的 `portalClientIp`、`proxy` 轉送的 `x-xerp-client-ip`；`src/server.js` 的 `clientIp`；`tests/fork-client-ip.test.mjs` |
| 歸檔年份動態（讀主庫實際有可歸檔資料的年份，不給固定清單） | `src/archive.js` 的 `archivableYears`、`overview`；`src/index.html` 的 `uxArchiveAdmin`；`tests/fork-archive-years.test.mjs` |
| 破壞性操作強制備份＋備註原因（`/api/reset-demo`、`/api/clear` 執行前先 `VACUUM INTO` 完整備份，失敗則不執行；記 `meta.destructiveLog`；reason 在 UI 與 API 皆必填，缺少回 400、不備份不執行） | `src/server.js` 的 `destructiveBackup`、`/api/destructive-log`、`uxBackupFiles` 的 `pre-(restore\|reset-demo\|clear)` 清單；`src/index.html` 的 `clearAll`、設定頁 `reset` 動作；`tests/fork-destructive-backup.test.mjs` |
| 登入記錄保留預設 90 天＋每日清理（`login-guard.js` `DEFAULTS.keepDays=90`、`pruneOld` 每日 `setInterval`；管理員查全部、一般使用者只看自己已具備於 `/api/login-log`） | `src/login-guard.js` 的 `DEFAULTS.keepDays`、`pruneOld`；`src/server.js` 的 `/api/login-log`；`tests/fork-login-guard.test.mjs` |
| 可設定預設銷售稅率（台灣營業稅預設 5%、可自訂、留空則台灣版 5%）；套用發票與銷售預設稅率 | `src/server.js` 的 `/api/settings` `salesTaxRate`；`src/index.html` 的 `defaultTaxRate`／設定頁 `sSalesTaxRate`／`saveSalesTaxRate`；`tests/fork-tw-localization.test.mjs` |
| 利潤率參考價（req 9）：可設定利潤率（`profitMarkup`，台灣版預設 11%、可留空），在**商品清單**與**銷售單行**額外顯示「成本＋利潤參考價」＝成本×(1+利潤率)，**只供參考、不寫進售價**（營業稅 5% 另以稅額顯示給客戶，見在地化列）。經 `publicSettings` 下發前端 `db.settings.profitMarkup` | `src/server.js` 的 `/api/settings` `profitMarkup`（0–100，空則清除）；`src/index.html` 的 `profitRate`／`profitPrice`、商品清單「含利潤參考價」欄、`orderModal` 的 `costWarningHtml` 參考價列、設定頁 `sProfitMarkup`／`saveProfitMarkup`；`tests/fork-profit-markup.test.mjs` |
| 管理員專屬「登入安全」設定分頁（第三方登入／品牌與登入頁／登入防護／登入記錄／維護管理員集中於此，不再散在個人帳號卡片；`guardAdmin()` 才顯示） | `src/index.html` 的 `securitySettingsPage`、`pageSettings` 的 `security` 分頁、`gotoSecurity` |
| 維護管理員簽章與線上授權設計草案（req 3/4/5，Ed25519 簽章設定檔＋客戶端內建公鑰驗章、線上租約＋兩段式程式碼驗證、私有授權主機 `wartw/xerp-auth`）——**僅設計未實作**，不含對外連線 | `docs/design/maintenance-authorization.md` |
| 請假審批升級（req 10）：起訖日期時間 `startAt`/`endAt` 依共用工時設定自動換算天數/小時（`workHoursConf`／`leaveHours`，前端 `workHoursUi`／`leaveHoursPreview` 即時預估）；多層簽核（`settings.leaveFlow` 部門主管→人資→總經理，`buildLeaveApproval`／通用 `advanceApproval`／`leaveStepPerm`）；代理人 `deputyId`；單上直接顯示附件與簽核進度（`leaveView`／`docAttachInline`／`approvalProgressHtml`）；可見範圍含本人/代理人/各關簽核人；工時與審批設定 `/api/settings/work-hours`、`/api/settings/leave-flow`（admin）＋前端 `workHoursFlowModal` | `src/server.js` 的 `workHoursConf`／`leaveHours`／`advanceApproval`／`buildLeaveApproval`／`leaveStepPerm`／`/api/leaves*`／`/api/settings/work-hours`／`/api/settings/leave-flow`／leaves 可見範圍；`src/index.html` 的 `renderLeaves`／`leaveView`／`docAttachInline`／`approvalProgressHtml`／`workHoursUi`／`leaveHoursPreview`／`workHoursFlowModal`；`tests/fork-leave-approval.test.mjs` |
| 上下班打卡＋加班申請（req 15）：所有登入帳號皆可打卡（`punches` 集合、`/api/punch` 自動 in/out、記 `ctx.ip` 真實 IP）；工時依 `workHoursConf` 彈性區間 `flexIn`/`flexOut` 換算，超出不計（`punchDayMinutes`，前端 `punchDayMinutesUi`）；加班申請 `overtimeRequests` 可事後補填、走與請假同一套多層簽核（`buildLeaveApproval`／`advanceApproval`／`overtimeStepPerm`）；可見範圍本人/HR/各關簽核人；前端 `pagePunch`（導覽列 `punch`，mod:hr 全員可見） | `src/server.js` 的 `punches`／`overtimeRequests`（COLS/DATED/visibleData want）、`punchDayMinutes`、`/api/punch`、`/api/overtime*`、`overtimeStepPerm`；`src/index.html` 的 `pagePunch`／`renderPunch`／`otRow`／`punchDayMinutesUi`、NAV `punch`；`tests/fork-attendance-punch.test.mjs` |
| 打卡驗證（GPS 地理圍欄、公司 Wi-Fi、NFC 標籤）：預設關閉；管理員在打卡頁「打卡驗證設定」開啟，只有勾選且有地點/網路/標籤的方式才生效（`punchActiveMethods`），打卡須通過任一項；非管理員的 `settings.punchRules` 只看得到啟用的方式，看不到座標、BSSID、標籤 ID；App 由 `XerpApp.punchContext(reqId, json)` 讀取，結果回 `window.__xerpPunchContext`；瀏覽器只能 GPS（HTTPS）與 Chrome 的 Web NFC；手機回報可被刻意偽造，紀錄保留方式與距離供人事核對；台灣版距離單位用公尺 | `src/server.js` 的 `punchRulesConf`／`punchVerify`／`/api/settings/punch-rules`／`/api/punch` 的 `verify`／`publicSettings`；`src/index.html` 的 `punchGather`／`punchRulesModal`／`doPunch`／`punchUnitM`；`android*/src/**/PunchSensors.java`、兩個 `MainActivity` 的 `punchContext`／`cancelPunch`、Manifest 定位/Wi-Fi/NFC 權限；`tests/fork-punch-verify.test.mjs` |
| 台灣營運在地化（`--data-locale zh-TW`／前端 `db.settings.dataTw`）：付款方式去支付寶/微信、改信用卡/金融卡/行動支付（`METHODS`／`METHODS_ALL`，前端 `METHODS()`）；預設資金帳戶改現金/銀行帳戶/信用卡（`ensureAccounts`）；發票類型改統一發票（二/三聯）/電子發票/收據、預設稅率 5%（前端 `invTypes`／`invTypeDefault`／`defaultTaxRate`，伺服器 invoice `invType` 預設）；示範快遞改台灣業者與離島分區（`seed()` carriers）；維修故障話術／收費項按鈕帶入與固定資產預設類別用 `uiDefault()` 存繁體；內建銷售合約正文用 `twD()` 轉繁（`gap-features.js` `contractPreview`，deps 多傳 `twD`）；視覺化合約範本的預設內容塊與「新條款」用 `uiDefault()` 顯示（`agVisualTemplate` 的 `agUi`，輸入框不經執行期翻譯）；從單據生成合約的內建正文、明細表頭與標題用 `twD()`（`agri-grain.js`，`AGRI.create` deps 多傳 `twD`）；用語 OVERRIDES 增 增值稅→營業稅、銀行卡號→銀行帳號、聯絡電話/聯絡人/聯絡方式 | `src/server.js` 的 `METHODS`／`METHODS_ALL`／`ensureAccounts`／`publicSettings` 的 `dataTw`、invoice `invType` 預設；`src/gap-features.js` 的 `twD`、`contractPreview`；`src/index.html` 的 `METHODS`／`invTypes`／`invTypeDefault`／`defaultTaxRate`／維修話術與收費項 `uiDefault`／固定資產 `category`；`tools/zh-tw-convert.mjs` OVERRIDES；`tests/fork-tw-localization.test.mjs`、`tests/fork-default-db-zhtw.test.mjs`、`tests/fork-data-locale.test.mjs`、`tests/fork-contract-template-zh-tw.test.mjs` |
| 銷售單直接開採購單（req 6）：銷售單（非作廢）新增「生成采购单」按鈕，向 `GET /api/orders/sales/:id/purchase-prefill`（perm:purchase）取預填（商品、基本單位數量、成本參考單價＝行成本、行備註含成本備註，備註帶來源銷售單號與原備註），前端以 `orderModal('purchase',null,null,{seed})` 開新採購單、供應商留空由使用者選；只回預填不建單 | `src/server.js` 的 `/api/orders/sales/:id/purchase-prefill`；`src/index.html` 的 `salesToPurchase`、`orderOps` sales 分支按鈕、actions `salesToPurchase`；`tests/fork-sales-to-purchase.test.mjs` |
| 可搜尋下拉（req 14，與上游 #101 合併）：`type:'search'` 與上游 `searchable:true` 都走 `fselectHtml`／`wireFormCombos` | `src/index.html` 的 `fieldHtml`、`fselectHtml`、`wireFormCombos`；`tests/searchable-product-select.test.mjs` |
| 單據內頁附件區（req 12）：附件改從各單據自己的「檢視頁」上傳／檢視／刪除。通用機制：`openModal` 會自動掃描 `[data-doc-attach="col\|id"]` 佔位並掛上 `docAttachInline`；視圖只要插入 `${typeof attachBox==='function'?attachBox(col,id):''}`（**務必用 `typeof` 守衛**，因原作者測試會把單一視圖函式抽到隔離環境執行，見本節下方幣別守衛說明）。目前已加：訂單檢視 `orderView`（銷售／採購／銷售退貨／採購退貨，用 `#ovAttach`）、`docView`(stockDocs)、`transferView`(transferDocs)、`grainView`(grainDocs)、`repairView`(repairOrders)、`engView`(engJobs)、`purchaseRequestView`(purchaseRequests)、`shipView`(shipments)、`productionView`(productionOrders)、`glVoucherView`(glVouchers)、`advView`(advances)、請假 `leaveView`(leaves)、盤點 `checkOpen`(checkDocs)、快遞帳單 `billView`(shipBills)、農事 `farmLogDetail`(farmLogs)、地塊 `openPlotActionModal`(fieldPlots)、報價單 `uxQuotePreview`(quotations，改用 `openModal` 開啟，附件區才會自動掛載、附件檢視視窗也不會被原本 z-index 200 的 `uxOverlay` 蓋住)。發票／報銷／合約已各有自己的附件區故不重複加；配送單（只有編輯表單）、薪資、考勤（只在清單內顯示）沒有獨立檢視頁，不加。走 `/api/document-files/:col/:id`（按單據類型＋單據 ID 嚴格隔離，各單據互不相通）。頂部通用「单据附件」選單與清單列「附件／拍照」欄保留不變 | `src/index.html` 的 `attachBox` 助手、`openModal` 的 `[data-doc-attach]` 自動掛載、各 `*View` 的 `attachBox`／`orderView` 的 `#ovAttach`、共用 `docAttachInline`；伺服器 `src/agri-grain.js` 的 `/api/document-files/:col/:id*`（col+recordId 過濾、`spec` 白名單）；`tests/fork-document-files-scope.test.mjs` |
| 合約線上簽署（req 7）：業務在「關聯／確認單」桌面產生一次性簽署連結發給客戶，取代當場遞手機簽名；公開頁 `/contract-sign?token=…` 為獨立繁體頁（簽名畫布＋瀏覽器指紋），只讀取合約標題/往來單位/正文/日期，**不外露金額、成本、內部備註、來源快照**；簽署一次性（再次 409）、逾期失效，記錄簽署人/時間/IP（`ctx.ip` 真實 IP）/UA/指紋/簽名圖；可停用重發連結 | `src/server.js` 的 `/api/contracts/:id/sign-link`／`/revoke-sign-link`、`contractByToken`、公開 `GET /api/public/contract/:token`（`auth:false` 已脫敏）／`POST .../sign`（`auth:false` 一次性）、`contractSignPage()` 與 `/contract-sign` serve 分支；`src/index.html` 的 `contractSignLinkModal`、`agContractDesk` 線上簽署按鈕；`tests/fork-contract-sign.test.mjs` |
| 合約公司表頭（LOGO、公司名稱、地址、電話、統一編號）：列印合約、合約與業務確認桌面、可視化範本預覽最上方顯示；公司 LOGO 在「開票、銀行與 LOGO」上傳（`settings.companyLogo`，PNG/JPG/WebP ≤120 KB，伺服器驗證），沒上傳則沿用銷售單列印範本的 LOGO；選了多公司列印抬頭時改用該抬頭資料與它自己的 LOGO（手機列印可切換）；可視化範本 `layout.letterhead` 可關閉（預設開） | `src/index.html` 的 `contractLetterheadInfo`／`contractLetterheadHtml`、合約列印 `renderBody`、`agContractDesk`、`agVisualTemplate` 的 `letterhead` 欄位與預覽、`companyInfo` 的 LOGO 上傳；`src/server.js` `/api/settings` 的 `companyInfo.logo`；`src/agri-grain.js` `/api/contract-layouts` 的 `letterhead`；`tests/fork-contract-letterhead.test.mjs` |
| 自動檢查更新（伺服器啟動約 30 秒後、之後每天一次讀本 fork 的 `updates.json`；只通知全域管理員，不下載不安裝；全域管理員可在版本更新關閉，`XERP_UPDATE_AUTO_CHECK=0` 整個停用）；盤點助手 App 與主程式一樣每天檢查、核對 SHA-256、由系統確認安裝；瀏覽器擴充功能比對伺服器帶的版本並提示（擴充功能有改時要調高 `manifest.json` 的 `version`） | `src/portal.js` 的 `autoCheckUpdate`／`autoCheckStatus`／`startAutoCheck`、`/api/portal/update` 的 `auto`、`PUT /api/portal/update/auto`（`portal_meta` 的 `updateAutoCheck`／`updateNotice`）；`src/index.html` 的 `updateAutoRender`／`updateAutoLoad`／`updateNoticeShow`／`updateNoticeCheck`、actions `updNoticeGo`／`updNoticeHide`；`android-scanner/src/com/xerp/scanner/UpdateChecker.java`、`UpdateProvider.java`、Manifest 的 `REQUEST_INSTALL_PACKAGES` 與 provider；`src/server.js` 的 `bundledExtensionVersion`、`/api/ecommerce/plugin-ping` 的 `extensionVersion`；`extensions/xerp-order-importer/popup.js` 的 `showExtUpdate`；`docs/self-update.md`；`tests/fork-update-auto-check.test.mjs` |
| 銷售單↔採購單連動（上游 #75 併 req 6）：「缺貨轉採購單」走上游 `/direct-purchase`；fork 的「生成採購單」要一起送 `salesSource`，才會顯示採購狀態並在到貨時提醒 | `buildSalesPurchaseIndex`、`notifyLinkedSalesOnPurchaseArrival`（在交易結束後送，文字走 `twD`）；`tests/fork-sales-purchase-link.test.mjs` |
| 維修應收規則（上游 #72）：`repairBilled`＝已完工／已交付或已收過錢；伺服器與前端各一份，**要一起改**；維修統計的待收也用它 | `tests/fork-repair-receivable-import-freight.test.mjs` |
| A 組功能中與上游不同、同步時要保留的地方：退貨運輸單用「退貨取貨」派單（不是上游 `/api/deliveries/return-from-order`）、`openCameraScan`、維修序號必填開關、折舊撤銷刪除該月全部流水（`depFinance`）、撤銷重收用 `orderAct`、`PRINT_COLS` 含 `color`／`img`、`companyInfo` 設定（合約我方資料）、工具列在直排時 `flex:none` | `tests/fork-return-transport-repair-stats`、`fork-undo-pay-depreciation-color`、`fork-list-columns-redo`；細節見 `docs/design/upstream-3.0.5-sync.md` |
| Excel／CSV 匯出入跟著介面語言（欄名、工作表名、檔名），匯入時把翻譯後的欄名對回原文 | `src/index.html` 的 `sheetLang`、`fileNameLang`、`DEMAND_HEADS`、`importedHeaders`；`tests/fork-stock-report-templates-76.test.mjs` |
| 台灣範例與地址辨識：示範資料、匯入範本、輸入提示用台灣的公司／地址／電話；`--data-locale zh-TW` 時縣市取代省份（`TW_REGIONS`、`SHOWN_PROVINCES`、`parseTwAddr`），舊資料的省份仍有效 | `src/server.js`、`src/index.html` 的 `SAMPLE_ADDR`／`sampleText`／`parseSmartAddr`；`tests/fork-taiwan-samples.test.mjs` |
| 範本欄名寫出時翻譯、匯入時反查詞庫還原：**新增任何匯入功能都要經過 `readSheet` 或 `importedHeaders`**，否則認不得自己的範本 | `src/vendor/i18n.js` 的 `source`／`known`、`src/index.html` 的 `importedHeaders` |
| 系統產生的備註用 `twT` 樣板（固定文字跟資料語言，插入值不動）；伺服器端金額符號用 `baseSym()`，不寫死 `¥` | `src/server.js` |
| 台灣版重量單位用台斤（0.6 公斤）與公斤，**不用「斤」**：`grainJin`、`grainPriceKg`、`GRAIN_UNIT_KG`；單據記 `wetJinKg` 讓修改時換算一致 | `src/index.html`、`src/server.js` 的 `grainKg`／`grainQuantity`、`src/agri-grain.js` 的 `grainTerms`；`tests/fork-bins-freight-payroll-twd.test.mjs` |
| v3.0.7 運費與補差取整數、只用本位幣：`splitBase`、`roundBase`、前端 `legBase`；分段運費欄位叫 `baseAmount`／`freightLegTotal`（上游叫 `cnyAmount`／`freightTotalCny`，合併時要改名）；`landedCarrierCny` 存的是本位幣 | `src/server.js`、`src/gap-features.js`、`src/index.html`；`tests/fork-v307-twd.test.mjs` |
| v3.0.8 對帳單用沖帳金額 `payAmt`（外幣付新台幣訂單）；單據不記上游的 `exchangeRate`；匯入預覽在伺服器認繁體並保留單位／供應商檢查；內建收支科目以簡體儲存、`finCatShown`／`finCatStored` 轉換；`portal.js` 補印隨機初始密碼 | `src/index.html`、`src/server.js`、`src/gap-features.js`、`src/portal.js`；`tests/fork-v308-twd.test.mjs`、`tests/fork-stock-report-templates-76.test.mjs` |
| 台灣模式的文字補漏（v3.0.8.1）：下拉選單的內建詞用繁體（`UNITS_TW`、`DEPTS_TW`）；列舉值（科目、報銷類別、客戶等級）仍存簡體，輸入框用 `enum`／`enumStored` 顯示繁體並轉回；伺服器存檔時用 `canonFinCat`／`canonWord` 統一；舊資料由 `forkDeptNames()` 整理一次並先備份，還原備份時走同一套 `unifyDoc`；總帳用 `priorWords`／`mappedSubject` 避免把只改寫法的紀錄當成來源變動；匯出用 `exportCells`；推播用 `noticeText`（保留商品與客戶名稱） | `src/index.html`、`src/server.js`、`tests/fork-v3081-tw-text.test.mjs` |
| v3.1.0 同步時與上游不同、之後同步要保留的地方：發票、報價分享、維修退款的幣別一律退回本位幣（`invoiceCurrencyOf`、`repairMoneyText` 用 `FX.format`、`bsFloorPrice` 以本位幣成本換算）；公開頁（線上報價、自助報修）經 `twPage` 轉繁體；`reload()` 走 `loadData()`（協定 2），帳號切換時清掉 `dataStore`；訂單檢視的附件放在「發票與附件」分頁的 `#ovAttach`（不用上游 `agDocFilesOf` 區塊）；工具列在 ≤1180px 不改直排；快遞鳥面單取消／列印／物流查詢歸 `CN_ROUTES`；行動版 App（`android-mobile/`）更新只認本 fork、四段 versionCode、建置時轉繁體；沒設本位幣時銷售幣別可選任何外幣（上游 3.x 行為） | `src/server.js`、`src/index.html`、`src/currency.js`、`android-mobile/`、`tools/zh-tw-android.mjs`；`tests/fork-version.test.mjs`、`tests/fork-no-paid.test.mjs`、`tests/dot-final-wave2-session-isolation.test.mjs` |
| 公開頁的文字（v3.1.0.1）：`twPage(html, [名稱…])` 用 `zhTwKeep` 只翻固定文字、保留使用者輸入的名稱；`/api/public/`、`/r/`、`/q/` 的錯誤訊息轉繁體，瀏覽器開啟時顯示提示頁。新增公開頁時要把使用者輸入的欄位列進去 | `src/server.js`、`tests/fork-v3101-public-pages.test.mjs` |
| v3.1.1 同步時與上游不同、之後同步要保留的地方：`receivePurchaseOrder` 仍用 fork 版（只補上 `checkPoReceivable`、整數／序號／四位小數檢查）；報銷沖抵拆分按幣別最小單位（`FX.stepCents`，台幣整數元）；手動抹零與糧食退貨的備註用 `twT`／`twD`、金額符號用 `baseSym()`；日報月報的成本幣別用 `baseCurrency()` 不寫死 CNY；商品匯入的繁體表頭用 `headForms` 認編碼欄；糧食退貨統計含台斤 0.6、公噸 1000；不收 `tools/verify-release-manifest.mjs` 與行動版 CI 發佈 | `src/server.js`、`src/index.html`；`tests/fork-v311-twd.test.mjs` |
| v3.2.0 同步時與上游不同、之後同步要保留的地方：`portal.js` 遇到某家公司的資料庫遺失時只跳過那家、不擋全部、不建空庫（`COMPANY_DB_MISSING`）；`receivePurchaseOrder` 仍用 fork 版（可用 `lineId`／`lineIndex`／商品辨識）；使用者填的正規表示式一律走 `runUserRegex`（逾時 200 ms）；客戶電話可帶分機、`tw_mobile` 模式；`special-materials.js` 由 `twD`、`roundBase` 注入文字與取整；中國手機號規則只在 `cnOn()` 顯示；工資、外包金額依幣別取整；批次停用商品要先問 `archive.references`；App 換到歷史網址前先詢問；`win-admin-recovery.js` 用 `IsInRole` 判斷管理員並排除 `__maintenance__`；不收鴻蒙相關程式與測試 | `src/server.js`、`src/portal.js`、`src/special-materials.js`、`windows/win-admin-recovery.js`；`tests/fork-v320-sync.test.mjs` |
| Windows 安裝檔的畫面、錯誤訊息、捷徑與使用說明直接寫成繁體（不經 zhTwText）。同步上游 `windows/` 時：新文字要手動翻成繁體，錯誤代碼不變；`xerp-service.ps1` 維持純 ASCII，它的英文錯誤由 `.iss` 的 `ErrorTextTw` 翻譯；`ledger-paths.js` 的原因由 `win-admin-recovery.js` 的 `reasonTw` 翻譯；AppId 不變；捷徑改名時把舊名加進 `[InstallDelete]`；`ChineseTraditional.isl` 取自 Inno Setup 官方 `Files/Languages`（Inno Setup License，保留檔頭） | `windows/xerp.iss`、`windows/build-windows.ps1`、`windows/win-admin-recovery.js`、`windows/ChineseTraditional.isl`；`tests/fork-windows-installer-zh-tw.test.mjs`；實機檢查 `tests/windows-installer-drive.ps1`、`.github/workflows/windows-installer.yml` |
| 本機使用說明：`src/help-tw.json`（只有繁體，`translate="no"`）、`GET /api/help`、`pageHelp`／`helpSearch`；取代上游的雲端 AI 助手，不連外。介面按鈕改名時要一起改說明，測試會檢查「」裡的名稱是否存在；新增功能請補一則 | `src/help-tw.json`、`src/index.html`、`src/server.js`；`tests/fork-local-help.test.mjs` |
| 員工個人行事曆：`empEvents`、`/api/emp-events`、頁面 `myCalendar` 與「人事管理 → 員工行事曆」。員工只看自己的（以員工檔案的登入帳號對應，`data.myEmployee`）；人事看全部並可代排，代排的行程員工唯讀；私人行程對人事與管理員只露出時間（`empEventView`），操作紀錄也不寫標題 | `src/server.js`、`src/index.html`；`tests/fork-employee-calendar.test.mjs` |
| 分段運費以本位幣入帳（匯率為「1 外幣 = ? 本位幣」，原幣寫在備註）、工資幣別依匯率表、台灣版國籍預設台灣、到貨核銷可填上架儲位 | `src/server.js` 的 `freight-legs` 路由、`payCurrencies`、`saveEntity` 的員工檢查、`receivePurchaseOrder`；`tests/fork-bins-freight-payroll-twd.test.mjs` |

- 若 upstream 改了這些檔案（尤其 `i18n.js`、`server.js` 的 `VENDOR`、`index.html` 的語言選單、英文詞庫 `i18n-en.json`），**手動合併**：吸收 upstream 的修正，同時保留本 fork 的多語系結構，不要整檔覆蓋。
- 若 upstream 新增了介面中文文案，需同步補進各語言詞庫：
  - 英文：補 `src/vendor/i18n-en.json`。
  - 繁中：重跑 `node tools/gen-i18n-zh-tw.mjs <OpenCC/data/dictionary>` 重新產生 `i18n-zh-TW.json`。
- README 最上面的「與原作者版本的差異」由本 fork 維護，同步時保留；新增或移除 fork 功能時一併更新。
- upstream 改了 README 時：先合併內容，再跑 `node tools/readme-zh-tw.mjs <OpenCC/data/dictionary>` 轉成繁體，最後人工檢查 Git「儲存庫」與倉儲「倉庫」等需要看語境的用詞。新的台灣用語請加進 `tools/zh-tw-convert.mjs` 的 `OVERRIDES`，不要只在單一檔案手改。
- 介面預設語言必須維持繁體（`defaultLanguage:'zh-TW'`），不可被 upstream 改回簡體。
- **原作者自 2.21.7 起也有自己的繁中**（他版本的 `src/vendor/i18n.js`、`src/vendor/i18n-zh-TW.json`、`tests/i18n-zh-tw.test.mjs`）。同步時這三個檔案**一律保留本 fork 的版本**：原作者的詞庫仍有大陸用語（用戶、端口、軟件、智能、二維碼等約 100 條）且少約 4 千筆；他的 i18n.js 沒有語言註冊表、預設繁體與 `languageChosen`。他在 index.html 的語言選單、`setInterfaceLanguage` 改動也以本 fork 的註冊表寫法為準。他新增的介面文字照常重跑詞庫產生器納入。
- upstream 若修改 `visibleData`：新加的讀取一律用 `listV(col)`，不要用 `list(col)`；不可修改 `listV` 回傳的物件（要改就先複製，例如 `{...o}`）。驗證時用 `XERP_DOC_CACHE_STRICT=1` 跑全部測試，任何修改共用物件的程式都會直接報錯。`XERP_DOC_CACHE=0` 可關閉讀取快取。
- `__maintenance__` 是保留帳號名，任何地方都不可當一般帳號建立或列出；維護金鑰只能從伺服器本機或 `maint-enroll` 檔案登記，同步時不可放寬這個限制。
- 新增 `src/*.js` 模組時，要同時加進 `Dockerfile`、`.dockerignore`（白名單）、`windows/build-windows.ps1`、`fnos/build-fnos.ps1` 的複製清單（`backup-offsite` 測試會檢查）。異地備份是使用者自己的儲存，不是原作者的付費雲端，請勿和 3a 節混淆而刪除。
- upstream 若修改帳戶餘額公式（前端 `acctBal`、伺服器 `acctBalance`）：一定要保留 `archiveCarry`（前端 `acctCarry(a)`），否則歸檔後餘額會少算。upstream 新增會「從全部歷史加總」的計算時，要確認歸檔後仍正確（見 `docs/archive.md`）。
- upstream 若修改登入（伺服器 `login`、入口 `/api/portal/login`、前端 `doLogin`）：要保留二次驗證政策（入口 `secondGate`、伺服器 `login` 的第二因素段，走 `src/auth-policy.js` 的 `decide`，支援 TOTP 與通行金鑰、裝置信任 `loginGuard.deviceSeen`、管理員 `mustSetup2fa`）、預設密碼的本機限制、登入記錄與防護（`guardedLogin`／`portalGuardBefore`／`portalGuardRecord`，前端送出 `loginExtras()`）、第三方登入（`/api/portal/social/*`、前端 `handleSocialReturn`）；入口登入成功後的流程在 `finishPortalLogin`，原作者改那段時要搬進去。第三方登入只認已綁定帳號，不可改成自動建立帳號；`social_binding` 綁定要先有第二因素。Google／LINE／Facebook 的 token 端點是使用者要求的對外連線，client secret 只存入口、遮罩後才回前端，不可寫進 repo。
- **幣別**：程式裡代表「本位幣」的地方一律用 `BASE_CUR()`（伺服器）、`BASE`／`B`（總帳）、`baseCurrency()`（前端），不要寫死 `'CNY'`；只有原作者的人民幣對比索相容路徑保留 `'CNY'`／`'PHP'`。原作者測試會把前端單一函式抽到隔離環境執行，所以被抽出的函式裡要寫成 `typeof baseCurrency==='function'?baseCurrency():'CNY'`。`four-feature-integration-ui` 的幣別選項數改為 20（新增新台幣等）。
- upstream 若修改 `/api/data` 或前端 `reload()`：保留協定 2（只傳變更），不要改回每次下載全部資料。原作者自 2.22 起也有自己的 `X-Data-Hash` 版本（`apiDataFor` 只回 `dataUnchanged`）：同步時保留本 fork 的協定 2，但要吸收他加進快取鍵與 `apiDataHead` 的內容（例如門市範圍 `userStoreScope`、`allowedStores`）。他的 `tests/db-scaling.test.mjs` 第 3 支測試已改成檢查協定 2；本 fork 自己的資料量測試改名為 `tests/fork-db-scaling.test.mjs`。
- 語言註冊表（`src/vendor/i18n.js` 的 `LANGUAGES`）以本 fork 為準；原作者新增語言（例如 2.22 的西班牙文 `es`）時，把那一筆加進本 fork 的註冊表（含 `locale`），詞庫檔照原作者的。
- **原作者 2.22 的 WebDAV 網盤備份（未加密 JSON 上傳）不保留**：本 fork 把 WebDAV 做成異地備份的第三種目的地（`src/backup-offsite.js` 的 `davRequest`／`davList`，一律加密、`http://` 只限本機或內網）。原作者的 `/api/settings/webdav`、`/api/backup/webdav*` 路由、`webdavModal`、每日 `pushWebdavBackup` 已移除，設定頁按鈕改開異地備份；舊設定由 `forkWebdavToOffsite` 在啟動時搬一次。原作者測試 `todo-batch-b5`、`todo-batch-b6-a` 的 WebDAV 案例已移除，`fix-v2221-security-store` 第 1 支改查 `/api/offsite-backups/config`；本 fork 的測試是 `tests/fork-webdav-offsite.test.mjs`。同步時原作者若再改這些 WebDAV 程式，一律丟棄。
- 西班牙文詞庫（`i18n-es.json`）也要涵蓋本 fork 新增的介面文字：新增中文字串時，英文、西班牙文都要補（`tests/fork-i18n-es.test.mjs` 會檢查）。
- 併入上游區塊後要跑 `tests/fork-undefined-names.test.mjs`（抓呼叫了卻沒定義的函式），並用瀏覽器實際開一次相關頁面；其他測試多半只抽單一函式執行，頁面空白也會全綠。
- 原作者新增只在中國大陸用得到的功能（例如新的電商平台、快遞介面）時，把它的 API 加進 `CN_ROUTES`、畫面加上 `cnOn()` 判斷。
- 原則上**不翻譯業務資料**（商品名、客戶名、公司名、備註、金額、列舉值）；只翻介面文案。

## 3a. 不保留任何付費功能 / No paid features

本 fork 已**移除上游所有付費功能**：雲端服務會把資料或流量交給第三方伺服器，屬資安風險；啟用碼機制會連到作者伺服器並綁定本機。同步 upstream 時**不得重新引入**：

- 雲端備份上傳／下載／還原到作者伺服器（`/api/cloud/*` 路由、`cloudReq`、`cloudBackupNow`、`cloudDownload`、`cloudRestore`、`cloudAutoTick`、`cloudEncrypt`／`cloudDecrypt`、`CLOUD_MAGIC`）。
- 遠端存取隧道（`cloudTunnelStart`／`cloudTunnelStop`／`tunnelForward`／`cloudTunnelState`，連往 `*.zhaoyoucai.xyz` 的 WebSocket）。
- 授權碼購買／續費／兌換、套餐、自訂遠端地址（slug）。
- `config.cloud` 設定、啟動時的 `cloudAutoTick`／`cloudTunnelStart` 計時器。
- 前端「雲服務」頁（`pageCloud`、`cloudLoad`、`cloudDraw`、`data-act="cloud*"` 處理器、導覽列 `id:'cloud'`）。
- 整個 `cloud/` 目錄（中繼伺服器）及其測試（`audit-v2180-cloud`、`audit-v2182-tunnel`）。
- 匿名使用統計／遙測（`statsTick`、`STATS_URL`、設定頁「匿名使用统计」、`tools/stats-server/`）。`tests/api.test.mjs` 有一支測試確認啟動後**不會**送出遙測，不可刪除或改回。
- 功能啟用碼機制：`/api/settings/redeem`、`XP-`／`PT-` 碼、`FEATURE_PUBKEY`、`parseFeatureCert`／`verifyFeatureCert`、`hasFeature`、`unlockedFeatures`、`featureDetails`、`ENCRYPTED_TPL_VAULT`／`decryptVaultPreset`、`ensureInstallId`／`deviceCode`、設定頁「功能激活」卡片與 `redeemCode` 處理器。
- 原作者加密隨附的現成範本（`ENCRYPTED_TPL_VAULT`）：不解密、不收錄。

**啟用碼所開通的功能改為免費內建**（使用者 2026-12-30 決定）。程式是 AGPL-3.0，可以修改；做法是拿掉啟用碼檢查、直接提供功能，不連到作者伺服器，權限檢查至少和原本一樣嚴：

- 套打（`preprint`）：伺服器直接接受，前端 `canPreprint` 為 true；起始版型 `PP_STARTERS` 是本 fork 自己設計的。
- 精簡工作區（原 `mod_inventory_lite`）：`WORKSPACE_PROFILES`、`PUT /api/settings/workspace-profile {profileId}`（限管理員，空字串＝完整工作區），預設完整。fork 自己新增的路由要記得加進 `blockedPrefixes`；`slimSupplierEdit` 讓原本就有往來單位權限的人在精簡工作區仍可新增供應商。
- 之後原作者再把新功能放到啟用碼後面，照同一做法處理，測試在 `tests/workspace-profile-activation.test.mjs`、`tests/fork-no-paid.test.mjs`。

- 收款助手 App（`payrelay/`，作者用來監聽微信／支付寶到帳以發授權碼）。
- 雲端 AI 助手與知識庫（`src/ai-helper.js`、`src/help-kb.json`）、鴻蒙原型（`harmony-mobile/`，台灣用不到且無法在 CI 建置）。
- 連到原作者網站的功能：問題回報（`FEEDBACK_URL`、`fbPost`／`fbTick`、`/api/feedback`、`pageFeedback`）、打賞（`tipModal`、內嵌收款碼 `WECHAT_PAY`、登入頁「請作者喝杯咖啡」）、演示列下載連結，以及 README 的打賞區塊與收款碼圖片。`src/` 內**不得出現 `zhaoyoucai.xyz`**。

### 版本更新只認本 fork

- 伺服器只從 `https://raw.githubusercontent.com/wartw/x.erp/main/updates.json` 讀版本清單（可用 `XERP_UPDATE_REPO` 覆蓋），安裝包網址必須以 `https://github.com/wartw/x.erp/releases/download/` 開頭（`UPDATE_PKG_PREFIX`）；Android 客戶端 `MainActivity.java` 同樣規則。
- 根目錄 `updates.json` 只能列本 fork 自己發布的安裝包。**同步 upstream 時不要採用原作者的 `updates.json`**，否則使用者會被引導安裝含付費功能與遙測的原版。它由 `release-manifests` 工作流程自動產生，不需手動編輯。
- **一鍵更新**（`src/self-update.js`，v3.1.0.2）：平台啟動的 `portal.js` 只當監督程序，真正的服務是它的子程序。套件是 Release 的 `xerp-app-<版本>.json.gz`（`tools/pack-app.mjs`，檔案清單取自 `Dockerfile` 的 `COPY`；**新增程式檔要加進 Dockerfile**），解到 `<資料>/app-updates/<版本>`（Windows 是安裝目錄，因為服務以 SYSTEM 執行、ProgramData 一般使用者可寫）。順序：下載、核對 SHA-256、試開新版 → 停機 → 複製資料庫 → 試跑（這段期間一律回 503，不可寫入）→ 回報正常才開放；失敗就還原資料庫並退回。不可改成自動安裝、不可放寬網址與校驗、安裝必須是全域管理員並再輸入密碼。`XERP_SELF_UPDATE=0` 可關閉。測試：`tests/fork-self-update.test.mjs`，實機檢查：`.github/workflows/self-update.yml`。

### 版本號規則（四段）

- 本 fork 的版本號是 `原作者版本.修訂號`，例如以原作者 2.21.5 為基礎的第一個修訂版是 `2.21.5.1`。同步到原作者新版（例如 2.21.6）時，直接用三段的 `2.21.6`；之後 fork 自己再改，就是 `2.21.6.1`、`2.21.6.2`。同步的同時就加入 fork 自己的功能時，直接從 `.1` 開始（例如 `3.2.0.1`）。
- 版本要同時改：`src/server.js` 的 `VERSION`、`src/index.html` 的 `sideVer`、`fnos/pkg/manifest` 的 `version`、兩個 `AndroidManifest.xml` 的 `versionName`／`versionCode`。發版標籤是 `v<版本>`。
- Android versionCode 公式：`a*1000000 + b*10000 + c*100 + d`（`android/build-android.ps1`、`android-scanner/build-scanner.ps1`、`tools/updates.mjs` 一致）。版本比較支援四段：`src/server.js` 的 `cmpVer`、`tools/fnpack.mjs`、Android `MainActivity.compareVersion`。**同步 upstream 時不可改回三段公式**，否則手機收不到修訂版更新。

### 發布與版本控制全部在本 fork 的 GitHub

- **Docker**：只推到 `ghcr.io/wartw/xerp`（`.github/workflows/docker.yml`），離線映像包附在本 repo 的 Release。**不推 Docker Hub**、不提交任何 NAS 官方應用商店。
- **飛牛 fnOS**：fpk 放本 repo 的 Release；FnDepot 應用源是本 repo 根目錄的 `fnpack.json`（`tools/fnpack.mjs` 產生，只保留本 repo 發布的版本）。**不上架飛牛官方應用中心**。
- **Windows／Android**：安裝包只上傳到本 repo 的 Release（CI 透過 `tools/upload-release.mjs` 與 `GITHUB_REPOSITORY`）。
- **發版流程**：先寫 `docs/releases/v<版本>.md`（Release 說明，繁體），合併進 main 後推送標籤 `v<版本>`。CI 找不到 Release 時會自己建立（`tools/upload-release.mjs` 的 `create`，`XERP_RELEASE_CREATE=0` 可關閉），各平台安裝包自動上傳。`updates.json`、`fnpack.json` 由 `.github/workflows/release-manifests.yml` 在各平台建置跑完後**自動**產生並提交到 main（版本與更新說明取自標籤當時的 `fnos/pkg/manifest`，所以發版前要把 `changelog` 寫好；不會讓清單倒退）。需要時可在 Actions 手動執行並填標籤。
- Unraid 範本、`docker-compose.yml`、`Dockerfile`、Windows 安裝程式的網址都指向本 fork。
- **同步 upstream 時不要採用原作者的 `fnpack.json`、`updates.json`、`docker.yml` 映像名稱與 Docker Hub 設定**，那些會把使用者導回原版。

`tests/fork-no-paid.test.mjs` 會檢查上述程式碼、網址與路由都不存在；同步後這支測試失敗，代表有付費功能被帶回來，必須先移除再合併。

若 upstream 修改上述任何部分：**丟棄**那部分變更，只吸收其他修正。若 upstream 新功能依賴雲端或啟用碼，先回報使用者。若 upstream 新增**其他**付費機制，同樣移除，並補進本節與 `fork-no-paid` 測試。

> **注意，名字有 cloud 但必須保留**（它們是本地備份／完整歸檔的共用程式，移除會弄壞本地還原）：
> `CLOUD_TABLES`（還原資料表清單）、`pmCloudRestoreFiles`（歸檔圖紙還原）、`pmRestoreDatabase`（本地歸檔還原）、`cloudSnapshot`／`completeSnapshot`（快照引擎，本地每日備份與歸檔匯出都用）。
> 刪任何 cloud 相關程式碼前，先用 `grep` 確認它沒有被本地備份／還原路徑呼叫，並跑 `audit-v2182-restore`、`projects`、`ux-v2188-exchange-backup` 測試。

## 4. 修改 index.html 等介面檔的規則 / Editing UI files

- 介面上任何新增或修改的**固定中文字串**都會被 `i18n.js` 執行期自動翻譯；但要確認新字串有對應詞條（跑 `tests/i18n-en.test.mjs`、`tests/i18n-zh-tw.test.mjs` 會檢查有無遺漏）。
- 不要在介面硬寫**只有單一語言**而繞過翻譯層的文案（例如寫死英文 UI 字串，繁中／簡中就翻不到）；需要固定不翻的（如語言名稱）要標 `translate="no"` 或 `data-i18n-user`。
- 不翻的業務資料要標 `data-i18n-user`。

## 5. 驗證 / Verification

- 動到 i18n、`server.js`、`index.html` 後，至少跑：
  `node --test tests/i18n-en.test.mjs tests/i18n-zh-tw.test.mjs`
- 其餘測試逐檔 `node tests/<name>.test.mjs`。合併 upstream 後要和合併前比對失敗清單，確認**沒有新增失敗**（部分測試需 build 產物或會偶發 SQLite `database is locked`，屬既有狀況）。
- 不確定或可能破壞相容性時，先回報使用者再動手。

### 同步原作者 Android 程式時

- 原作者新增或修改 App 的中文字串後，執行 `node tools/zh-tw-android.mjs gen <OpenCC 字典資料夾>` 重新產生 `tools/android-zh-TW.json`，`node tools/zh-tw-android.mjs check` 要顯示全部涵蓋。
- 新增「拿中文和伺服器資料比對」的程式碼時，`tests/android-zh-tw.test.mjs` 會失敗：判斷該字串是伺服器存的資料（加進 `KEEP`，不轉）還是 App 自己產生的文字（加進測試的 `REVIEWED`）。
