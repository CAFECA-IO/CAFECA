# 管理後台 API

給 `/admin` 的營運人員使用。

- 驗證：人員以 Passkey 登入後的 session cookie。
- 權限：每個端點另外檢查角色（見各節標題）。沒有登入回 401，角色不符回 403。
- 稽核紀錄保存在 `data/audit/audit.jsonl`。開站核准會記錄操作和人員識別，查詢進度不會新增決議。

共通規則見 [overview.md](overview.md)。

## 開站與合約部署

一位已列入個人名冊的管理員可在 [開站檢查](../caloud-web-deployment.md) 以兩把不同的 Passkey 核准。以下端點均需在職 `admin` 權限。前端一次只顯示一項可執行的任務。

- `GET /api/admin/activation` 回傳名冊資格、待確認提案、交付參照和 `web` 進度。前端依設定讀回結果和進度決定當前任務。進度包含批次、狀態、原因、已確認及總筆數、時間和內容摘要。心跳只用來判斷服務狀態。
- `POST /api/admin/activation/check` 只供已領獎且尚未委派交易的專用試辦站驗證憑證。讀取 `GET /api/admin/activation` 的 `rehearsal`，以 `scope=activation`、`payload={ action: "check-keys", release, id }` 逐步取得新挑戰。第一步的 `id` 為 null，第二步用網站重新讀回的本輪識別，限同一管理員另一把已驗證憑證。成功回傳 `verified` 筆數與 `transactions=0`。不接受工單或匯入參數，不會將驗證結果寫成決議。
- `POST /api/admin/activation/preview` 在網站端依用途與內容摘要查核交付檔案。部署和匯入不得由瀏覽器提供原始工單、RPC、簽署交易、私鑰或任意地址。
- `POST /api/admin/activation` 以各自的新挑戰核准同一內容、基準版本、理由和提案。兩次須用同一帳號的不同已驗證憑證。異動、過期、重播或站台不符時拒絕。啟用時另以一次新挑戰讀回。
- 兩批的部署與匯入各有獨立決議。背景服務只處理已核准的計畫，瀏覽器無權直接呼叫簽署或派送程序。授權過期後不能靠重新整理延長期限。

---

## `/api/admin/contracts` 合約地址 — `admin`

