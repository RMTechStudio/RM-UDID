# RM UDID

RM STUDIO 的 iPhone / iPad UDID 取得網站，單一 Cloudflare Worker、無資料庫。

## 使用流程

1. 客人在 iPhone / iPad 用 Safari 開啟網站。
2. 下載 `RM-UDID.mobileconfig` 描述檔。
3. 到「設定 → 已下載描述檔」或「設定 → 一般 → VPN 與裝置管理」安裝。
4. iOS 將 UDID、機型代碼與系統建置版本 POST 回 Worker。
5. Worker 導回結果頁，客人複製 UDID 後傳給客服。

## 隱私設計

- 描述檔只要求 `UDID`、`PRODUCT`、`VERSION`。
- 不要求 IMEI、ICCID、序號、裝置名稱、位置、照片或訊息。
- Worker 不寫入資料庫、KV 或 D1。
- 結果透過 URL fragment 顯示，結果頁讀取後會立即從網址列移除。
- 所有主要回應使用 `Cache-Control: no-store` 與 `Referrer-Policy: no-referrer`。

## 路由

- `GET /`：首頁與操作步驟
- `GET /profile.mobileconfig`：Apple Profile Service 描述檔
- `POST /callback`：接收 iOS 簽署 plist 並導回結果頁
- `GET /result`：結果頁（與首頁共用介面）
- `GET /health`：健康檢查
- `GET /logo.png`：RM STUDIO logo

## 本機測試

```bash
npm test
```

## 部署

```bash
npx wrangler deploy
```

若部署在目前的 Cloudflare 帳號，預期網址為：

```text
https://rm-udid.rmcpmstore.workers.dev/
```

描述檔目前未使用憑證簽署，iOS 安裝時可能顯示「未驗證」。網站已在下載按鈕下方說明，並告知客人安裝前可檢查描述檔內容。

版本：`v2026.12.14-2`
