# 訊息通知：Telegram 與 LINE

系統設定 → 消息通知，每天定時把庫存預警、應收逾期、待審批、經營日報等推送出去。除了原有的群機器人（企業微信、釘釘、飛書、任意 Webhook）與郵件，本 fork 新增 Telegram 與 LINE。伺服器需要能連外網。

## Telegram（可自動設定）

1. 在 Telegram 搜尋 **@BotFather**，傳送 `/newbot`，照指示取名，取得機器人 Token（像 `123456789:AA...`）。
2. 要收到通知的人在 Telegram 打開這個機器人，按「開始」或隨便傳一則訊息。要發到群組的話，把機器人加進群組並在群裡發言。
3. 回到 x.erp，貼上 Token，按 **自動設定**：系統會找到最近傳訊息給機器人的聊天，填好聊天 ID；如果有好幾個聊天，可以點選其他的。
4. 勾選啟用，按「發送測試」確認，再按「保存設置」。

若機器人另外設定了 Webhook，自動設定讀不到訊息，請直接填聊天 ID 或換一個機器人。

## LINE（Messaging API）

LINE Notify 已於 2025 年 3 月 31 日停止服務，所以改用 LINE 官方帳號的 Messaging API：

1. 到 [LINE Developers](https://developers.line.biz/) 建立 Provider 與 **Messaging API** 頻道（會同時建立一個 LINE 官方帳號）。
2. 在頻道的 Messaging API 頁籤發行 **Channel access token（長期）**。
3. 要收通知的人用 LINE 加這個官方帳號為好友。
4. 回到 x.erp，貼上 token，按 **檢查** 會顯示官方帳號名稱與本月已用的訊息數。
5. **接收對象 ID** 留空：發給官方帳號的所有好友（broadcast）。填 `U`／`C`／`R` 開頭的 ID：只發給那個使用者或群組（push）。

注意：Messaging API 每月有免費訊息數上限，超過依 LINE 官方帳號方案收費；每天一則提醒通常在免費額度內。每則訊息依好友人數計算。

## 安全

- Token 只存在伺服器，網頁上只顯示「已保存」，不會回傳給瀏覽器。
- 只有管理員能設定、測試、自動設定。
- 線上示範模式不能修改通知設定。
