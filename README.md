# x.erp

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/wartw/x.erp)](https://github.com/wartw/x.erp/releases/latest)

## 與原作者版本的差異

本儲存庫（wartw/x.erp）是 [Zyc009234/x.erp](https://github.com/Zyc009234/x.erp) 的 fork，會持續同步原作者的更新（同步前先做資安檢查），**目前同步到原作者 v3.2.0**（付費、雲端、AI 助手與遙測除外），差異如下。安裝包一律從本儲存庫的 [GitHub Releases](https://github.com/wartw/x.erp/releases) 下載；原作者的官網、線上演示與 FnDepot 應用源分發的是原版，不要混用。

**語言**
- 介面預設繁體中文（台灣用語），可切換簡體中文、English、Español；連網址列預覽、頁面載入瞬間也是繁體；README 與文件以繁體撰寫
- Android 兩個 App（主程式、掃碼盤點）也是台灣繁體；掃碼 App 收到的伺服器錯誤訊息同樣是繁體
- 系統預設值跟著介面語言，例如預設帳套「預設公司」、管理員名稱、列印簽名欄（製單、經手、倉管、領用／收貨人）
- 系統自己寫進資料庫的名稱也是繁體：管理員、內建角色、主倉庫、預設資金帳戶、預設單位「個」；從舊版升級會自動改名（先備份，自己改過的名稱不動）

**移除的功能（付費與連到原作者的服務）**
- 付費雲端備份、遠端存取隧道、授權碼購買／續費、原作者加密販售的現成範本
- 匿名遙測、問題回報、打賞、付款轉發
- 資料不經過任何第三方伺服器；對外連線只有自己開啟的功能：匯率自動更新（只送出幣別代碼）、訊息通知（群機器人、郵件、Telegram、LINE）、Cloudflare Turnstile 人機驗證

**不需要激活碼的功能**
- 原作者用激活碼開通的**精簡庫存工作區**與**套印範本**，本 fork 直接內建：每套安裝都能用、不連外；工作區由管理員切換，預設是完整工作區

**版本與發佈**
- 應用內檢查更新只看本儲存庫的 `updates.json` 與 Release；由管理員輸入密碼確認後可**一鍵更新**（Docker、飛牛、Windows），不會自動安裝
- **自動檢查更新**：伺服器啟動時和之後每天讀一次本儲存庫的 `updates.json`，有新版會提醒全域管理員（可在版本更新關閉）；盤點助手 App 和主程式一樣每天檢查一次；瀏覽器擴充功能會提示伺服器上有新版。安裝一律由人確認
- **使用說明**：系統內建可搜尋的操作說明，全部在本機，不連外、不使用 AI。
- **安全設定**（v3.1.1 起）：可用環境變數設定密碼最短長度、登入天數與允許的跨來源網站，見 [docs/SECURITY_HARDENING.md](docs/SECURITY_HARDENING.md)。
- Docker 映像（`ghcr.io/wartw/xerp`）、飛牛 fnOS、Windows、Android 安裝包都由本儲存庫的 GitHub Actions 建置發佈
- 版本號：前三段是同步到的原作者版本，第四段是本 fork 自己的修訂（例如 `v3.2.0.1`）

**資安強化**
- 預設密碼 `admin123` 只能從伺服器本機登入，遠端一律拒絕，改密碼後解除
- 密碼可長達 256 字元、可用任何符號
- 登入記錄（帳號、IP、裝置、裝置指紋、新裝置提示）；登入失敗次數鎖定；登入頁可加上 Cloudflare Turnstile 人機驗證，見 [docs/login-security.md](docs/login-security.md)
- 兩步驟驗證（驗證器 App＋備用碼）與通行金鑰（指紋、臉部、PIN 免密碼登入）；可設一個只能用 YubiKey 登入的隱藏維運管理員，見 [docs/login-security.md](docs/login-security.md)
- 原作者的 WebDAV 網盤備份會上傳未加密的整個資料庫，本 fork 改成異地備份的一種目的地：一律加密，且只允許 https（明文 http 只限本機或內網）

**自訂品牌與區域**
- 系統名稱、網頁標題、圖示、登入頁說明、頁尾（系統歸屬、版權標注）都可以自己設定（系統設定 → 品牌與登入頁）；頁尾會保留一行小字連到本程式原始碼（AGPL-3.0）
- 只在中國大陸用得到的功能（快遞鳥電子面單、淘寶／拼多多／京東／抖音匯入與瀏覽器擴充功能）可以關閉，台灣發行版預設關閉

**訊息通知**
- 每日經營提醒除了群機器人、郵件，新增 Telegram（貼上機器人 Token 後按「自動設定」就會找到聊天）與 LINE（LINE Notify 已停止服務，改用 LINE 官方帳號 Messaging API），見 [docs/notify.md](docs/notify.md)

**備份與資料量**
- 異地備份：外部資料夾、S3（下拉選單直接支援 AWS S3、Cloudflare R2、Vultr，及其他 S3 相容）或 WebDAV 網盤（堅果雲、Nextcloud、NAS），AES-256-GCM 加密、保留天數、可還原，見 [docs/backup.md](docs/backup.md)
- 年度／季度歸檔：已結清的舊單據移到 `archive/<年>.db`，可查詢歷史、出報表、匯出 Excel，可撤銷，見 [docs/archive.md](docs/archive.md)
- 效能：資料只傳變更部分、單據讀取快取、回應壓縮，資料量大時載入更快

**原作者新功能的調整**
- 原作者 2.22 新增的多門市、採購合批、多級儲位、批次電子面單、行事曆與待辦等功能都保留，介面文字改成台灣用語（門市、雲端硬碟、權杖、行程、新增、輸入、儲位、感熱、追蹤等）
- 原作者的「網盤直連備份」（WebDAV，上傳未加密的整個資料庫）不保留，改成加密異地備份的一種目的地，舊設定升級時自動搬過去
- 原作者新增的西班牙文介面，本 fork 新增的功能也補上了西班牙文
- 原作者的淘寶／拼多多訂單匯入瀏覽器擴充功能（Chrome／Edge）隨安裝包發佈（需先開啟「中國大陸專用功能」）：系統設定 → 瀏覽器擴充功能權杖 →「下載瀏覽器擴充功能」，GitHub Release 也附 `xerp-order-importer-<版本>.zip`；使用可撤銷的專用權杖

**商品分類**
- 子分類用上下層關係存（每個分類記住自己的上級），不再把「/」或空格接在名稱裡表示層級；畫面顯示成「飲料 > 茶類」；分類管理可新增子分類、改名、移動、合併；舊資料升級時自動轉換（先備份），見 [docs/categories.md](docs/categories.md)

**幣別**
- 本位幣為新台幣（NT$），可設定任意外幣匯率，手動輸入或自動抓臺灣銀行牌告（FinMind）
- 同一張訂單可用不同幣別付款；總帳自動核算支援所有幣別
- 新台幣、日圓、韓元等金額只到整數；每張訂單可選「四捨五入」或「無條件進位」
- 說明見 [docs/currency.md](docs/currency.md)


輕量級企業資源規劃（ERP）系統，面向中小企業，可部署在 **飛牛 fnOS NAS**、**Docker**（群暉、威聯通等任意 NAS）或任意裝有 Node.js 22+ 的機器上，透過瀏覽器多人同時使用。進銷存、財務、人事一站搞定，全部免費，完全離線可用，資料留在你自己手裡。

> **English**: x.erp is a free, open-source (AGPL-3.0) self-hosted inventory / ERP for small businesses — products, purchase & sales orders, returns, payments, multi-warehouse stock, finance and reports. Runs on fnOS, Docker (Synology, QNAP, Unraid, CasaOS / ZimaOS) or any machine with Node.js 22+. The UI defaults to Traditional Chinese; Simplified Chinese, English and Spanish are also available.

| 工作台 | 庫存 |
|---|---|
| ![工作台](docs/screenshots/dashboard.png) | ![庫存](docs/screenshots/inventory.png) |
| **銷售** | **收款記錄** |
| ![銷售](docs/screenshots/sales.png) | ![收款記錄](docs/screenshots/payments.png) |

<p align="center"><img src="docs/screenshots/mobile.png" width="260" alt="手機端"></p>

## 功能

- 商品（編碼、品牌、規格型號、安全庫存），編碼可留空自動生成；品牌支援搜尋、篩選和匯入匯出；庫存（出入庫流水、安全庫存預警）
- 商品分類支援父子級路徑（例如「電子產品/手機」），父級改名同步子級，按父級篩選會包含全部子分類
- 入庫單 / 出庫單：多行明細、掃碼槍錄入、作廢衝回；A4 / 二等分（針式）/ A5 列印，帶金額大寫與簽字欄
- 出入庫審核（可選，系統設定裡按入庫 / 出庫分別開啟）：新單先「待審核」，審核通過才改庫存；駁回需填原因，制單人可一鍵重開
- 多單位 / 多包裝條碼：商品可設基本單位 + 多級包裝單位（如 1 箱 = 10 中包裝 = 100 盒），每級可繫結自己的條碼、單獨售價，並設定預設採購 / 銷售單位；入庫、出庫、銷售、採購支援直接掃包裝碼帶出對應單位，庫存與成本始終按基本單位核算，基本單位使用後鎖定
- 列印範本（系統設定 → 列印範本）：各類單據可改標題（如「送貨單」）、抬頭地址電話、表頭項目、明細列的顯示 / 順序 / 列名 / 列寬 / 對齊、簽字欄、底部說明、字型、字號、LOGO 和紙張方向，帶即時預覽；空白表頭欄位和整列都為空的可選明細列不會列印
- 盤點單：建單時快照帳面，掃碼定位錄入實盤數，審核後自動生成盤盈 / 盤虧；錄入與審核權限分離；列印盤點表 / 盤點盈虧表
- 收發存彙總表：任意期間的期初、入庫、出庫、期末數量與金額，可列印、匯出；點開商品檢視明細帳（逐筆結存）
- 成本核算：可選移動加權平均或先進先出（FIFO），入庫自動記成本，出庫按所選口徑結轉
- 管理員成本修正：填寫原因後可修正當前商品成本，庫存數量不變，歷史銷售成本不回寫
- Excel / CSV 匯入商品和期初庫存：下載範本 → 填寫 → 預覽校驗 → 匯入，任何一行出錯都不會寫入
- 入庫單 / 出庫單 / 銷售單 / 採購單 Excel 批次匯入：按單據編號合併多行，支援不同日期和多張單據；整批校驗，失敗不寫入
- 電商訂單 Excel / CSV 匯入：淘寶、京東、拼多多、抖音小店統一範本；保留淘寶明細列名轉換，新平台原始匯出待真實樣表驗證。共用店鋪與 SKU 對應、四類預覽、重複跳過；確認生成待出貨銷售單，運費計入應收，實際出庫才扣庫存（[商家教學](docs/multi-platform-order-import-guide.md) · [介面說明](docs/ecommerce-import.md)）
- 銷售單、採購單（審核 / 出貨 / 入庫 / 收付款）：支援分批出貨、分批入庫和一張訂單多次執行，出貨/入庫統一生成關聯出入庫單，庫存只扣減一次；支援同一商品多行、0 元贈品行和手工修改行小計；銷售訂單可單獨填寫收貨地址
- 統計報表「客戶貢獻」：按客戶和時間段檢視銷售、退貨、毛利及訂單毛利，可匯出客戶彙總和訂單明細
- 客戶、供應商往來與應收應付，支援錄入接管舊帳的期初應收 / 期初應付；客戶檔案支援新增和刪除跟進記錄
- 客戶 / 供應商獨立收付款：可先登記預收 / 預付款，再核銷到訂單
- 財務收支流水、人事檔案、經營報表
- 角色權限：預置倉庫主管、倉管員、入庫員、出庫員、盤點員、商品專員、成本會計、只讀查詢、業務員，可新增自定義角色並逐項勾選權限（伺服器端校驗）
- 功能模組可按需啟用（預設只啟用庫存管理與商品管理，在 系統設定 → 常規設定 中開啟其他模組）
- 操作紀錄
- 開放 API（P0–P2）：管理員簽發/吊銷 HMAC 金鑰、應用與帳套範圍隔離、商品/庫存/客戶/銷售單介面、CRMEB 標準事件持久接收、冪等與庫存預佔；實際商城聯調待版本確認（[協議與使用說明](docs/open-api.md)）
- 列表支援勾選、全選本頁和批次操作：批次刪除商品/客戶/供應商/員工/臨時送貨/訂單等，批次作廢出入庫單、調撥單、盤點單、報銷和備用金，臨時送貨可批次標記已付
- 多倉庫 + 調撥單：多個倉庫 / 門店分開記庫存，出入庫單、盤點單、銷售出貨、採購入庫按倉庫進行，倉庫之間開調撥單；收發存彙總與明細帳可按倉庫統計
- 多公司 / 多帳套：管理員在 系統設定 → 公司管理 新建公司，每家公司使用獨立資料庫；登入頁選擇公司，登入後在頂部隨時切換，商品、客戶、庫存、財務報表互不影響
- 項目檔案：維護項目名稱、狀態、工期和負責人；出入庫單可關聯項目，按項目篩選和彙總，項目改名會同步已有單據
- 批次 / 保質期：按商品開啟；入庫記批號、生產日期、有效期（可按保質期天數自動計算），出庫先到期先出（已過期批次不會自動發出，報損出庫優先出過期批次），臨期 / 過期提醒，批次隨調撥走
- 條碼標籤列印：Code 128 條碼，40×30 / 50×30 / 60×40 熱敏標籤或 A4 不乾膠，可帶品名、規格、售價
- 補貨建議：按近期出庫速度、到貨週期、備貨天數、安全庫存與在途採購計算建議補貨量，按供應商一鍵生成採購單
- 序列號：按商品開啟，出入庫單、調撥單逐件登記（可掃碼，出庫可自動選號），查每一件的入庫、出庫、去向
- 往來對帳單：按往來單位和期間列出收出貨明細，銷售 / 採購模組啟用時帶應收應付餘額，可列印給對方蓋章
- 庫齡 / 呆滯品分析：按先進先出估算庫齡分段，標出多少天沒出庫的呆滯品和佔壓金額
- 庫存提醒推送：每天定時把庫存不足、臨期 / 過期批次、待審核單據發到企業微信、釘釘、飛書群機器人或任意 Webhook
- 盤點可按「2箱3」錄入，開啟「掃碼累加」後每掃一次 +1（Android用戶端連續掃碼）
- 資料存於本地 SQLite，每日自動備份（保留 30 天），支援 JSON 備份匯出 / 匯入
- 本 fork（wartw/x.erp）已移除上游的付費雲端服務（雲端備份上傳、遠端存取隧道、授權碼購買／續費），資料不經過任何第三方伺服器。異地備份可在「系統設定 → 資料 → 異地備份」設定外部資料夾或自己的 S3 相容儲存（加密上傳、可還原，見 [docs/backup.md](docs/backup.md)）；外網存取建議用 Tailscale／WireGuard 等自己掌控的方式
- 本 fork 新增登入安全：驗證器 App 兩步驟驗證（含備用碼）與通行金鑰（指紋、臉部、PIN 免密碼登入，需 HTTPS 網域），見 [docs/login-security.md](docs/login-security.md)

全部功能免費使用，基於 [AGPL-3.0](LICENSE) 協議開源。

## 目錄

| 路徑 | 說明 |
|---|---|
| `src/server.js` | 伺服器端：只依賴 Node.js 內建模組，資料庫使用內建 `node:sqlite` |
| `src/portal.js` | 多帳套閘道：全域帳號、公司管理、登入後切換，每家公司啟動獨立服務實例 |
| `src/open-api.js` | 開放 API：機器鑑權、範圍權限、事件處理、銷售對應和庫存預佔 |
| `src/index.html` | 前端單頁應用（由伺服器端提供） |
| `src/client.js` | Windows 桌面用戶端外殼（基於系統 Edge 核心的獨立視窗） |
| `tests/` | 後端介面與多帳套測試（`node --test "tests/*.test.mjs"`） |
| `fnos/` | 飛牛 fnOS 應用打包（manifest、生命週期指令碼、安裝嚮導） |
| `Dockerfile`、`docker-compose.yml` | Docker 映像（見下方「Docker 部署」） |

## 直接執行

需要 Node.js 22.13+（22.5–22.12 需加 `--experimental-sqlite`）：

```bash
node src/portal.js --data ./data --port 8686
```

瀏覽器開啟 `http://127.0.0.1:8686`，帳號 `admin`，密碼為安裝時設定的密碼；沒有設定時預設為 `admin123`，但本 fork 限制預設密碼**只能在伺服器本機登入**，登入後請立即修改。閘道會從 `9001` 起為各公司分配本機內部連接埠，可用 `--base-port 9100` 改起始連接埠；這些內部連接埠只監聽 `127.0.0.1`。

## Docker 部署（群暉 / 威聯通 / Unraid / 綠聯 / 極空間等）

映像只發布在本儲存庫的 GitHub 容器映像庫（GitHub Container Registry） `ghcr.io/wartw/xerp`（不上傳 Docker Hub），支援 amd64 和 arm64。在 NAS 的 Docker 介面裡請手動填寫這個映像地址。資料全部在容器的 `/data` 目錄（資料庫、每日自動備份、日誌），掛載出來後升級映像不丟資料。另外掛載 `/backup` 可啟用每日外部備份（見 [docs/backup.md](docs/backup.md)）。

```bash
docker run -d --name xerp --restart unless-stopped \
  -p 8686:8686 -v ./xerp-data:/data \
  -e XERP_ADMIN_PASSWORD=你的初始密碼 \
  ghcr.io/wartw/xerp:latest
```

或者用儲存庫裡的 [`docker-compose.yml`](docker-compose.yml)：`docker compose up -d`。瀏覽器開啟 `http://NAS地址:8686`，帳號 `admin`，密碼是 `XERP_ADMIN_PASSWORD`（**請務必設定**；不設定時預設 `admin123` 只能在伺服器本機登入，從 NAS 以外的電腦會被拒絕。忘記或沒設定時，在資料資料夾放一個 `admin-password.txt`，內容寫新密碼，重啟容器即可重設；`XERP_ADMIN_PASSWORD` 只在第一次啟動時生效）。

- **一鍵更新**（v3.1.0.2 起）：系統設定 → 常規設定 → 版本更新 → 檢查更新，不用拉映像或重建容器。說明見 [docs/self-update.md](docs/self-update.md)
- **升級**：`docker pull ghcr.io/wartw/xerp:latest` 後重建容器（compose：`docker compose pull && docker compose up -d`）
- **連不上 ghcr.io 時**：到 [Releases](https://github.com/wartw/x.erp/releases/latest) 下載離線映像包 `xerp-<版本>-docker-amd64.tar.gz`（ARM 裝置用 `arm64`），執行 `docker load -i xerp-<版本>-docker-amd64.tar.gz` 匯入，之後同上
- **環境變數**：`XERP_ADMIN_PASSWORD` 首次啟動的管理員密碼（本 fork 已移除匿名使用統計）；`TZ` 預設 `Asia/Shanghai`，台灣請設 `Asia/Taipei`
- **Unraid**：Docker 頁面底部的 Template Repositories 裡加上 `https://github.com/wartw/x.erp` 並儲存，然後 Add Container → Template 選 x.erp；範本見 [`unraid/xerp.xml`](unraid/xerp.xml)
- **CasaOS / ZimaOS / 各 NAS 應用商店**：本 fork 不提交到任何官方應用商店；商店裡的 x.erp 是原作者版本（含付費功能與遙測）
- 映像由 [GitHub Actions](.github/workflows/docker.yml) 在每次發版時自動建置

## 測試

`tests/` 下是後端介面測試：在臨時目錄啟動一個真實伺服器端，覆蓋出入庫、成本、多單位、盤點、出入庫審核與權限。發版前跑一遍：

```bash
node --test tests/api.test.mjs
```

線上演示模式另有測試：`node --test tests/demo.test.mjs`。

## 線上演示模式

設定環境變數 `XERP_DEMO=1` 啟動即為公開演示版：預設開啟全部模組，登入頁給出演示帳號，頂部常駐提示條；遮蔽改密碼、帳號和角色管理、推送、快遞鳥、匯入備份 / 清空。部署在本機反向代理後面時按 `X-Forwarded-For` 區分訪客。資料重置交給部署側，見 `tools/demo-server/xerp-demo.service`（每小時重啟並清空資料目錄）。

## Windows 安裝版

從 [Releases](https://github.com/wartw/x.erp/releases) 下載 `xerp-<版本>-windows-x64-setup.exe`（Windows 10 / 11 64 位），雙擊安裝：

- 安裝嚮導裡設定連接埠（預設 8686）和管理員密碼；自帶 Node.js，不用另裝任何東西
- 以背景服務執行（工作排程器「x.erp」，SYSTEM 身份開機自啟，崩潰自動重啟），不用登入 Windows
- 自動在防火牆放行該連接埠，僅限同一區域網路；區域網路中的其他電腦連到 `http://本機IP:8686`
- 資料在 `C:\ProgramData\XERP`；覆蓋安裝新版即可升級，升級和解除安裝都不刪資料

### 保留資料並重設管理員密碼（僅限本機的 Windows 管理員）

還有其他管理員帳號時，直接在「系統設定 → 使用者管理」重設即可。忘記的是唯一的 `admin` 密碼時，可以用 Windows 安裝檔覆蓋安裝來恢復：

1. 以本機 Windows 管理員身分重新執行 `xerp-<版本>-windows-x64-setup.exe`。
2. 偵測到既有資料（單一公司的 `erp.db`，或多公司的 `registry.db` 與 `companies\`）後，精靈預設選 **「正常升級（保留原使用者名稱和密碼）」**。正常升級或取消安裝都不會動到密碼。
3. 確定要重設時，自己選 **「保留資料並重設管理員密碼」**，核對精靈列出的管理員帳號、涉及的公司、停用帳號與登入狀態失效的提示，勾選本機管理員確認後設定新密碼（至少 12 碼）。
4. 系統沒有任何遠端免登入的恢復介面。執行時會先停止服務，新密碼不會出現在命令列參數或日誌裡；重設前自動備份到 `C:\ProgramData\XERP\backups\admin-recovery-*`；只改所選管理員的密碼並讓舊的登入失效，其他帳號、單據、庫存與附件都不動；停用的管理員不會被重新啟用，隱藏的維護帳號不在可選名單；多公司中途失敗會全部還原。帳號已設定的兩步驟驗證與通行金鑰仍然有效。

建置：`powershell -ExecutionPolicy Bypass -File windows\build-windows.ps1`（需要 x64 Node.js 22.13+ 和 Inno Setup 6：`winget install JRSoftware.InnoSetup`），產物為 `dist\xerp-<版本>-windows-x64-setup.exe`。

## Android用戶端

下載 `xerp-<版本>-android.apk`（Android 7.0 及以上）安裝。手機連上和伺服器端同一個 Wi-Fi，首次開啟填寫伺服器端地址，或點「自動查詢」掃描區域網路。

- 右下角掃碼按鈕：用相機掃商品條碼 / QR Code（EAN-13/8、UPC、Code 128/39/93、ITF、Codabar、QR、Data Matrix），結果填進當前輸入框並自動按 Enter，開出入庫單、盤點、搜尋都能用；沒有選中輸入框時直接查這個商品的庫存
- 匯出的 CSV / 備份 / 匯入範本會讓你選擇儲存位置；匯入時可從手機選檔案；單據、標籤可走手機的系統列印（印表機或另存 PDF）
- 返回鍵先關彈窗，再後退；設定頁和登入頁可以切換伺服器

頁面本身來自伺服器端，伺服器端升級後手機端介面自動更新，一般不用重灌 App。

建置（不需要 Gradle / Android Studio）：`powershell -ExecutionPolicy Bypass -File android\build-android.ps1`，需要 JDK 17+ 和 Android SDK（`platforms;android-36`、`build-tools;36.1.0`）。簽名金鑰首次建置時生成在 `%USERPROFILE%\.xerp-android\`，請備份——換了金鑰就不能覆蓋安裝升級。

## 離線使用

完全離線可用：伺服器端只用 Node.js 內建模組和內建 SQLite，前端用到的圖表（Chart.js）和 Excel 匯入（SheetJS）元件放在 `src/vendor/` 隨程式發布。

## 飛牛 fnOS 應用

建置（Windows，需 Node.js；首次執行會自動下載官方 [fnpack](https://developer.fnnas.com/docs/cli/fnpack/)）：

```powershell
powershell -ExecutionPolicy Bypass -File fnos\build-fnos.ps1
```

產物為 `dist\xerp-<版本>.fpk`，在飛牛 Web 介面 → 應用中心 → 手動安裝。

- 依賴飛牛官方執行環境 `nodejs_v22`（安裝時自動安裝），包本身為純 JS，x86 / ARM 通用
- 安裝嚮導中設定管理員密碼
- 資料目錄為應用資料目錄（`/vol*/@appdata/xerp`），升級不丟失
- `fnos/fix-fpk.js` 用於修正 Windows 上 fnpack 打包後的檔案權限與換行

發布新版本時修改 `fnos/pkg/manifest` 中的 `version` 與 `changelog`。

### 本 fork 的飛牛發布方式（獨立發布，不上架官方應用中心）

- **手動安裝**：到本儲存庫 [Releases](https://github.com/wartw/x.erp/releases) 下載 `xerp-<版本>.fpk`，在飛牛 Web 介面 → 應用中心 → 手動安裝。
- **FnDepot 應用源（可選，自動提示更新）**：裝好 [FnDepot](https://github.com/EWEDLCM/FnDepot) 後新增應用源 `https://github.com/wartw/x.erp`，它讀取本儲存庫根目錄的 `fnpack.json`，安裝包同樣來自本儲存庫 Release。
- 應用 ID 與原版相同（`xerp`）。只用一個來源：如果同時開著原作者的應用源或官方應用中心的 x.erp，它們的更新會把本 fork 覆蓋回原版（含付費功能與遙測）。
- 發版流程：修改 `fnos/pkg/manifest` 的版本 → 打包 → 上傳 fpk 到 GitHub Release（標籤 `v<版本>`）→ 執行 `node tools/fnpack.mjs` 和 `node tools/updates.mjs` → 提交 `fnpack.json`、`updates.json` 到 main。


## 許可證

Copyright (C) 2026 Zyc009234

x.erp 以 [GNU Affero General Public License v3.0](LICENSE)（AGPL-3.0）發布：

- 個人、企業都可以免費使用，包括商用，可以自由修改
- 如果分發修改後的版本，或者把修改後的版本做成線上服務給別人用，必須以同樣的 AGPL-3.0 協議公開修改後的完整原始碼，並保留原作者的版權宣告
- 軟體按「現狀」提供，不附帶任何擔保

本儲存庫是 [Zyc009234/x.erp](https://github.com/Zyc009234/x.erp) 的 fork，同樣以 AGPL-3.0 發布。原作者另提供不受 AGPL 約束的商業授權，請到上游項目聯絡原作者；本 fork 不提供商業授權。
