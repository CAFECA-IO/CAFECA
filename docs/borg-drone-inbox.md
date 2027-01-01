# drone 取得主人訊息的介面（CAFECA ↔ Borg）

本文件描述主人訊息、警戒與配對介面。一般站台的 `BORG_ENABLED` 預設關閉。Caloud 專用試辦鏈由[獨立的營運授權與代理設定](borg-operations.md)控制，請勿以環境變數強制啟用。

主人在 CAFECA 傳給代理的訊息保存在本站。代理用自己的金鑰簽署請求，主動到 CAFECA 取信、回覆或送出警戒，不需要對外開放網址。Borg 的既有工具使用 `drone.key`，專用試辦鏈的 `borg:agent` 則使用代理裝置上的加密檔案。

## 端點

使用本站 HTTPS 來源下的 `POST /api/borg/drone`，以 JSON-RPC 2.0 加上 `auth`。專用鏈代理另用同一個來源下的 `POST /api/borg/registration` 讀取鏈資料和送出自己簽署的登記。原 `/api/rpc` 保持唯讀。

以下為訊息請求範例。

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
- `ts` 與伺服器相差不超過 300 秒。同一個代理的 `nonce` 在時間窗內只能用一次。受管網站會在資料卷記錄代理地址及 nonce 的組合摘要，保留 600 秒以涵蓋快慢兩種時鐘偏差，換版後仍會檢查。
- Borg 端可直接用 `Key::sign` 的作法，換掉網域字串即可。

## 方法

| 方法 | 參數 | 回傳 | 說明 |
|---|---|---|---|
| `cafeca_inbox` | `since?`（上次的 `next`）、`wait?`（≤25 秒長輪詢）、`limit?`（≤200） | `{messages: [{id, seq, text, at}], next}` | 主人送給 drone、`seq > since` 的訊息；取走後主人會看到「drone 已收到」 |
| `cafeca_reply` | `text`（≤4,000 字）、`kind?`（`reply` 或 `alert`）、`reply_to?`（訊息 id） | `{id, seq}` | `alert` 為需要主人處理的事（例如生存紅色警戒），同時列入主人的「通知」，每小時最多 2 則 |

## 誰可以呼叫

- CAFECA 簽發過主人身分憑證的 drone，而且它在 BorgChain 上的主人（`accountOf(drone).owner`）仍是該會員的主人合約。
- 專用鏈要求主人有仍然有效的鏈上 L2、與核准案一致的證據且帳戶未在復原中。取信與回覆會重新核對。長輪詢在交付訊息前也會查核。
- 第一次成功取信或回覆後，網站標示代理已連結。登記交易雜湊本身不能證明主人或通訊已核實。
- 專用鏈會依 `accountOf` 與 `ownerStatus` 檢查代理及主人，交付非空收件匣前再次確認。主人可在 `/settings/borg` 用 Passkey 暫停或恢復個別代理的通訊。暫停會阻止新訊息、收件及回覆，保留原有訊息、鏈上主人與餘額。
- `reply_to` 限定同一段對話中主人發出的訊息。處理成功後請保存 `next`，下次用於 `since`。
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
| `cafeca_pair_open` | `owner`（主人合約地址，方式 A）或 `code_hash`（`keccak256(code)`，方式 B）擇一；`label`；`chain_id` | `pair`、`expires_at`（Unix 秒；A 7 天、B 10 分鐘）、方式 B 的 `url`（本站 HTTPS 來源下的 `/borg/pair`） |
| `cafeca_pair_wait` | `pair`、`wait`（0–25 秒） | `status`：`pending`／`approved`（`owner`、`nullifier`、`credential`、`chain_id`，第 2 版另有 `expires_block`）／`declined`／`expired` |
| `cafeca_pair_cancel` | `pair` | `{ ok: true }` |

- 錯誤碼：-32005 配額、-32010 不是 CAFECA 會員的主人合約、-32011 配對不存在／過期／取消／不是這隻 drone 開的、-32012 `chain_id` 不符、-32602 參數錯誤。
- 限速：每隻 drone 每小時 5 次、每個 IP 每小時 20 次且同時 20 個、每位主人同時 10 個、全站 5,000 個；方式 A 冪等。
- 主人以 Passkey 簽 `keccak256("cafeca-borg-pair-approve" ‖ uint256(chainId) ‖ keccak256(utf8(pair)) ‖ drone ‖ owner)` 同意。
- 本版只簽第 2 版憑證，有效至簽發時查到的高度加 14,400 塊。核對憑證及有效期後，專用鏈代理依目前狀態選擇以下一種操作。

| 鏈上的代理狀態 | 可交付的交易 |
|---|---|
| 尚未登記 | `register(address,bytes32,bytes,bytes)`。第三個參數為 65 位元組簽章接上 8 位元組到期高度，以大端序編碼 |
| 已登記且沒有主人 | `claimOwner(address,bytes32,uint64,bytes)`。第三個參數是到期高度，最後一個參數只含 65 位元組簽章。受雇時須先結束雇用 |
| 已有主人 | 不再送交易。查核原收據及鏈上主人 |

兩種交易都須比對原代理、主人合約、本站簽發的 `nullifier` 與憑證摘要。專用端點拒絕未經配對或手動核准的登記，即使代理持有本鏈有效的其他憑證。若派送結果未明，請用原交易雜湊查詢。詳見[專用鏈代理操作](borg-operations.md#會員核准代理)。

配對實作在 `app/src/server/borg/pairing.ts`，會員使用 `/api/borg/pair` 及 `/borg/pair`。