下方手動匯入與設定 API 僅供非託管環境。Caloud 的合約預覽及寫入統一經由開站檢查，直接呼叫舊版合約設定或工廠匯入會遭拒。所有操作都需要管理者工作階段。POST 使用 `application/json`。設定與復原步驟見[管理後台設定合約地址](../caloud.md#管理後台設定合約地址)。

| 方法 | 主體 | 結果 |
|---|---|---|
| GET | 無 | `active` 及 `revision` 是目前程序使用的設定與版本（0 表示尚無後台版本）。`current` 是磁碟最新版本，另有 `previous` 及是否自動重啟的 `automatic` |
| POST | `{ action: "preview", revision, deployment }` | 回傳正規化的 `deployment`、查核區塊 `block`、程式碼數量 `count`、關聯數 `links`、`token` 及毫秒時間戳 `expires`。無儲存或交易 |
| POST | `{ action: "apply", revision, deployment, token, expires, reason }` | 使用預覽回傳的完整部署內容，附 1 至 200 字原因。回傳已儲存的 `revision` 與 `automatic`。等待 GET 的使用中版本追上已儲存版本後才算生效 |

欄位錯誤回 400，版本衝突或驗證失效回 409，鏈或合約不符回 422，無法取得鏈資料可回 502。歷史版本沿用同一組預覽與套用操作。

智能代理另用 `POST /api/admin/borg`。送出 `{ action: "check-factory", factory, previous }` 驗證已有的主人合約工廠，確認後以 `import-factory` 重驗並儲存。`previous` 為現有工廠地址，首次設定填 `null`。回傳 `factory`、`protocol`、`chainId`，不發送交易。

## 人員登入與管理

### `/api/admin/session`

不需登入即可呼叫。

| 方法 | 主體 | 說明 |
|---|---|---|
| `GET` | — | `{ staff, bootstrap, setup, expiresAt? }`。只有 `setup: "ready"` 允許首位註冊，`expiresAt` 為限時碼的截止時間（Unix 毫秒） |
| `POST` | `{ action: "challenge" }` | 取得 WebAuthn 登入挑戰 |
| `POST` | `{ action: "login", credentialId, authenticatorData, clientDataJSON, signature }` | 驗證並登入（見下） |
| `POST` | `{ action: "check-bootstrap", token }` | 在請求裝置建立 Passkey 前驗證註冊碼。成功回傳 `{ ok: true }`，不建立人員或登入工作階段 |
| `POST` | `{ action: "bootstrap", token, name, passkey }` | 寫入時再次檢查註冊碼、效期及人員狀態，建立唯一的首位管理員並登入 |
| `POST` | `{ action: "logout" }` | 登出 |

請使用同源的 `application/json` 請求。首次設定狀態包括 `missing`（未設定）、`invalid`（格式或網站不符）、`expired`（已過期）、`ready`（可註冊）及 `complete`（已有人員）。註冊碼錯誤回 401、已建立人員回 409、過期回 410、未設定或設定無效回 503。詳見[註冊首位管理員](../caloud.md#註冊首位管理員)。

`login` 的欄位都是 base64url。伺服器檢查以下各項：

- challenge 是否一次性、是否逾時
- origin、rpId hash
- UP／UV 旗標
- P-256 簽章

重送、竄改或沒有使用者驗證時一律拒絕。`passkey` 的格式是 `{ credentialId, qx, qy }`。

### `/api/admin/staff/join`

不需登入。

| 方法 | 說明 |
|---|---|
| `GET ?code=` | 查看邀請內容（姓名、角色，或「為既有帳號新增 Passkey」） |
| `POST { code, passkey }` | 登記 Passkey 並登入。邀請碼只能用一次，72 小時有效 |

### `/api/admin/staff` — `admin`

| 方法 | 主體 | 說明 |
|---|---|---|
| `GET` | — | `{ me, roles[], staff[] }` |
| `POST` | `{ action: "invite", name, roles[] }` | 邀請新人員，回邀請碼（只顯示一次） |
| `POST` | `{ action: "invite", staffId }` | 為既有人員新增 Passkey 的邀請碼 |
| `POST` | `{ action: "roles", staffId, roles[] }` | 變更角色 |
| `POST` | `{ action: "active", staffId, active }` | 停用或恢復，立即生效 |
| `POST` | `{ action: "removeKey", staffId, credentialId }` | 移除一把 Passkey |

不能停用或降級最後一位管理者，會回 409。

---

## `/api/admin/overview` 總覽 — 任何角色

`GET` → 依角色回傳：`accounts`（帳號總數、30 天內使用、7 天內新增、久未使用、預定刪除、已到期、已刪除；admin）、`kyc`（待人工複核、自動驗證中、法人待複核；kyc）、`disclosures`（等待當事人同意、待覆核、待放行；disclosure）、`staff`（admin）、`audit`（最近 8 筆；admin 或 audit）。沒有權限的區塊為 `null`。

## `/api/admin/accounts` 帳號管理 — `admin`

久未使用的帳號依服務條款第八條刪除：管理者預定刪除 → 寬限期（`ACCOUNT_DELETION_GRACE_DAYS`，預設 30 天）內使用者登入或使用 App 即自動取消 → 期滿後管理者逐一確認刪除。不會自動刪除。

| 請求 | 說明 |
| --- | --- |
| `GET ?status=all\|active\|inactive\|scheduled\|deleted&q=&limit=` | `{ total, rows[], policy }`；`rows[]`：`id`、`handle`、`createdAt`、`lastActiveAt`、`lastActiveSource`（activity／created／device／terms／kyc）、`kyc`、`devices`、`chat`、`status`、`deletion` |
| `GET ?id=<地址>` | 帳號詳情：裝置金鑰、實名案件、條款同意、聊天室、票券、刪除前需處理的事項（`blockers`）、刪除流程紀錄 |
| `POST { action: "schedule", ids[], reason? }` | 預定刪除；只接受超過 `ACCOUNT_INACTIVE_DAYS`（預設 365 天）未使用的帳號，其餘列在 `skipped` |
| `POST { action: "cancel", id, note? }` | 取消預定刪除 |
| `POST { action: "delete", id, confirm }` | 寬限期滿、期間沒有使用紀錄時刪除；`confirm` 為地址最後 6 碼。法人帳戶的建立者或申請人須先人工處理 |
| `POST { action: "terminate", id, basis, reason, confirm }` | 服務條款第九條：`basis` 為 `request`（本人申請）或 `violation`（違反條款或法令），不經寬限期，須填寫原因 |

預定刪除時寄 Email 通知給已登記並驗證聯絡 Email 的使用者（`notified` 為寄出數）；沒有登記的使用者無法事先通知（條款第八條第 3 項）。刪除帳號時先以使用者的金鑰呼叫 DropHere `DELETE /api/v1/me`（沒有金鑰時以 `DROPHERE_WEBHOOK_SECRET` 簽章送出 account-deleted 通知），DropHere 失敗時中止並保留金鑰以便重試；最後一封通知寄出後刪除聯絡 Email。帳號終止 `RETENTION_CLOSED_ACCOUNT_YEARS`（預設 5）年後，每日保存期限作業清除實名影像與人臉特徵。

## `/api/admin/handles` 代稱管理 — `admin`

服務條款第三條第 3 項：變更或移除違反規範的代稱、平台保留與釋出。每一步都需要原因（`reason`），寫入稽核紀錄（`handle.admin.*`），並以聯絡 Email 通知當事人。

| 請求 | 說明 |
| --- | --- |
| `GET ?q=<@代稱或地址>` | `{ result: { handle, account, info, current }, reserved[] }`；`info.state`：`active`、`retired`（使用者舊代稱或已刪除帳號）、`reserved`（平台保留）、`word`（系統保留字）、`free` |
| `POST { action: "set", account, handle, reason }` | 變更使用者的代稱；舊代稱改由平台保留；不能直接拿走其他使用者的代稱；不計入使用者的 30 天限制 |
| `POST { action: "remove", account, reason }` | 移除使用者的代稱，舊代稱改由平台保留 |
| `POST { action: "reserve", handle, reason }` | 平台保留未被使用的代稱 |
| `POST { action: "release", handle, reason }` | 釋出平台保留或使用者舊代稱的保留；使用中的代稱與系統保留字不能釋出 |

刪除的效果：所有裝置金鑰失效（不能再登入，鏈上同步也不會恢復）；移除代稱對應（代稱保留不開放註冊）、個人檔案、票券、裝置配對、DropHere 金鑰；刪除自己建立的聊天室（含訊息與檔案），對方建立的聊天室以對方金鑰取消授權。保留：實名驗證、條款同意、資料調閱、稽核紀錄與身分紀錄（標記 `closedAt`）。每一步都寫入稽核紀錄（`account.deletion.schedule`、`account.deletion.cancel`、`account.delete`）。

最後使用時間：登入時記錄，已登入時使用 App 每 6 小時最多記錄一次；沒有紀錄時以建立身分、新增裝置、同意條款、實名送件中最晚的時間推估。

## KYC 複核 — `kyc`

| 端點 | 說明 |
|---|---|
| `GET /api/admin/kyc?status=review` | 案件列表，最多 100 筆。`status`：`review`（預設）、`pending`、`processing`、`approved`、`rejected`、`all` |
| `POST /api/admin/kyc` | 核准或退件（見下） |
| `POST /api/admin/kyc` `{ action: "correct", … }` | 更正已核准開戶案件的欄位（見下） |
| `GET /api/admin/kyc/file?account=&case=&kind=front\|back\|face` | 檢視浮水印版證件或臉部影片 |
| `GET /api/admin/kyc/file?account=&case=&kind=ocr` | OCR 原始文字：`{ ocr: { front, back, zoom? } \| null }`。統一編號與長數字已遮罩；`zoom` 是讀不到統一編號時右下角放大重讀的結果 |

每次檢視檔案或 OCR 文字都寫入稽核紀錄。

### 核准或退件

```json
{
  "account": "0x…", "caseId": "…", "decision": "approved | rejected", "note": "…",
  "fields": { "name": "陳大文", "birthday": "1990-01-01", "issueDate": "2019-05-01", "idNumber": "A123456789" }
}
```

- 只能處理 `review` 狀態的案件，否則回 409。核准後立即簽發鏈上證明。
- **核准開戶案件時必須確認欄位**：`fields` 沒填的項目沿用 OCR 擷取值。
  - 姓名與出生日期最後必須有值。
  - OCR 沒擷取到統一編號時，`idNumber` 必填，否則回 400。
  - `idNumber` 要通過檢查碼。伺服器只保存 HMAC，原文不保存、不寫入稽核紀錄。
  - 性別、證件類型、國籍由統一編號推得。
  - 統一編號已綁定其他有效身分時回 409。
- 恢復案件不需要 `fields`。
- 稽核紀錄的 `fieldsConfirmed` 只列出與 OCR 不同的欄位名稱，不記內容。

### 更正已核准的欄位

```json
{ "action": "correct", "account": "0x…", "caseId": "…", "fields": { "name": "陳大雯" }, "note": "OCR 誤讀，依證件更正" }
```

- 只限已核准的開戶案件；`note` 必填；欄位沒有變更回 400。
- 驗證規則同上；更正統一編號時同步更新身分的 HMAC。
- 更正紀錄存在案件的 `corrections`，稽核紀錄為 `kyc.fields.correct`（只記欄位名稱）。
- 之後簽發的 KYC Credential 使用更正後的資料；鏈上證明不需重簽（`claimsRoot` 來自證據雜湊，不含欄位）。

## 法人複核 — `kyc`

| 端點 | 說明 |
|---|---|
| `GET /api/admin/entity?status=review` | 代理人申請的法人驗證列表 |
| `POST /api/admin/entity` | `{ entity, id, decision: "approved" \| "rejected", note }`：退件必須填原因 |
| `GET /api/admin/entity/file?entity=` | 檢視授權書；每次檢視都寫入稽核紀錄 |

`POST /api/admin/entity` 核准前會重新查一次商工登記；狀況不是「核准設立」時回 409。

`POST /api/entity/sync?force=1` 可立即重新監控全部法人，需要 `kyc` 角色，見 [ops.md](ops.md)。

---

## `/api/admin/limits` 交易額度 — `limits`

| 方法 | 參數 | 說明 |
|---|---|---|
| `GET` | （無） | `{ limitAdmin, supported, reasons }`：`supported` 為 `false` 代表部署的是 KeyringValidator v1，不能由管理者調整 |
| `GET` | `?q=@代稱或地址` | `{ account, handle, level, limits, history }`；不是已開戶的身分回 404 |
| `POST` | `{ account, perTx, daily, reason, note }` | 以 `setLimitsFor` 調整 TWDC 額度 → `{ tx, limits }`；v1 回 409 |

POST 參數規則：

- 金額是 TWDC 小數字串，最多 6 位小數。
- `perTx` 不能大於 `daily`。
- `note` 必填（例如申請單號）。

`reason` 原因碼：

| 碼 | 意義 |
|---|---|
| 1 | 使用者申請 |
| 2 | 風控調降 |
| 3 | 實名等級變更 |
| 4 | 法遵要求 |
| 5 | 啟用 BOLT 預設額度 |
| 255 | 其他 |

---

## 依賴方登記 — `admin`

### 機構登入

在 `/admin/rp` 以 `admin` 操作。`GET /api/admin/federation` 回傳模式與登記清單。`POST` 需同源 JSON 與管理員登入，操作記入稽核。

| `action` | 其他欄位 | 結果 |
| --- | --- | --- |
| `challenge` | `name`、`redirect`、`login: "A"`、`evidence`、選填 `disclosureRp` | 取得 `host`、`value`、`proof`。請在指定網域加入 TXT |
| `confirm` | `proof` | 同一管理員在 30 分鐘內查驗。成功後只顯示一次機構登入密鑰 |
| `renew` | `id` | 以原登記資料產生新挑戰。確認後更換密鑰 |
| `disable` | `id` | 停用機構並使相關請求失效 |

每一來源只登記一個精確回呼網址。資料調閱須另簽 DPA、登記依賴方及綁定同一來源。機構登入與調閱使用不同密鑰。見[私密登入整合](../integration.md)。

### `GET /api/admin/rp`

依賴方列表。

### `POST /api/admin/rp`

| 主體 | 說明 |
|---|---|
| `{ name, ubn?, domains[], contact, encJwk, dpaVersion, dpaSignedAt }` | 建立依賴方，回傳 API 金鑰（只顯示一次） |
| `{ id, active }` | 停用或恢復 |
| `{ id, dpaVersion, dpaSignedAt }` | 登記或更新資料處理約定 |

建立時的欄位規則：

- `encJwk` 是依賴方的 P-256 加密公鑰，可以是 JWK 物件或 JSON 字串。
- `dpaSignedAt` 不能是未來日期。

沒有 DPA 的依賴方不能使用 `/api/rp/disclosures`。

---

## `/api/admin/disclosures` 資料調閱覆核 — `disclosure`

雙人覆核：第一位核准（可刪減欄位），第二位**不同的人**放行。

| 方法 | 參數 | 說明 |
|---|---|---|
| `GET` | `?status=open` | 列表。`status`：`open`（預設）、`consent`、`review`、`approved1`、`released`、`rejected`、`all` |
| `GET` | `?id=` | 申請內容與將提供的資料預覽；檢視會寫入稽核紀錄 |
| `POST` | `{ id, action: "approve", fields[], note? }` | 第一位核准並決定欄位；第二位再按一次即放行 |
| `POST` | `{ id, action: "reject", reason }` | 退件 |

逾期的申請在列表中以 `dueAt` 標示。

---

## `/api/admin/audit` 稽核紀錄 — `audit` 或 `admin`

| 方法 | 參數 | 說明 |
|---|---|---|
| `GET` | `?action=&subject=&before=&limit=` | `{ chain, anchors, entries[] }`（見下） |
| `POST` | — | 只限 `admin`：立即把（筆數, 最新 hash）寫入 `AuditAnchor` 合約。hash 鏈斷裂時拒絕 |

GET 回應的欄位：

- `chain`：每次查詢都重新驗證整條 hash 鏈的結果。
- `anchors`：用鏈上 `Anchored` 事件核對的結果。
- `limit` 最多 500。

---

## 政策與保存期限 — `admin` 或 `audit`

| 方法 | 說明 |
|---|---|
| `GET /api/admin/maintenance` | `{ policy, terms, pending[] }`：目前的政策數值、條款同意統計、即將被清除的案件（預覽） |
| `POST /api/admin/maintenance` | 只限 `admin`：立即執行每日排程（同意逾期、保存期限清除、稽核上鏈） |
