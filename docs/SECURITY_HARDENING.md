# 安全設定與公開部署建議

獨立服務（`src/server.js`）與多公司入口（`src/portal.js`）共用 `src/security-config.js` 的設定。不設定時維持原本的行為；要放到外網時，請依下面收緊。

## 環境變數

| 變數 | 預設 | 範圍 | 說明 |
| --- | --- | --- | --- |
| `XERP_CORS_ORIGINS` | `*` | `*`，或用逗號分隔的來源，例如 `https://erp.example.com,https://app.example.com` | 設了清單後，只有清單內的網站能跨來源呼叫 |
| `XERP_MIN_PWD_LEN` | `6` | 6 到 64 | 建立帳號、改密碼、公司帳號與首次安裝的管理員密碼都套用。初始密碼太短時會停止初始化並保留密碼檔 |
| `XERP_SESSION_DAYS` | `7` | 1 到 30 | 登入有效天數。優先順序：環境變數、`config.json` 的 `sessionDays`、預設 7 |

## 已內建

- 回應標頭 `X-Content-Type-Options: nosniff` 與 `Referrer-Policy: same-origin`。
- 停用帳號、改角色或重設密碼時，該帳號的登入狀態會失效。
- 不能把最後一位管理員停用或降權。

## 放到外網時

1. 前面放 HTTPS 反向代理（Caddy、Nginx 或 Cloudflare Tunnel），不要直接開放 8686 連接埠。
2. 把 `XERP_CORS_ORIGINS` 設成實際使用的網域。
3. 把 `XERP_MIN_PWD_LEN` 設成 10 以上，並改掉預設密碼。
4. 對安全要求高時，把 `XERP_SESSION_DAYS` 設成 1 到 3。
5. App 簽章金鑰（`.jks`、`keystore.properties`）不要放進儲存庫，也不要明文傳送。
