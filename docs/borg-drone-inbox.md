# drone 取得主人訊息的介面（CAFECA ↔ Borg）

狀態：CAFECA 端已實作（功能開關 `BORG_ENABLED` 預設關閉）｜決策：`docs/architecture.md` 6.1、ADR-15

主人在 CAFECA 傳給 drone 的訊息存在 CAFECA。**CAFECA 不連到 drone**：drone 定期以自己的 `drone.key` 簽章，到 CAFECA 取訊息、回覆或送出警戒，所以 drone 不需要對外開放網址。

## 端點

`POST https://cafeca.io/api/borg/drone`，本文為 JSON-RPC 2.0 加上 `auth`：

```json
{"jsonrpc":"2.0","id":1,"method":"cafeca_inbox","params":{"since":12,"wait":25},
 "auth":{"addr":"0x7e5f…","ts":1796900000,"nonce":"<24 hex>","sig":"<130 hex>"}}
```

## 簽章

與 Borg `borg-rpc` 的請求簽章相同（`borg_rpc::auth::message`），只把網域字串換成 `cafeca-drone-v1`：

```text
message = H("cafeca-drone-v1", method, H(params_json), ts（u64 LE）, nonce)
```

- `H` 為 `borg_types::sha256_parts`（每段前置 u64 LE 長度的 SHA-256）；`params_json` 為 `serde_json::to_vec(params)`（鍵排序、無空白）。
- `sig`：`drone.key` 對 `message` 的 secp256k1 可回復簽章（r ‖ s ‖ v，65 位元組，hex）；`addr` 為 drone 地址。
- `ts` 與伺服器相差不超過 300 秒；同一個 drone 的 `nonce` 在時間窗內只能用一次。
- Borg 端可直接用 `Key::sign` 的作法，換掉網域字串即可。

## 方法

| 方法 | 參數 | 回傳 | 說明 |
|---|---|---|---|
| `cafeca_inbox` | `since?`（上次的 `next`）、`wait?`（≤25 秒長輪詢）、`limit?`（≤200） | `{messages: [{id, seq, text, at}], next}` | 主人送給 drone、`seq > since` 的訊息；取走後主人會看到「drone 已收到」 |
| `cafeca_reply` | `text`（≤4,000 字）、`kind?`（`reply` 或 `alert`）、`reply_to?`（訊息 id） | `{id, seq}` | `alert` 為需要主人處理的事（例如生存紅色警戒），同時列入主人的「通知」，每小時最多 2 則 |

## 誰可以呼叫

- CAFECA 簽發過主人身分憑證的 drone，而且它在 BorgChain 上的主人（`accountOf(drone).owner`）仍是該會員的主人合約。
- 第一次成功呼叫時，主人在 CAFECA 看到「drone 已上線」。
- CAFECA 每 24 小時比對鏈上主人；主人被改派、撤銷或封禁時停止對話，drone 之後的呼叫回 -32002。

## 錯誤碼

| code | 意義 |
|---|---|
| -32001 | 簽章無效、過期或重放 |
| -32002 | 不是 CAFECA 會員的 drone，或已停止對話 |
| -32602 | 參數錯誤 |
| -32005 | 超過配額 |
| -32000 | 暫時無法讀取 BorgChain 等內部錯誤 |

## 建議的 drone 行為

- 平常以 `wait: 25` 長輪詢；沒有任務時可放慢到每分鐘一次。
- 主人的訊息是主人交辦的內容（`owner_private`），依主人指令處理；回覆以 `cafeca_reply`。
- 進入紅色生存警戒、或有需要主人確認的動作時，以 `kind: "alert"` 通知主人。

## 配對（Borg 配對規格第 2 版，2026-12-11 定案）

同一個端點另有三個配對方法，**不要求 drone 已是會員**（簽章只證明持有 drone 金鑰）：

| 方法 | 參數 | 回傳 |
|---|---|---|
| `cafeca_pair_open` | `owner`（主人合約地址，方式 A）或 `code_hash`（`keccak256(code)`，方式 B）擇一；`label`；`chain_id` | `pair`、`expires_at`（Unix 秒；A 7 天、B 10 分鐘）、方式 B 的 `url`（`https://cafeca.io/borg/pair`） |
| `cafeca_pair_wait` | `pair`、`wait`（0–25 秒） | `status`：`pending`／`approved`（`owner`、`nullifier`、`credential`、`chain_id`，第 2 版另有 `expires_block`）／`declined`／`expired` |
| `cafeca_pair_cancel` | `pair` | `{ ok: true }` |

- 錯誤碼：-32005 配額、-32010 不是 CAFECA 會員的主人合約、-32011 配對不存在／過期／取消／不是這隻 drone 開的、-32012 `chain_id` 不符、-32602 參數錯誤。
- 限速：每隻 drone 每小時 5 次、每個 IP 每小時 20 次且同時 20 個、每位主人同時 10 個、全站 5,000 個；方式 A 冪等。
- 主人以 Passkey 簽 `keccak256("cafeca-borg-pair-approve" ‖ uint256(chainId) ‖ keccak256(utf8(pair)) ‖ drone ‖ owner)` 同意；
  CAFECA 依協定的 `credentialVersion()` 簽第 1 版或第 2 版憑證（第 2 版 `expiresBlock = 目前高度 + 14400`）。
- 實作：`app/src/server/borg/pairing.ts`；會員端 API `app/src/app/api/borg/pair/route.ts`；配對頁 `/borg/pair`。
