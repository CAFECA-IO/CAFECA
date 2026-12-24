# 對外公開 API

機構串接請先讀[授權與驗章指南](../integration.md)。其他應用端點見[共通規則](overview.md)。

## `/.well-known/cafeca-configuration`

`GET` 回傳 `protocol: "cafeca-private"`。未啟用時為 `enabled: false` 及空的 `versions`。啟用時為 `enabled: true`、`versions: [2]`，並提供 `/.well-known/openid-configuration` 中的端點與能力。兩者都不公布錢包帳戶、RPC 或合約清單。

## 私密登入

機構的後端使用 HTTPS、Basic 客戶端驗證及表單本文。`POST /api/federation/par` 推送請求後，以瀏覽器開啟 `/authorize`。原站 Passkey 確認後導回登記網址。`POST /api/federation/token` 只可用原 PKCE 驗證值兌換一次。`GET /api/federation/jwks` 提供登入公鑰。`POST /api/federation/status` 以 `sub` 及短期權杖複查。端點、時限、範圍和錯誤處理見[機構後端](../integration.md#http-與驗證)。


## `/api/rpc`

`POST` · 不需驗證 · CORS 開放

唯讀 JSON-RPC 代理（測試網節點只在內部網路可達）。單筆或批次請求都可以。

只允許以下方法：

- `eth_chainId`、`eth_blockNumber`、`net_version`
- `eth_call`、`eth_estimateGas`、`eth_gasPrice`
- `eth_getBalance`、`eth_getCode`、`eth_getLogs`
- `eth_getTransactionReceipt`、`eth_getTransactionByHash`、`eth_getBlockByNumber`

其他方法（包括 `eth_sendRawTransaction`）回：

```json
{ "jsonrpc": "2.0", "id": 1, "error": { "code": -32601, "message": "method eth_sendRawTransaction not allowed" } }
```

此介面供錢包及公開鏈資料查詢，機構私密登入不使用這個端點查詢個人地址。

## `/api/channel`

預設與私密登入模式停止簽章中繼。`GET` 與 `POST` 回傳 410。`/dl/auth`、`/dl/sign` 及公開地址版瀏覽器 SDK 只在明確設定的本機示範站提供。


## `/api/rp/disclosures`

`GET`、`POST` · `Authorization: Bearer cafeca_rp…` · 伺服器對伺服器

依賴方在洗錢防制調查、司法機關調閱或當事人同意時，申請 CAFECA 保存的實名資料。

使用前：CAFECA 必須在 `/admin/rp` 登記你的網域、P-256 加密公鑰與雙方簽署的資料處理約定（DPA）。加密金鑰對以 `npm run rp -- keygen` 產生，私鑰自己保管。

驗證失敗：

| 狀態 | 原因 |
|---|---|
| 401 | 缺少金鑰或金鑰無效 |
| 403 | 依賴方已停用，或尚未登記 DPA |

### 建立調閱申請

機構須另行取得 `receipt` 範圍。`POST /api/rp/disclosures` 以該機構的 Bearer 密鑰和 JSON 送出，不能使用 `account`、`signIn` 或 `pairwiseId` 辨識使用者。

```json
{
  "receipt": "<當事人同意提供的本站收據>",
  "fields": ["legal_name", "doc_type"],
  "legalBasis": { "type": "consent" },
  "reason": "核對當事人指定的契約資料"
}
```

申請欄位限 `legal_name`、`birthday`、`sex`、`doc_type`、`nationality`、`issue_date`。`consent` 類先取得當事人逐案同意。其他支援的類別為 `aml`、`court`、`prosecutor`、`police`，須提供 `legalBasis.ref` 及 `legalBasis.text`。後台需兩名不同人員覆核，核准欄位只能縮小。收據與機構、網域及持有人的有效授權綁定。

### 取得資料包

`GET /api/rp/disclosures` 列出自己的案件，不含錢包地址及資料包。`GET /api/rp/disclosures?id=<案件編號>` 取得狀態。`package` 在放行前為 `null`，放行後七天內可下載。撤權或收據失效後拒絕交付。已交付的副本不會被遠端刪除。

先以登記公鑰對應的 P-256 私鑰解開 JWE，再以 `GET /api/federation/disclosure-keys` 的獨立 ES256 公鑰驗證 JWS。核對案件、機構、欄位與時效，不使用登入 JWKS。參考工具在 `app` 目錄以 `CAFECA_RP_KEY` 注入調閱密鑰，執行 `npm run rp -- fetch <站台> <案件編號> rp-key.json [新輸出目錄]`。預設只顯示驗章結果，指定新目錄才保存私有資料。


## `/api/tickets/verify`

`GET` · 不需驗證

驗票端掃描票券 QR code 後呼叫，確認發行方簽章與持有人。

| 參數 | 說明 |
|---|---|
| `t` | 票券 id（8–32 位 hex） |
| `h` | 持有人地址 |
| `s` | 發行方簽章 |

有效時回：

```json
{ "valid": true, "ticket": { "title": "…", "subtitle": "…", "venue": "…", "startsAt": 1760000000000, "seat": "…" } }
```

簽章不符或持有人不對時回 `{ "valid": false }`。

---

## `/api/merchant/{item}`

`GET` · x402 風格付費資源（示範商家）

1. 沒有付款憑證時回 **402** 與報價：

   ```json
   {
     "x402Version": 1,
     "error": "payment required",
     "accepts": [{
       "scheme": "exact",
       "network": "boltchain-testnet",
       "asset": "<TWDC 地址>",
       "payTo": "0x…",
       "maxAmountRequired": "<原始單位>",
       "resource": "/api/merchant/<item>",
       "description": "<商品名稱>"
     }]
   }
   ```

2. 付款後，把交易雜湊放在 `X-PAYMENT` header 重送。驗證通過回 `{ "item": "…", "data": … }`。

未知商品回 404。

---

## `/api/index/transfers`

`GET` · 不需驗證 · `no-store`

伺服器索引的 TWDC 轉帳紀錄，新到舊排序。

| 參數 | 說明 |
|---|---|
| `address` | 必填 |
| `limit` | 1–200，預設 50 |
| `before` | 分頁游標：區塊號，結果不含這個區塊 |

```json
{
  "transfers": [
    { "hash": "0x…", "logIndex": 0, "from": "0x…", "to": "0x…", "value": "<原始單位>", "block": 123, "ts": 1760000000 }
  ],
  "lastBlock": 456
}
```

## `/api/index/key-accounts`

`GET ?keyId=<bytes32>` · 不需驗證 · `no-store`

由 Passkey 的 `keyId`（`keccak256(abi.encode(qx, qy))`）找出曾加入這把金鑰的身分，用於登入反查：`{ "accounts": ["0x…"] }`。

結果只是候選清單，錢包仍會以 `KeyringValidator.getKey` 確認金鑰目前有效。
