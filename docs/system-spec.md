# CAFECA 服務重新設計：系統規格

| 項目 | 內容 |
|---|---|
| 版本 | v2.1 草案（2026-11-11：取消儲值，CFC 改為免費回饋點數，所有消費以 Apple Pay／Google Pay 付款，取消額度） |
| 相關文件 | [需求規格](requirements.md)、[系統架構](architecture.md)、[Design System](design-system.md) |

此草案涵蓋資料模型、狀態機、API、帳本演算法、外部介接與參數。現行機構登入與治理請查[身分服務](identity-services.md)和[機構整合指南](integration.md)。需求編號（`FR-*`）對應[需求規格](requirements.md)。

---

## 1. 共通規則

### 1.1 識別碼

| 物件 | 格式 | 範例 |
|---|---|---|
| 內部主鍵 | UUIDv7（時間有序） | `01933b6e-…` |
| 會員編號（對外顯示） | `M` + 8 位數字 | `M10002345` |
| 付款編號（亦為 TapPay `order_number`） | `PY` + `YYMMDD` + 8 位英數 | `PY261111A7K2Q9XZ` |
| 訂單編號 | `OD` + `YYMMDD` + 8 位英數 | `OD261110…` |
| 客服案件編號 | `CS` + `YYMMDD` + 5 位數字 | `CS26111000042` |
| 禮物卡領取碼 | 16 碼，字元集 `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`（排除 0、1、I、O），每 4 碼以 `-` 分隔；最後 1 碼為檢查碼 | `K7QH-3M9P-WX2D-8RTB` |

### 1.2 金額

- 所有點數與金額以**整數**儲存（`bigint`）；商品以新台幣計價（欄位結尾 `_twd`），點數以 CFC 計（結尾 `_cfc`），折抵時 1 CFC = NT$1。
- 百分比折扣**四捨五入**至整數元，並以最高折抵封頂：`discount = min(round(subtotal × pct / 100), maxDiscount)`。

### 1.3 時間

- 資料庫一律存 `timestamptz`（UTC）；「每月」「每日」等期間以 `Asia/Taipei` 計算。

### 1.4 API 慣例

- 基底路徑：會員 API `/api/v2`、管理 API `/api/admin/v2`、驗票 API `/api/check-in/v2`、Webhook `/api/hooks`、即時通道 `wss://…/rt`（聊天與通話信令，見 5.7）。
- 請求與回應皆為 JSON；欄位命名 camelCase。
- 所有會產生副作用的 `POST` 要求 `Idempotency-Key` 標頭（UUID）。同一帳號＋同一 key 在 24 小時內重送，回傳第一次的結果；內容不同則回 `409 idempotency_conflict`。
- 錯誤格式（沿用 v0.x `docs/api/overview.md` 風格）：

```json
{ "error": { "code": "insufficient_points", "message": "可用 CFC 不足", "details": { "available": 120 } } }
```

- 列表分頁採游標：`?cursor=…&limit=20`，回應 `{ "items": [...], "nextCursor": "…" | null }`。

### 1.5 錯誤碼

| HTTP | code | 說明 |
|---|---|---|
| 400 | `invalid_request` | 欄位驗證失敗，`details.fields` 列出欄位 |
| 401 | `unauthenticated` | 未登入或 session 失效 |
| 403 | `step_up_required` | 須重新驗證，前端導向 Passkey／OIDC 重新登入 |
| 403 | `kyc_required` | KYC 等級不足，`details.required` 為 `L1` 或 `L2` |
| 403 | `email_unverified` | 尚未驗證 email（Passkey 註冊者），不能付款 |
| 409 | `idempotency_conflict` | 同一冪等鍵但內容不同 |
| 409 | `insufficient_points` | 指定折抵的 CFC 超過可用點數，`details.available` |
| 409 | `purchase_limit` | 超過商品限購或活動每人索票張數，`details.limit`、`details.remaining`。v2 沒有消費額度限制 |
| 409 | `sold_out` | 庫存不足 |
| 410 | `bookmark_gone` | 書籤已過期且你未保留 |
| 409 | `already_reserved` | 此帳號已索取過這場活動（含已取消），每帳號每場限 1 張 |
| 403 | `chat_not_allowed` | 對方尚未接受訊息請求，或任一方已封鎖 |
| 409 | `quote_expired` | 報價逾時 |
| 409 | `coupon_not_applicable` | 優惠券不符條件，`details.reason` |
| 409 | `invalid_state` | 物件狀態不允許此操作 |
| 422 | `payment_declined` | 金流拒絕，`details.providerCode` |
| 423 | `locked` | 因限流或風控暫時鎖定，`details.retryAfter` 秒 |
| 423 | `account_frozen` | 帳號因稽核不通過而凍結（FR-AUD-11），`details.freezeId`、`details.since` |
| 429 | `rate_limited` | 超過請求頻率 |

---

## 2. 資料模型

以下為 PostgreSQL 主要資料表（省略 `created_at`、`updated_at`，所有表都有）。`enc` 表示以 KMS 信封加密的欄位，`hmac` 表示用於唯一性與搜尋的 HMAC-SHA256。

### 2.1 帳號與登入

```text
users
  id                uuid PK
  member_no         text UNIQUE                -- M10002345
  email             citext                     -- 通知與收據用
  email_verified_at timestamptz NULL
  display_name      text
  locale            text DEFAULT 'zh-TW'
  kyc_level         smallint DEFAULT 0         -- 0, 1, 2（冗餘欄位，來源為 kyc_profiles）
  status            text                       -- active | suspended | deleting | deleted
  freeze_id         uuid NULL                  -- 進行中的稽核凍結（見第 11 節）；非 NULL 即為凍結
  audit_salt        bytea                      -- 32 bytes 隨機值，enc；遮蔽帳號狀態樹的葉節點
  chain_account     text NULL                  -- 鏈上身分層地址（啟用後）
  terms_version     text                       -- 最近同意的條款版本

auth_identities                                -- Apple / Google 綁定
  id          uuid PK
  user_id     uuid FK users
  provider    text                             -- apple | google
  subject     text                             -- OIDC sub
  email       citext NULL
  UNIQUE (provider, subject)

passkeys
  id              uuid PK
  user_id         uuid FK users
  credential_id   bytea UNIQUE
  public_key      bytea                        -- COSE
  sign_count      bigint
  transports      text[]
  device_label    text
  last_used_at    timestamptz

sessions                                       -- Redis 為主，PostgreSQL 留存登入紀錄
  id            text PK                        -- 隨機 32 bytes，base64url
  user_id       uuid
  method        text                           -- passkey | apple | google
  step_up_at    timestamptz NULL
  ip, user_agent, expires_at, revoked_at

terms_acceptances
  user_id, terms_type, version, content_hash, accepted_at, ip
```

**規則**

- `auth_identities` 數量＋`passkeys` 數量 ≥ 1，刪除最後一個時回 `invalid_state`。
- 只有一種登入方式時，首頁與帳號安全頁顯示建議新增（FR-AUTH-05，非必要）。

### 2.2 KYC

```text
kyc_profiles
  user_id           uuid PK FK users
  level             smallint                   -- 0 未驗證, 1, 2
  country           text NULL                  -- 證件發行國家（ISO 3166-1 alpha-2），v2 只接受 TW
  legal_name        bytea enc
  national_id       bytea enc
  national_id_hmac  bytea UNIQUE NULL          -- 同證號不可綁多帳號
  birth_date        bytea enc
  phone             bytea enc
  phone_hmac        bytea NULL
  phone_verified_at timestamptz NULL
  id_doc_type       text NULL                  -- 由國家模組定義；TW：nid | arc | passport
  l1_at, l2_at      timestamptz NULL

kyc_submissions
  id            uuid PK
  user_id       uuid
  target_level  smallint                       -- 1 | 2
  status        text                           -- 見 3.1
  auto_result   jsonb                          -- OCR、比對分數、活體分數
  reject_reasons text[]
  reviewer_id   uuid NULL
  media         jsonb                          -- 物件儲存 key（加密）
  purge_after   timestamptz
```

### 2.3 點數帳本

```text
ledger_accounts
  id         uuid PK
  code       text UNIQUE                       -- user:{uuid}:points、src:cashback …
  kind       text                              -- liability | source | sink | adjustment
  user_id    uuid NULL
  balance    bigint DEFAULT 0                  -- 快取，帳本分錄為真相

ledger_journals
  id           uuid PK
  idem_key     text UNIQUE                     -- payment:{id}:cashback、order:{id}:redeem …
  type         text                            -- cashback | clawback | promo_grant | mission | redeem | release | redeem_restore | expire | adjust | correction
  ref_type     text, ref_id uuid               -- 關聯業務物件（訂單、付款、退款、優惠券、任務）
  memo         text
  created_by   uuid NULL                       -- 人工調整時為人員
  epoch_id     bigint NULL                     -- 納入的存證期（存證工作指派，見 11.3）
  epoch_seq    bigint NULL                     -- 在存證期內的順序

ledger_entries
  id          bigserial PK
  journal_id  uuid FK
  account_id  uuid FK
  amount      bigint                           -- 借為正、貸為負
  lot_id      uuid NULL                        -- 影響的點數批次
  CHECK (amount <> 0)

point_lots                                     -- 會員點數批次
  id            uuid PK
  user_id       uuid
  source_type   text                           -- cashback | promo | mission | redeem_restore | adjust
  source_id     uuid
  original      bigint
  remaining     bigint CHECK (remaining >= 0)
  expires_at    timestamptz                    -- 取得後 12 個月（points.expiry_months）
  status        text                           -- active | depleted | expired | clawed_back

pending_cashback                               -- 凍結期間暫存的回饋（FR-AUD-13）
  id, user_id, payment_id, amount_cfc, created_at, released_at NULL
```

**不變式**（由資料庫約束與每小時稽核雙重檢查）

1. 每個 `ledger_journals` 的 `SUM(ledger_entries.amount) = 0`（以 deferred constraint trigger 實作）。
2. `ledger_accounts.balance = SUM(entries.amount)`（會員負債帳戶以貸方為正顯示：`顯示餘額 = -balance`）。
3. `user:{id}:points` 的顯示餘額 = 該會員 `status = active` 批次的 `SUM(remaining)`。
4. 會員點數不得為負（`顯示餘額 ≥ 0`）。

### 2.4 付款與退款

```text
payments
  id              uuid PK
  payment_no      text UNIQUE                  -- PYyymmddXXXXXXXX
  user_id         uuid
  order_id        uuid NULL                    -- 一般訂單
  subscription_id uuid NULL                    -- 訂閱續期
  amount_twd      bigint                       -- 實付金額（CFC 折抵後）
  method          text                         -- apple_pay | google_pay | card_token（續期）
  status          text                         -- 見 3.2
  provider        text DEFAULT 'tappay'
  rec_trade_id    text NULL UNIQUE
  card_last4      text NULL
  card_brand      text NULL
  three_ds_url    text NULL
  failure_code    text NULL
  refunded_twd    bigint DEFAULT 0
  invoice_id      uuid NULL
  pending_since   timestamptz NULL
  succeeded_at    timestamptz NULL

payment_tokens                                 -- 訂閱續期用的 TapPay 卡片 token（不含卡號）
  id, user_id, provider, card_key enc, card_token enc, method (apple_pay|google_pay)
  card_last4, card_brand, expires_at NULL, revoked_at NULL

payment_events                                 -- 與 TapPay 的每次往返（留存原文以便稽核）
  id, payment_id, kind (pay|notify|record|refund|token_pay), request jsonb（遮罩）, response jsonb, http_status, at

refunds
  id, order_id, payment_id NULL
  amount_twd                                   -- 退回 Apple Pay／Google Pay 的金額
  points_returned_cfc                          -- 退回的折抵點數
  cashback_clawback_cfc                        -- 扣回的回饋點數
  clawback_shortfall_twd                       -- 點數不足扣回、改從退款金額扣除的部分
  reason, status (requested|approved|processing|succeeded|failed|rejected)
  requested_by, approved_by, provider_ref
```

### 2.5 商品、結帳與訂單

```text
products                                       -- SKU
  id, sku UNIQUE, category (subscription|pickup|voucher|physical_card)   -- 活動票券為免費索票，不是商品
  name, description, price_twd, kyc_min_level, active, metadata jsonb

bookmarks                                      -- 每日書籤（FR-BMK-*）
  id, publish_date date UNIQUE                 -- 臺灣時間的日期
  illustration_asset text                      -- 物件儲存 key（SVG 或圖片）
  text text                                    -- ≤ 120 字
  attribution text NULL                        -- 出處（書名、作者、授權方）
  product_id uuid                              -- 推薦商品（書或咖啡豆）
  status (draft|scheduled|published|withdrawn)
  created_by, approved_by NULL

user_bookmarks                                 -- 會員保留的書籤
  user_id, bookmark_id, order_id, kept_at
  PRIMARY KEY (user_id, bookmark_id)

cashback_rules                                 -- 消費回饋比例（依商品類別，可指定 SKU 覆寫）
  id, category NULL, product_id NULL, rate_bp int   -- 萬分比，例如 300 = 3%
  valid_from, valid_until NULL, active

events
  id, title, description, cover_image, venue, starts_at, ends_at
  real_name boolean, reserve_start, reserve_end
  cancel_deadline_hours int DEFAULT 24          -- 活動開始前幾小時內不可取消索票
  status (draft|open|full|ended|cancelled)      -- 只提供免費索票，沒有價格

event_ticket_types
  id, event_id, name, quantity, reserved

event_reservations                              -- 索票：每個帳號每場活動 1 張
  id, event_id, ticket_type_id, user_id
  status (confirmed|cancelled|waitlisted|promoted|expired)
  waitlist_position int NULL, created_at, cancelled_at NULL
  UNIQUE (event_id, user_id)                    -- 包含已取消的列：取消後不能再索取同一場（FR-TKT-02）

event_no_shows                                  -- 未取消且未入場（活動結束後統計）
  user_id, event_id, recorded_at

quotes                                         -- 報價（10 分鐘有效）
  id, user_id, lines jsonb, coupon_grant_id NULL
  subtotal_twd, discount_twd, points_to_use_cfc, amount_due_twd, cashback_estimate_cfc
  expires_at, status (open|consumed|expired)

inventory_holds
  id, quote_id, product_id, qty, expires_at

orders
  id, order_no UNIQUE, user_id, quote_id UNIQUE
  subtotal_twd, discount_twd
  points_used_cfc, lots_used jsonb            -- 退款時依此還原
  amount_due_twd                               -- 須以 Apple Pay／Google Pay 支付的金額（可為 0）
  cashback_cfc                                 -- 本筆回饋
  status (pending_payment|completed|cancelled|partially_refunded|refunded)
  shipping jsonb enc NULL                      -- 實體卡寄送資料

order_lines
  id, order_id, product_id, qty, unit_price_twd, line_total_twd
  fulfillment_type, fulfillment_ids uuid[]     -- 產生的票券／兌換券／禮物卡／卡片訂單／訂閱
```

### 2.6 票券錢包

```text
event_tickets
  id, ticket_no, event_id, ticket_type_id, reservation_id, user_id
  holder_name_masked text NULL                 -- 實名制
  holder_name enc NULL
  device_pubkey bytea NULL                     -- 綁定的裝置公鑰（P-256，壓縮 33 bytes）
  credential_sig bytea NULL                    -- 發行憑證簽章
  credential_ver int DEFAULT 0                 -- 每次重新綁定 +1
  status (valid|checked_in|released|cancelled|revoked)
  checked_in_at, checked_in_by

check_ins
  id, ticket_id, scanner_id, scanned_at, offline boolean, synced_at, result (ok|duplicate|revoked|invalid)

vouchers
  id, voucher_no, user_id, product_id (兌換的服務), source (purchase|grant)
  order_line_id NULL, valid_until, status (active|redeemed|expired|refunded|revoked), redeemed_order_id

coupons                                        -- 優惠券定義
  id, code UNIQUE NULL                         -- 有代碼即可輸入領取
  name, type (fixed|percent|points)
  value                                        -- fixed: 折抵元；percent: 1–100；points: 贈送 CFC
  max_discount_twd NULL, min_spend_twd DEFAULT 0
  categories text[] NULL, product_ids uuid[] NULL
  kyc_min_level DEFAULT 0
  valid_from, valid_until, claim_until
  per_user_limit DEFAULT 1, total_quota NULL, claimed DEFAULT 0
  points_expiry_months NULL                    -- points 型：入帳後幾個月到期（預設同 points.expiry_months）
  status (draft|active|paused|ended)

coupon_grants                                  -- 會員持有的優惠券
  id, coupon_id, user_id, source (code|grant|campaign)
  status (available|used|expired|revoked), used_order_id NULL, expires_at
  UNIQUE (coupon_id, user_id, seq)             -- seq 支援 per_user_limit > 1

pickup_products                                -- 提貨商品（products.category = pickup 的延伸資料）
  product_id      uuid PK FK products
  spec            text                         -- 規格說明
  stock           int, reserved int
  methods         text[]                       -- pickup | home_delivery | cvs_pickup
  location_ids    uuid[]                       -- 可自取的據點

pickup_locations
  id, name, address, opening_hours jsonb, active

pickup_vouchers                                -- 每張禮物卡
  id, voucher_no, product_id, order_line_id NULL, batch_id NULL
  purchaser_id NULL
  code_hmac UNIQUE, code_last4                 -- 領取碼（明碼不保存）
  card_art        text                         -- 卡面 SVG 插圖 id（見 `giftcard.card_arts`）
  message text NULL, recipient_email enc NULL, deliver_at NULL, delivered_at NULL
  order_id                                     -- 退款（撤回）依訂單規則處理
  recipient_id NULL, claimed_at NULL
  method NULL                                  -- pickup | home_delivery | cvs_pickup
  location_id NULL
  device_pubkey bytea NULL, credential_sig bytea NULL, credential_ver int DEFAULT 0   -- 現場自取 QR（同門票）
  status                                       -- 見 3.4
  redeemed_at NULL, redeemed_by NULL           -- 現場核銷人員

shipments
  id, voucher_id, provider, method (home_delivery|cvs_pickup)
  recipient_name enc, phone enc, address enc NULL, cvs_store jsonb NULL
  tracking_no NULL, status (created|shipped|arrived|delivered|returned|lost|cancelled)
  events jsonb, created_at, delivered_at NULL
  reship_of uuid NULL                          -- 重新出貨時指向原出貨單

pickup_batches
  id, name, product_id, quantity, created_by, approved_by, status (active|disabled)
```

領取碼只存 HMAC 與末 4 碼；明碼只在建立當下顯示給購買者（及寄送 email），之後無法再查。購買者遺失時可撤回（退款）後重新購買。收件人姓名、電話、地址只有出貨與客服可見，購買者看不到。

### 2.7 訂閱

```text
subscription_plans
  id, code, name, features jsonb, active
  price_month_twd   bigint NULL              -- 月費
  price_year_twd    bigint NULL              -- 年費

subscriptions
  id, user_id UNIQUE (同時只有一個有效訂閱), plan_id
  status (active|grace|cancelled|expired)
  current_period_start, current_period_end
  cancel_at_period_end boolean, grace_until NULL
  period (month|year), next_period NULL       -- 期末切換
  payment_token_id uuid NULL                   -- 續期扣款 token
  auto_use_points boolean DEFAULT true         -- 續期時先折抵 CFC
```

### 2.8 聊天、通話與客服案件

```text
chat_contacts                                  -- 訊息請求與聯絡人
  id, requester_id, addressee_id
  status (pending|accepted|declined|blocked)
  created_at, responded_at
  UNIQUE (requester_id, addressee_id)

conversations
  id, kind (direct|support), created_at
  e2ee boolean                                 -- direct = true；support = false（FR-CHAT-04、05）

conversation_members
  conversation_id, user_id NULL, staff_id NULL, role (member|agent)
  last_read_message_id NULL, muted boolean DEFAULT false

chat_devices                                   -- 端對端加密的裝置公鑰（沿用 v0.x chat-crypto）
  id, user_id, device_label, identity_pubkey bytea, prekeys jsonb, created_at, revoked_at NULL

messages
  id, conversation_id, sender_type (member|agent|system), sender_id
  kind (text|image|file|object_card|call_log|system)
  body text NULL                               -- 客服對話明文（enc 靜態加密）
  ciphertexts jsonb NULL                       -- direct：每個收件裝置一份密文
  attachments jsonb NULL                       -- 物件儲存 key（direct 為加密後檔案）
  ref jsonb NULL                               -- object_card：{ type: "order", id }
  recalled_at NULL, created_at
  purge_after timestamptz                      -- direct：全部裝置收取後或 30 天；support：3 年

message_receipts
  message_id, device_id, delivered_at, read_at NULL

calls
  id, conversation_id, caller_type, caller_id, media (audio|video)
  status (ringing|active|ended|missed|declined|failed)
  started_at, answered_at NULL, ended_at NULL, end_reason NULL

chat_blocks       blocker_id, blocked_id, created_at
chat_reports      id, reporter_id, reported_id, conversation_id, attached_messages jsonb, status, handled_by

support_cases                                  -- 客服案件（會員端只看到對話）
  id, case_no, conversation_id, user_id NULL, guest_email NULL
  category (login|kyc|payment_refund|points|ticket_gift|card|other)
  status (open|in_progress|waiting_user|resolved|closed)
  priority (normal|high), assignee_id NULL
  related jsonb                                -- [{ type: "payment", id }, { type: "order", id }]
  first_response_at, resolved_at, closed_at, csat smallint NULL
```

**規則**

- 只有 `chat_contacts.status = accepted` 的兩人能建立 `direct` 對話與通話；`blocked` 任一方向即拒絕傳訊與來電。
- 每位會員有一個 `support` 對話（建立帳號時產生）；新的客服諮詢在同一對話中開新案件，已關閉的案件在會員再次發訊時建立新案件。
- `direct` 訊息伺服器只存密文；所有收件裝置確認收取（`message_receipts.delivered_at`）後即刪除密文，最長 30 天（`purge_after`）。

### 2.9 其他

```text
notifications       id, user_id, kind, title, body, link, read_at
outbox              由 pg-boss 管理
limits_config       key, value jsonb, updated_by       -- 見第 7 節
staff               id, google_sub, email, roles text[], passkeys…
audit_logs          id, actor_type, actor_id, action, target_type, target_id, reason, diff jsonb, ip, at, prev_hash, hash
invoices            id, payment_id, order_id, invoice_no, amount_twd, discount_twd, carrier jsonb, status, provider_ref, issued_at, voided_at
```

`audit_logs` 以 `hash = SHA-256(prev_hash ‖ 本筆內容)` 串成雜湊鏈，每小時存證時將最新一筆的 hash 與筆數上鏈（見第 11 節）。

---

## 3. 狀態機

### 3.1 KYC 提交

```mermaid
stateDiagram-v2
  [*] --> submitted
  submitted --> auto_approved: 自動審核通過
  submitted --> manual_review: 信心不足
  submitted --> rejected: 自動判定不符
  manual_review --> approved: 審核員核准
  manual_review --> rejected: 審核員退回
  auto_approved --> [*]
  approved --> [*]
  rejected --> [*]
```

L1 不經過影像審核：證號格式＋出生日期一致＋手機簡訊驗證碼通過即 `auto_approved`；證號已被其他帳號使用則 `rejected`（原因 `duplicate_identity`，並提示透過客服處理）。

### 3.2 訂單與付款

```mermaid
stateDiagram-v2
  [*] --> pending_payment: 建立訂單（折抵點數已扣）
  pending_payment --> completed: 應付 = 0，或付款 SUCCEEDED
  pending_payment --> cancelled: 付款 FAILED／30 分鐘未付款（退回點數、釋放庫存）
  completed --> partially_refunded
  completed --> refunded
  partially_refunded --> refunded
```

付款（`payments.status`）：

```mermaid
stateDiagram-v2
  [*] --> CREATED
  CREATED --> PENDING: 收到 prime（或續期以 token 扣款）
  PENDING --> AWAITING_3DS: 回傳 payment_url
  AWAITING_3DS --> PENDING: 會員完成驗證，等待確認
  PENDING --> SUCCEEDED: 確認成功
  PENDING --> FAILED: 確認失敗
  AWAITING_3DS --> FAILED: 驗證失敗或 30 分鐘逾時
  SUCCEEDED --> PARTIALLY_REFUNDED
  SUCCEEDED --> REFUNDED
  PARTIALLY_REFUNDED --> REFUNDED
```

- `SUCCEEDED` 的轉移、訂單完成、履約與回饋分錄必須在同一個資料庫交易；以 `UPDATE payments SET status='SUCCEEDED' WHERE id=$1 AND status IN ('PENDING','AWAITING_3DS')` 的影響列數判斷是否由本次執行。
- `PENDING` 超過 24 小時仍無法確認，轉為人工處理並告警，不自動判定失敗；期間訂單維持 `pending_payment`，折抵點數不退回。

### 3.3 活動票券（免費索票）

```mermaid
stateDiagram-v2
  [*] --> valid
  valid --> checked_in: 驗票通過
  valid --> released: 會員取消索票（名額釋出、遞補候補）
  valid --> cancelled: 活動取消
  valid --> revoked: 營運撤銷
  checked_in --> [*]
```

### 3.4 禮物卡

```mermaid
stateDiagram-v2
  [*] --> active: 結帳完成或批次產生
  active --> claimed: 收禮者登入領取
  claimed --> pickup_ready: 選擇現場自取（綁定裝置金鑰）
  claimed --> shipping: 選擇物流配送（建立出貨單）
  pickup_ready --> redeemed: 據點核銷
  pickup_ready --> claimed: 改選其他方式
  shipping --> delivered: 配達
  shipping --> shipping: 退件／遺失後重新出貨（客服）
  active --> revoked: 購買者撤回
  claimed --> revoked: 購買者撤回
  pickup_ready --> revoked: 購買者撤回
  active --> disabled: 批次停用
```

- 「提貨」= `redeemed` 或 `shipping`；進入這兩個狀態後不可撤回（FR-TKT-25）。
- 撤回即對該訂單品項退款（4.3、FR-PMT-11），通知收禮者（若已領取）。

### 3.5 客服案件

```mermaid
stateDiagram-v2
  [*] --> open: 會員在客服對話發訊（無進行中案件）
  open --> in_progress: 指派
  in_progress --> waiting_user: 客服回覆並等待
  waiting_user --> in_progress: 會員回覆
  in_progress --> resolved
  waiting_user --> closed: 7 天未回覆
  resolved --> closed: 3 天後自動
  resolved --> in_progress: 會員回覆
  closed --> [*]: 之後再發訊即建立新案件
```

### 3.6 通話

```mermaid
stateDiagram-v2
  [*] --> ringing: 發起
  ringing --> active: 對方接聽
  ringing --> declined: 對方拒接
  ringing --> missed: 45 秒未接
  ringing --> ended: 發起方取消
  active --> ended: 任一方掛斷
  active --> failed: 連線中斷超過 30 秒
```

---

## 4. 點數演算法

### 4.1 發放（回饋、活動、任務）

```text
grant(userId, amount, sourceAccount, sourceType, sourceId, idemKey, expiresAt = now() + points.expiry_months):
  若 users.freeze_id 非 NULL 且 sourceType = cashback → 寫入 pending_cashback，解凍後補發（FR-AUD-13）
  BEGIN
    INSERT ledger_journals(idem_key=idemKey …) ON CONFLICT (idem_key) DO NOTHING
    若未插入：COMMIT 並回傳既有 journal（冪等）
    INSERT point_lots(remaining = original = amount, expires_at …)
    INSERT entries：sourceAccount +amount、user:{id}:points −amount（lot_id）
    UPDATE ledger_accounts.balance
  COMMIT
```

**消費回饋金額**：`cashback = floor(amount_due_twd × rate_bp / 10000)`，`rate_bp` 依訂單品項類別加權（每個品項以其 `line_total_twd` 扣除該品項分攤的優惠券與折抵後計算，再加總）。冪等鍵 `payment:{id}:cashback`。

### 4.2 折抵（建立訂單時）

```text
redeem(userId, amount, orderId, idemKey):
  SELECT … FROM ledger_accounts WHERE user_id = $1 FOR UPDATE      -- 鎖住該會員點數帳戶
  lots = SELECT * FROM point_lots
         WHERE user_id = $1 AND status = 'active' AND remaining > 0 AND expires_at > now()
         ORDER BY expires_at, created_at
         FOR UPDATE
  若 SUM(remaining) < amount → insufficient_points
  依序消耗，每批次寫一筆 entry（user 帳戶 +x，lot_id）；sink:redeemed −amount
  回傳 lotsUsed[]                                  -- 存在訂單上
```

付款失敗或訂單逾時取消時，以 `release` 分錄依 `lotsUsed` 原樣還原批次（同一批次 `remaining` 加回，到期日不變）。

### 4.3 退款

依退款比例 `r = 退款金額 ÷ 訂單（優惠後）總額` 處理：

1. **退回折抵點數**：`points_returned = round(points_used × r)`，依 `lotsUsed` 建立 `redeem_restore` 批次；原批次已過期或 30 天內到期者，新批次到期日設為 30 天後，其餘沿用原到期日。
2. **扣回回饋**：`clawback = round(cashback × r)`，以 `clawback` 分錄自會員點數扣除（依最早到期先扣）；點數不足時，不足的部分換算為新台幣從退款金額中扣除，記在 `clawback_shortfall_twd`。
3. **退回付款**：`amount_twd = round(amount_due × r) − 手續費 − clawback_shortfall_twd`，呼叫 TapPay Refund API；若 TapPay 退款失敗，點數分錄**不回滾**，`refunds.status = failed` 並告警，由財務改以匯款處理。
4. 退款核准規則依商品（兌換券 7 天、禮物卡提貨前、訂閱不退）；客服發起者須財務核准。

### 4.4 到期

`points.expire` 每日執行：對 `expires_at ≤ now()` 且 `remaining > 0` 的批次，寫入 `user:points +remaining / sink:expired −remaining`，批次 `status = expired`。冪等鍵 `lot:{id}:expire`。到期前 7 天寄送提醒（會員同意時）。

---

## 5. API

以下列出端點與重點規則。完整請求／回應範例另於 `docs/api/v2/` 撰寫（實作時同步產生 OpenAPI）。

### 5.1 帳號與登入

| 方法 | 路徑 | 說明 | 備註 |
|---|---|---|---|
| GET | `/auth/oidc/{apple\|google}/start` | 開始 OIDC，`?intent=login\|link\|stepup` | PKCE、state、nonce |
| GET/POST | `/auth/oidc/{provider}/callback` | OIDC 回呼（Apple 用 form_post） | |
| POST | `/api/v2/auth/passkey/options` | 取得 WebAuthn 選項，`{ intent: login\|register\|stepup }` | challenge 存 Redis 5 分鐘 |
| POST | `/api/v2/auth/passkey/verify` | 驗證並建立 session | |
| POST | `/api/v2/auth/logout` | 登出 | |
| GET | `/api/v2/me` | 會員資料、實名等級、登入方式數、可用 CFC 摘要 | |
| PATCH | `/api/v2/me` | 修改顯示名稱、語系 | |
| POST | `/api/v2/me/email` | 設定並寄送驗證信 | |
| POST | `/api/v2/me/email/verify` | `{ token }` | token 24 小時有效 |
| GET | `/api/v2/me/login-methods` | 列出 Apple／Google／Passkey | |
| DELETE | `/api/v2/me/login-methods/{id}` | 解除綁定 | step-up；不可刪最後一個 |
| GET | `/api/v2/me/sessions` | 登入中的裝置 | |
| DELETE | `/api/v2/me/sessions/{id}` | 強制登出 | |
| POST | `/api/v2/me/terms` | 同意條款 `{ type, version, contentHash }` | |
| POST | `/api/v2/me/deletion` | 申請刪除帳號 | step-up |

### 5.2 KYC

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/v2/kyc/countries` | 國家／地區模組清單與開放狀態（v2：TW 開放，其他 `coming_soon`） |
| GET | `/api/v2/kyc` | 目前等級、進行中的提交、需要實名的功能 |
| POST | `/api/v2/kyc/l1/phone` | 送出手機號碼，寄送簡訊驗證碼（同號碼 60 秒 1 次、每日 5 次） |
| POST | `/api/v2/kyc/l1` | `{ country: "TW", legalName, nationalId, birthDate, phone, otp }`；欄位驗證由國家模組執行 |
| POST | `/api/v2/kyc/l2/uploads` | 取得證件與影像的上傳簽名網址 |
| POST | `/api/v2/kyc/l2` | 提交 L2（引用已上傳的物件 key） |
| GET | `/api/v2/kyc/submissions/{id}` | 審核狀態 |
| POST | `/api/v2/onchain/enable` | 啟用鏈上身分層（L2、step-up） |

### 5.3 點數與付款

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/v2/points` | `{ available, nextExpiry: { amount, at }, cashbackRates: [...] }` |
| GET | `/api/v2/points/transactions` | 點數明細，`?type=cashback\|promo\|mission\|redeem\|restore\|clawback\|expire&month=YYYY-MM` |
| GET | `/api/v2/points/transactions.csv` | 匯出 |
| POST | `/api/v2/orders/{id}/pay` | `{ prime, method }` → `{ status, redirectUrl?, cashback? }`（訂單 `pending_payment` 且 `amount_due > 0`） |
| GET | `/api/v2/payments/{id}` | 查詢付款狀態（3DS 返回頁輪詢用） |
| GET | `/api/v2/payments` | 付款紀錄 |
| GET | `/api/v2/payment-tokens` | 已授權的續期付款方式（末四碼、Apple／Google Pay） |
| DELETE | `/api/v2/payment-tokens/{id}` | 移除（有進行中訂閱時須先指定替代方式或取消續期） |

### 5.4 商品與結帳

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/v2/events`、`/api/v2/events/{id}` | 免費索票活動列表與詳情（訪客可讀；含剩餘名額、候補人數） |
| POST | `/api/v2/events/{id}/reservations` | 免費索票 `{ ticketTypeId }`（每帳號每場 1 張）→ 名額足夠則 `confirmed` 並發行票券；額滿則 `waitlisted` 回傳候補順位；已有任何狀態的索票紀錄（含已取消）回 `409 already_reserved`（不走結帳與付款） |
| DELETE | `/api/v2/reservations/{id}` | 取消索票（`cancel_deadline_hours` 前）；釋出名額並依候補順位遞補、通知 |
| GET | `/api/v2/products?category=` | 商品（兌換券、提貨商品、實體卡、訂閱方案） |
| POST | `/api/v2/checkout/quote` | `{ lines: [{ productId, qty, mode?: self\|gift, bookmarkId? }], couponGrantId? \| couponAuto: true, points?: number \| "max" }` → 小計、優惠、可用優惠券、可折抵 CFC、`pointsToUse`、`amountDue`、`cashbackEstimate` |
| POST | `/api/v2/orders` | `{ quoteId, shipping? }` → 訂單（折抵點數於此扣除）；`amountDue = 0` 時直接完成 |
| GET | `/api/v2/orders`、`/api/v2/orders/{id}` | 我的訂單 |
| POST | `/api/v2/orders/{id}/refund` | 依商品規則退款（4.3；step-up） |

**報價規則**

1. 驗證每個品項：上架中、販售期間內、實名等級符合、每人限購（含已購買數量）；**不檢查任何消費額度**。
2. 保留庫存：`UPDATE pickup_products SET reserved = reserved + $qty WHERE product_id=$1 AND stock − reserved ≥ $qty`；同時寫 `inventory_holds`，10 分鐘到期由 worker 釋放。
3. 優惠券：未指定時，從會員 `available` 的 grants 中計算每張可折抵金額，選最大者；同額時選最早到期者。
4. `afterCoupon = subtotal − discount`（最低 0）；`pointsToUse = min(要求的點數或可用點數, afterCoupon)`；`amountDue = afterCoupon − pointsToUse`。
5. `cashbackEstimate` 依 4.1 公式以 `amountDue` 試算。

**實體商品（咖啡豆）**：報價品項帶 `mode: self | gift`。`gift` 依 4.5.4 產生待送出的禮物卡；`self` 產生一張已由購買者領取（`recipient_id = purchaser_id`、`status = claimed`）的提貨紀錄，結帳完成頁直接進入 `/pickup` 或 `/ship` 選擇提貨方式。

**書籤保留**：訂單完成（付款 `SUCCEEDED` 或 CFC 全額折抵）時，對每個帶 `bookmarkId` 的品項檢查：該書籤 `publish_date` = 訂單**建立**日（臺灣時間），且付款在 `checkout.pending_payment_ttl_seconds` 內完成 → 寫入 `user_bookmarks`（冪等，主鍵去重）。退款不移除已保留的書籤。

**下單規則**：同一交易內 → 報價 `open` 且未過期 → 折抵點數（4.2）→ 建立訂單 `pending_payment` → 報價 `consumed`。`amountDue = 0` 時於同一交易完成訂單；否則等待 `/orders/{id}/pay`。訂單完成時：庫存保留轉為已售 → 核銷優惠券 → 依品項履約（兌換券／禮物卡／實體卡訂單／訂閱）→ 發放回饋（4.1）→ outbox（收據、發票、通知）。

### 5.4b 每日書籤

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/v2/bookmarks/today` | 今日書籤（訪客可讀）：插畫、文字、出處、推薦商品、`endsAt`（今日 24:00）、`kept`（已登入時）；CDN 快取至當日 24:00 |
| GET | `/api/v2/bookmarks/{id}` | 只有 `publish_date` = 今天，或會員已保留時回傳內容；否則回 `410 bookmark_gone`（不回傳插畫與文字） |
| GET | `/api/v2/me/bookmarks?cursor=` | 我的書籤夾（依日期新到舊），含當時的訂單 |

沒有「依日期列出書籤」的 API，避免繞過「時間過了就看不到」（FR-BMK-02）。

### 5.5 票券錢包

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/v2/tickets?kind=event\|voucher\|coupon\|pickup&state=usable\|used\|expired` | 票券錢包列表 |
| GET | `/api/v2/event-tickets/{id}` | 活動票券詳情 |
| POST | `/api/v2/event-tickets/{id}/bind` | `{ devicePubKey }` → `{ credential }`；重新綁定會撤銷舊憑證 |
| POST | `/api/v2/vouchers/{id}/redeem` | 兌換服務（建立 0 元訂單） |
| POST | `/api/v2/coupons/claim` | `{ code }` 領取優惠券（points 型立即入帳） |
| GET | `/api/v2/pickup-products`、`/{id}` | 提貨商品（含運價格、提貨方式、據點） |
| POST | `/api/v2/pickup-vouchers/gift` | 結帳完成後設定送禮資訊 `{ orderId, items: [{ voucherId, message?, recipientEmail?, deliverAt? }] }`（購買本身走 5.4 結帳） |
| GET | `/api/v2/pickup-vouchers/sent` | 我送出的禮物卡與狀態（不含收禮者資料） |
| GET | `/api/v2/pickup-vouchers/{id}/code` | 建立後 10 分鐘內可取回領取碼明碼一次 |
| POST | `/api/v2/pickup-vouchers/{id}/revoke` | 撤回並退款（提貨前才可，step-up；依 4.3） |
| GET | `/api/v2/pickup-vouchers/preview?code=` | 領取前預覽：只回傳卡面插圖、祝福訊息與送禮者顯示名稱，**不含商品**（受限流）；領取後 `GET /pickup-vouchers/{id}` 才回傳商品 |
| POST | `/api/v2/pickup-vouchers/claim` | `{ code }` 領取，綁定到目前帳號 |
| POST | `/api/v2/pickup-vouchers/{id}/pickup` | 選擇現場自取 `{ locationId, devicePubKey }` → `{ credential }` |
| POST | `/api/v2/pickup-vouchers/{id}/ship` | 選擇物流配送 `{ method, recipientName, phone, address? , cvsStore? }` → 建立出貨單 |
| GET | `/api/v2/pickup-vouchers/{id}/shipment` | 物流狀態與追蹤號碼 |

### 5.6 訂閱

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/v2/subscription/plans` | 方案清單，含 `priceMonth`、`priceYear` |
| GET | `/api/v2/subscription` | 目前訂閱（方案、週期、本期起訖） |
| POST | `/api/v2/subscription` | 以結帳流程訂閱 `{ planId, period: month\|year }`（實際走 `/checkout/quote` + `/orders`） |
| POST | `/api/v2/subscription/period` | 期末切換月費／年費，下一期生效 |
| POST | `/api/v2/subscription/cancel` | 期末取消 |
| POST | `/api/v2/subscription/resume` | 取消前恢復 |

`subscriptions` 增加 `period (month|year)` 與 `next_period NULL`（期末切換用）。

續期：`subscription.renew` 在 `current_period_end` 前 3 天通知；到期時建立續期訂單 → `auto_use_points` 時先折抵可用 CFC（4.2）→ 餘額以 `payment_token_id` 呼叫 TapPay Pay by Card Token（冪等鍵 `sub:{id}:{periodEnd}`）→ 成功則延長一期並發放回饋。扣款失敗 → `grace`（3 天，每日重試一次，會員可在期間以 Apple Pay／Google Pay 手動付款）→ 仍失敗則 `expired`、降為免費方案。

### 5.7 聊天、通話與客服

**HTTP**

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/v2/chat/conversations` | 對話列表（客服對話置頂）、未讀數 |
| GET | `/api/v2/chat/conversations/{id}/messages?cursor=` | 訊息（direct 為密文，由裝置解密） |
| POST | `/api/v2/chat/conversations/{id}/messages` | 傳送 `{ kind, body? \| ciphertexts?, attachments?, ref? }` |
| POST | `/api/v2/chat/messages/{id}/recall` | 2 分鐘內收回 |
| POST | `/api/v2/chat/contacts` | 送出訊息請求 `{ handle }` 或 `{ qrToken }` |
| POST | `/api/v2/chat/contacts/{id}/accept`／`decline` | 回應訊息請求 |
| POST | `/api/v2/chat/blocks`、`DELETE /api/v2/chat/blocks/{userId}` | 封鎖／解除 |
| POST | `/api/v2/chat/reports` | 檢舉 `{ userId, conversationId, attachedMessages? }`（由檢舉者解密後附上） |
| GET | `/api/v2/me/qr` | 個人 QR code（短效 token，用於加聯絡人） |
| POST | `/api/v2/chat/devices` | 註冊裝置公鑰與 prekeys（端對端加密） |
| POST | `/api/v2/chat/uploads` | 附件上傳簽名網址（≤ 10 MB） |
| POST | `/api/v2/support/contact` | 「聯絡客服」：在客服對話附上物件卡片 `{ ref: { type, id } }`，必要時建立案件 |
| POST | `/api/v2/support/guest` | 訪客「無法登入」表單（email 驗證） |
| POST | `/api/v2/calls` | 發起通話 `{ conversationId, media }` → `{ callId, iceServers }`（含 TURN 短效憑證） |
| POST | `/api/v2/calls/{id}/answer`／`decline`／`end` | 通話控制 |

**即時通道**（`wss://…/rt`，session cookie 驗證；每個連線訂閱會員自己的頻道）

| 事件 | 方向 | 內容 |
|---|---|---|
| `message.new`／`message.recalled`／`receipt` | 伺服器 → 裝置 | 新訊息、收回、已送達／已讀 |
| `typing` | 雙向 | 輸入中 |
| `call.incoming`／`call.ended` | 伺服器 → 裝置 | 來電、結束 |
| `rtc.offer`／`rtc.answer`／`rtc.ice` | 雙向轉送 | WebRTC 信令（SDP、ICE candidate），伺服器只轉送不解讀 |

離線裝置改以 Web Push 通知（`notify.push`）；來電推播 45 秒後失效。

### 5.8 驗票

| 方法 | 路徑 | 說明 |
|---|---|---|
| POST | `/api/check-in/v2/login` | 驗票人員登入（Passkey） |
| GET | `/api/check-in/v2/events/{id}/manifest` | `{ issuerPubKey, tickets: [{ id, typeName, credentialVer, holderNameMasked, status }], revoked: [...], version }` |
| POST | `/api/check-in/v2/events/{id}/scans` | 批次上傳入場紀錄 `[{ ticketId, scannedAt, offline, scannerId }]`，回傳衝突 |
| GET | `/api/check-in/v2/locations/{id}/manifest` | 據點的禮物卡清單（格式同活動清單，另含商品名稱與規格） |
| POST | `/api/check-in/v2/locations/{id}/scans` | 批次上傳核銷紀錄；伺服器將禮物卡轉為 `redeemed` 並結轉帳務 |

### 5.9 管理 API

| 群組 | 端點（`/api/admin/v2`） |
|---|---|
| 會員 | `GET /users?q=`、`GET /users/{id}`、`POST /users/{id}/reveal`（填理由）、`POST /users/{id}/suspend` |
| KYC | `GET /kyc/queue`、`POST /kyc/{id}/approve`、`POST /kyc/{id}/reject` |
| 帳務 | `POST /adjustments`（發起）、`POST /adjustments/{id}/approve`、`GET /refunds`、`POST /refunds`（客服發起）、`POST /refunds/{id}/approve`、`GET /reports/points?date=`、`GET /reports/settlement?date=` |
| 回饋 | `CRUD /cashback-rules`、`CRUD /missions`、`POST /points/grants`（批次發放，兩人核准） |
| 書籤 | `GET /bookmarks?month=`（月曆）、`POST /bookmarks`、`PATCH /bookmarks/{id}`（僅 draft／scheduled）、`POST /bookmarks/{id}/approve`、`POST /bookmarks/{id}/withdraw`、`GET /bookmarks/{id}/preview` |
| 商品 | `CRUD /events`、`/ticket-types`、`/products`、`/coupons`、`/pickup-products`、`/pickup-locations`、`/pickup-batches`、`/plans` |
| 出貨 | `GET /shipments?status=`、`POST /shipments/{id}/reship`、`POST /shipments/{id}/cancel` |
| 客服 | `GET /support/cases?status=`、`POST /support/cases/{id}/assign`、`PATCH /support/cases/{id}`（類別、狀態、優先）、`POST /support/conversations/{id}/messages`（含內部備註）、`POST /support/conversations/{id}/calls`（邀請視訊）、`GET /chat/reports` |
| 設定 | `GET/PUT /settings`、`GET/PUT /terms`、`CRUD /staff` |
| 稽核 | `GET /audit?actor=&target=` |

所有管理 API 寫入都記錄 `audit_logs`；`adjustments` 與 `refunds` 的核准人不得為發起人。

### 5.10 Webhook

| 路徑 | 來源 | 處理 |
|---|---|---|
| `POST /api/hooks/tappay` | TapPay backend notify | 檢查來源 IP → 依 `order_number` 找 payment → 排入 `payment.reconcile`（立即執行）→ 回 200。不依通知內容直接完成訂單 |
| `POST /api/hooks/invoice` | 發票加值中心 | 依廠商簽章驗證後更新 `invoices` |
| `POST /api/hooks/logistics` | 物流服務商 | 依廠商簽章驗證 → 更新 `shipments.status` 與 `events`；配達時禮物卡轉 `delivered` 並通知收禮者 |

---

## 6. 外部介接

### 6.1 TapPay

| 項目 | 規格 |
|---|---|
| 前端 SDK | TPDirect（`TPDirect.setupSDK(appId, appKey, env)`）；Apple Pay 以 `TPDirect.paymentRequestApi`，Google Pay 以 `TPDirect.googlePay` 取得 prime |
| Apple Pay | 在 TapPay Portal 設定 Apple Pay merchant ID 與憑證；網域驗證檔放 `public/.well-known/apple-developer-merchantid-domain-association`；`supportedNetworks: visa, mastercard, jcb, amex` |
| Google Pay | `gateway: "tappay"`、`gatewayMerchantId`；正式環境須通過 Google Pay 審核 |
| 付款 | `POST /tpc/payment/pay-by-prime`：`prime`、`partner_key`、`merchant_id`、`amount = amount_due_twd`、`currency: TWD`、`order_number = payment_no`、`details`（品項摘要）、`cardholder`（姓名、email）、`three_domain_secure: true`、`result_url.frontend_redirect_url`、`result_url.backend_notify_url`、`remember`（含訂閱品項時為 `true`，回傳 `card_secret.card_key`／`card_token` 存入 `payment_tokens`） |
| 續期扣款 | `POST /tpc/payment/pay-by-token`：`card_key`、`card_token`、`amount`、`order_number`；Apple Pay／Google Pay 取得的 token 是否可用於後續定期扣款須與 TapPay 確認（需求規格 9.3 #10） |
| 成功判斷 | 回應 `status = 0`；3DS 時回傳 `payment_url`，最終結果以 Record API 查詢 `record_status` 為準 |
| 查詢 | `POST /tpc/transaction/query`（filters.order_number） |
| 退款 | `POST /tpc/transaction/refund`（`rec_trade_id`、`amount`）；部分退款以 `amount` 指定 |
| 逾時 | 呼叫逾時 30 秒；逾時視為結果不明，維持 `PENDING` 交給 reconcile |
| 環境 | staging 使用 sandbox（`sandbox.tappaysdk.com`）、production 使用 `prod.tappaysdk.com` |

**付款方式選擇**（前端，FR-PMT-01）：

```text
platform = navigator.userAgentData?.platform ?? 由 userAgent 判斷
if platform 為 iOS／iPadOS（含 iPadOS 桌面模式：Macintosh + maxTouchPoints > 1）→ methods = [apple_pay]
else if platform 為 Android → methods = [google_pay]
else（電腦）→ methods = [apple_pay, google_pay]
可用性：apple_pay 以 ApplePaySession.canMakePaymentsWithActiveCard(merchantId)（TPDirect.paymentRequestApi.checkAvailability）；
        google_pay 以 TPDirect.googlePay 的 isReadyToPay
手機：methods 唯一一項不可用 → 顯示原因與設定說明，不改用另一種
電腦：只顯示可用者（Apple Pay 在上）；皆不可用 → 顯示兩者的設定說明
```

後端只接受與 `payments.method` 一致的 prime；方法與偵測結果不一致時仍以實際收到的 prime 為準（不信任前端偵測結果做任何安全判斷）。

以 `PaymentProvider` 介面包裝（`charge`、`chargeToken`、`query`、`refund`、`parseNotify`），未來更換或新增金流只需新增實作。

### 6.2 OIDC

| 項目 | Apple | Google |
|---|---|---|
| 授權端點 | `https://appleid.apple.com/auth/authorize` | `https://accounts.google.com/o/oauth2/v2/auth` |
| scope | `name email`（`response_mode=form_post`） | `openid email profile` |
| client 驗證 | client_secret 為以 Apple 私鑰簽的 JWT（6 個月內輪替） | client secret |
| 注意 | 名字只在第一次授權時提供，需當下保存 | `email_verified` 為 true 才視為已驗證 email |

以 Apple／Google 登入取得的已驗證 email 直接寫入 `users.email_verified_at`。

### 6.3 簡訊、Email、電子發票

以 `SmsProvider`、`MailProvider`、`InvoiceProvider` 介面包裝，廠商待定。發票：

- **每筆付款成功時開立**，金額為實付金額，CFC 折抵與優惠券列為折扣 → outbox `invoice.issue`；CFC 全額折抵（實付 0 元）不開立。載具支援手機條碼、自然人憑證、會員載具（CAFECA）、捐贈。
- 退款 → 作廢（同期）或折讓（跨期）。

### 6.4 物流

以 `LogisticsProvider` 介面包裝（`createShipment`、`query`、`cancel`、`parseCallback`、`cvsStoreMap`），廠商待定（宅配與超商取貨可為不同廠商）。

- 超商取貨：前端開啟廠商的門市選擇頁，回傳門市代號與名稱存入 `cvs_store`。
- 建立出貨單後，禮物卡即為「已提貨」（不可撤回）；出貨單建立失敗則維持 `claimed` 並通知收禮者重試。
- 退件或遺失：客服在後台重新出貨（新出貨單 `reship_of` 指向原單），運費由 CAFECA 吸收。

---

## 7. 可調參數（`settings` 預設值）

v2 **沒有消費或餘額額度參數**。

| key | 預設值 | 需求 |
|---|---|---|
| `points.expiry_months` | 12 | FR-PTS-06 |
| `points.reminder_days` | 7 | FR-PTS-06 |
| `points.restore_min_days` | 30 | FR-PMT-11 |
| `cashback.default_rate_bp` | [待營運設定]（各類別於 `cashback_rules` 覆寫） | FR-PTS-02 |
| `kyc.countries_enabled` | ["TW"] | FR-KYC-00 |
| `bookmark.text_max_chars` | 120 | FR-BMK-01 |
| `bookmark.missing_fallback` | 沿用前一天以前最近一張未曾發布的備用書籤；沒有則首頁顯示品牌插畫且不推薦商品 | FR-BMK-01 |
| `giftcard.card_arts` | 卡面插圖清單（id、名稱、SVG 檔） | FR-TKT-22 |
| `stepup.ttl_seconds` | 300 | FR-AUTH-07 |
| `checkout.quote_ttl_seconds` | 600 | FR-TKT-02 |
| `checkout.pending_payment_ttl_seconds` | 1,800 | FR-PMT-06 |
| `risk.payment_fail_lock` | 5 次 / 10 分鐘 → 鎖 30 分鐘 | FR-PMT-09 |
| `pickup.claim_fail_lock` | 5 次 → 鎖 15 分鐘 | FR-TKT-26 |
| `ticket.qr_step_seconds` | 30 | FR-TKT-04 |
| `card.price_twd` / `card.reissue_price_twd` | 1,200 / 600 | FR-PAY-02 |
| `subscription.grace_days` | 3 | FR-PMT-10 |
| `kyc.submit_limit` | 3 次 / 24 小時 | FR-KYC-05 |
| `support.auto_close_waiting_days` / `resolved_days` | 7 / 3 | FR-CHAT-15 |
| `chat.recall_seconds` / `chat.direct_retention_days` / `chat.support_retention_years` | 120 / 30 / 3 | FR-CHAT-03、08 |
| `call.ring_seconds` / `call.turn_credential_ttl_seconds` | 45 / 600 | FR-CHAT-13、11 |
| `audit.epoch_minutes` / `audit.epoch_delay_minutes` | 60 / 5（每小時 :05 截止前一小時） | FR-AUD-01 |
| `audit.full_audit_at` | 03:00 | FR-AUD-06 |
| `audit.anchor_alert_missed_epochs` | 2 | FR-AUD-04 |
| `audit.expiry_tolerance_hours` | 24 | 11.2 C9 |
| `audit.freeze_sla_business_days` | 2 | FR-AUD-18 |

---

## 8. 動態 QR 門票格式

**發行憑證**（伺服器簽發，裝置保存）：

```text
cred = CBOR {
  v: 1, tid: ticketId(16B), eid: eventId(16B), tt: ticketTypeId(16B),
  cv: credentialVer, pk: devicePubKey(33B, P-256 compressed),
  hn: holderNameMasked?  // 實名制，例如「王○明」
}
credSig = ECDSA-P256-SHA256(issuerKey, "CAFECA_TICKET_V2" ‖ cred)   // 64B，issuerKey 存於 HSM
```

**QR 內容**（每 30 秒重新產生）：

```text
step  = floor(unixTime / 30)
proof = ECDSA-P256-SHA256(deviceKey, "CAFECA_ENTRY" ‖ tid ‖ uint32(step))
qr    = "CF2:" + base45( CBOR [cred, credSig, step, proof] )
```

約 230 bytes，QR 版本約 10（ECC M），一般手機相機可穩定讀取。

**驗票 PWA 判斷順序**：前綴與格式 → `credSig` 以活動清單中的 `issuerPubKey` 驗證 → `|step − 本機 step| ≤ 1`（容許 ±30 秒時鐘誤差）→ `proof` 以 `cred.pk` 驗證 → `tid` 在清單中且 `cv` 等於清單版本 → 清單狀態為 `valid` → 本機未記錄入場 → 通過。

裝置金鑰以 WebCrypto `generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])` 產生（不可匯出），存在 IndexedDB。同一帳號的多張門票共用一把裝置金鑰。

**禮物卡現場自取**使用相同格式：`cred` 的 `tid` 為禮物卡 id、`eid` 為據點 id，另加 `k: 2`（種類：1 門票、2 禮物卡）；核銷 PWA 以據點清單驗證。

---

## 9. 非功能規格

| 項目 | 規格 | 對應 |
|---|---|---|
| 併發 | 同一會員的折抵、發放與扣回以點數帳戶列鎖序列化；鎖等待逾時 3 秒回 `503 retry`，前端以同一冪等鍵重試 | NFR-03、04 |
| 庫存 | 熱門活動開賣以條件式 UPDATE 防超賣；開賣前 10 分鐘預熱快取，排隊頁由 CDN 提供 | FR-TKT-02 |
| 效能預算 | 首頁 JS ≤ 170 KB（gzip）；TapPay SDK 只在結帳頁載入 | NFR-02 |
| 日誌遮罩 | 身分證字號、手機、email、姓名、prime、兌換碼一律遮罩後才寫日誌 | NFR-06 |
| 資料保存 | KYC 影像：審核完成後 90 天（法遵定案後調整）；KYC 欄位：帳號刪除後 5 年；帳務與發票：10 年；實名制門票持票人姓名（`event_tickets.holder_name`、`holder_name_masked`）：活動 `ends_at` 後 90 天由 `retention.purge` 清除 | NFR-06、11 |
| 測試 | 帳本模組 100% 分支覆蓋；以 property-based test 驗證不變式；TapPay 以 sandbox 跑端對端（成功、3DS、拒絕、逾時、重複通知） | NFR-03 |
| 上線檢查 | 延續 v0.x `npm run gate`：加入帳本不變式、TapPay 正式金鑰、Apple Pay 網域驗證、OIDC redirect URI 檢查 | — |

---

## 10. 每日點數日報與對帳

CFC 為免費回饋點數，不需履約保證（待法務確認，需求規格 9.3 #9）。截止於臺灣時間 24:00 的存證期上鏈後（約 00:05），以前一日 00:00–24:00 產生點數日報，存入 `points_daily_reports` 並通知財務；該期存證未上鏈時延後產生並告警。

```text
points_daily_reports
  report_date        date PK                    -- Asia/Taipei
  opening_cfc        bigint                     -- 前日期末未使用點數
  cashback_cfc       bigint                     -- 當日消費回饋
  promo_cfc          bigint                     -- 當日活動與贈點券
  mission_cfc        bigint                     -- 當日任務
  redeemed_cfc       bigint                     -- 當日折抵（扣除 release 與 redeem_restore 後的淨額）
  clawback_cfc       bigint                     -- 當日扣回
  expired_cfc        bigint                     -- 當日到期
  adjust_cfc         bigint                     -- 當日人工調整與更正
  closing_cfc        bigint                     -- 期末未使用點數（供會計估列回饋負債）
  expiring_30d_cfc   bigint                     -- 30 天內將到期的點數
  pickup_open_twd    bigint                     -- 期末已售出未提貨的禮物卡金額（新台幣，需求規格 9.3 #8）
  epoch_id           bigint                     -- 截止於 24:00 的存證期
  anchor_tx          text                       -- 該期上鏈交易
  frozen_delta_cfc   bigint                     -- 凍結帳號中未經稽核確認的點數差額（見 11.3）
  generated_at, approved_by NULL, approved_at NULL
```

**檢核**：`closing = opening + cashback + promo + mission − redeemed − clawback − expired ± adjust`，且 `closing = SUM(user:*:points) = 存證期 sumPoints + frozen_delta_cfc`；任一不成立即告警並標示報表為異常。

**付款對帳**（`GET /api/admin/v2/reports/settlement?date=`）：TapPay 撥款報表 ↔ `payments`（SUCCEEDED）與 `refunds`（succeeded）逐筆比對，差異列入工作台。

**管理 API**：`GET /api/admin/v2/reports/points?from=&to=`（列表）、`GET /api/admin/v2/reports/points/{date}.csv`（匯出）、`POST /api/admin/v2/reports/points/{date}/approve`（財務覆核）。

---

## 11. 帳號狀態稽核與鏈上存證

對應需求規格 4.9（FR-AUD-*）。取代 v0.x「稽核紀錄每日上鏈」的做法，改為**每小時**一個存證期（epoch），一次承諾帳本、帳號狀態與稽核紀錄。

### 11.1 資料模型

```text
audit_epochs
  id                     bigint PK              -- 1, 2, 3…（連續）
  cutoff_at              timestamptz            -- 本期截止時間（整點）
  prev_header_hash       bytea
  header                 jsonb                  -- 11.4 的完整欄位
  header_hash            bytea UNIQUE
  journal_count          int
  account_changed        int                    -- 本期稽核的帳號數
  account_failed         int                    -- 本期新凍結數
  status                 text                   -- building | built | anchoring | anchored | failed
  anchor_tx              text NULL
  anchor_block           bigint NULL
  anchored_at            timestamptz NULL

account_states                                  -- 每個帳號目前的葉節點（最近一次通過稽核的狀態）
  user_id                uuid PK
  account_ref            bytea UNIQUE           -- keccak256(audit_salt ‖ member_no)
  status                 smallint               -- 0 正常、1 凍結
  kyc_level              smallint
  points_cfc             bigint
  last_epoch_seq_ref     text                   -- 最後納入的分錄（epoch_id:epoch_seq）
  leaf_hash              bytea
  epoch_id               bigint                 -- 這個狀態寫入的存證期

account_state_history                           -- 每次變動保留一份，供產生歷史證明
  user_id, epoch_from, epoch_to NULL, 同 account_states 欄位

account_audits
  id                     uuid PK
  user_id                uuid
  epoch_id               bigint NULL            -- 完整稽核或重新稽核時可為 NULL
  kind                   text                   -- epoch | full | reaudit
  result                 text                   -- pass | warn | fail
  checks                 jsonb                  -- [{ id: "C1", result, expected, actual, refs }]
  code_version           text                   -- 稽核程式版本（git sha）
  at                     timestamptz

account_freezes
  id                     uuid PK
  user_id                uuid
  opened_by_audit_id     uuid
  failed_checks          text[]                 -- ["C5","C6"]
  status                 text                   -- 見 11.6
  support_case_id        uuid
  frozen_at, released_at NULL
  released_by_audit_id   uuid NULL
  root_cause             text NULL              -- data_error | rule_error | code_error | external（金流）
  resolution_note        text NULL

account_corrections
  id                     uuid PK
  freeze_id              uuid
  description            text
  actions                jsonb                  -- 更正分錄、補建／作廢業務紀錄的明細
  journal_ids            uuid[]                 -- 執行後產生的 correction 分錄
  initiated_by, approved_by NULL                -- 兩人不可相同
  status                 text                   -- draft | pending_approval | applied | rejected
```

### 11.2 稽核項目

每項檢查以「本期有異動的帳號」為範圍；完整稽核時對所有帳號執行。

| ID | 檢查 | 不符時 |
|---|---|---|
| C1 | `ledger_accounts.balance` 快取 = 該帳戶所有分錄加總 | **fail** |
| C2 | 帳本餘額 = 有效點數批次 `remaining` 加總；每個批次 `0 ≤ remaining ≤ original` | **fail** |
| C3 | 餘額不為負 | **fail** |
| C4 | 本期觸及該帳號的每一筆 journal 借貸平衡（失敗時該 journal 觸及的**所有**帳號都判 fail） | **fail** |
| C5 | 連續性：`account_states` 的上期餘額 ＋ 本期分錄 = 本期餘額；`account_states.leaf_hash` 等於以其欄位重算的值，且等於上期存證樹中的葉節點 | **fail** |
| C6 | 每筆發放有有效來源：回饋 → 對應 `payments.status = SUCCEEDED`（或 `PARTIALLY_REFUNDED`），金額 = 4.1 公式；贈點 → 有效優惠券領取或已核准批次發放；任務 → 任務完成紀錄且同一任務只發一次；`redeem_restore`／`release` → 對應退款或取消的訂單 | **fail** |
| C7 | 每筆扣除有有效去向：`redeem` → 訂單的 `points_used_cfc` 與 `lots_used` 一致；`clawback` → 對應退款單；`expire` → 批次已到期；更正 → 已核准 | **fail** |
| C8 | 人工調整與更正分錄都有兩位不同人員的核准紀錄 | **fail** |
| C9 | 已到期的點數批次仍有剩餘，且超過 `audit.expiry_tolerance_hours` | warn |
| C10 | 付款成功超過 1 小時仍未發放回饋（且帳號未凍結） | warn |
| C11 | 付款 `PENDING` 超過 24 小時 | warn |

禮物卡另做檢查：每張提貨前（`active`、`claimed`、`pickup_ready`）的禮物卡都對應一筆 `completed` 且未退款的訂單品項；不符時告警並暫停該禮物卡（避免錯誤交付）。

### 11.3 存證期流程

`audit.epoch` 工作每小時 :05 執行，截止時間 `cutoff = 本小時 00 分`：

1. **指派分錄**：`UPDATE ledger_journals SET epoch_id = $e, epoch_seq = … WHERE epoch_id IS NULL AND created_at < $cutoff`（依 `created_at, id` 排序編號）。尚未提交的交易會在下一期被納入，不會遺漏。
2. **稽核**：找出本期分錄觸及的會員，逐一執行 C1–C11（同一資料庫快照，`REPEATABLE READ`）。
3. **凍結**：`fail` 的帳號立即建立 `account_freezes`、設定 `users.freeze_id`、在客服對話發送說明並建立高優先客服案件、送出通知（FR-AUD-15）。
4. **更新葉節點**：
   - 通過（含 warn）：以本期餘額更新 `account_states` 並寫入歷史。
   - 不通過：`account_states` **保留上一次通過稽核的餘額**，只把 `status` 改為凍結；本期總額與帳本的差額記入 `frozenDeltaPoints`。
5. **建樹**：以所有 `account_states` 建立 Merkle 加總樹（11.4），以本期分錄建立分錄樹。
6. **組 header 並上鏈**（11.5），成功後 `status = anchored`。上鏈失敗依指數退避重試；後續期別可以先建好，但必須依序上鏈。

完整稽核（每日 03:00）只執行第 2、3 步，對所有帳號；不建立新的存證期。

### 11.4 承諾格式

所有雜湊為 `keccak256`，編碼為 Solidity `abi.encode`，以便鏈上與瀏覽器都能驗證。

**帳號葉節點**

```text
accountRef = keccak256(abi.encode(auditSalt /*bytes32*/, memberNo /*string*/))
leaf       = keccak256(abi.encode(
               "CAFECA_ACCT_V2", accountRef, uint8 status, uint8 kycLevel,
               uint64 points, uint64 epochId))
```

`auditSalt` 只會在證明檔中提供給會員本人，其他人無法從鏈上資料或別人的證明反推帳號。

**Merkle 加總樹**（每個節點同時承諾雜湊與點數總和，證明會員的點數確實被算進公告總額）

```text
node      = (hash, sumPoints)
leafNode  = (leaf, points)
parent    = (keccak256(abi.encode(L.hash, L.sumPoints, R.hash, R.sumPoints)),
             L.sumPoints + R.sumPoints)
```

葉節點依 `accountRef` 排序；數量不是 2 的次方時以 `(0x0, 0)` 補齊。根節點的總和即為 `sumPoints`。

**分錄樹**：葉節點 `keccak256(abi.encode("CAFECA_JRNL_V1", epochId, epochSeq, journalId, type, keccak256(entries)))`，一般二元 Merkle 樹（排序後的雙節點雜湊）。

**Header**

```text
header = {
  version: 1, epochId, cutoffAt, prevHeaderHash,
  stateRoot, sumPoints, accountCount, frozenCount,
  frozenDeltaPoints,
  pickupOutstandingTwd,
  journalRoot, journalCount,
  auditHead, auditCount,
  codeVersion
}
headerHash = keccak256(abi.encode("CAFECA_EPOCH_V2", ...依上列順序))
```

### 11.5 鏈上合約 `CafecaEpochAnchor`

> **通用合約** `CafecaAnchor`（`contracts/src/anchor/CafecaAnchor.sol`，見 11.9）以 `seqType = "epoch"` 將存證期上鏈，本節欄位改放在 header 的 `meta`。目前連線至 BorgChain 測試網（chain ID 28222）。Boltchain 上的存證不遷移。

新增合約，取代 v0.x `AuditAnchor`（舊合約保留供查詢歷史，不再寫入）。

```solidity
contract CafecaEpochAnchor {
    uint64  public lastEpoch;
    uint64  public lastAuditCount;
    mapping(uint64 => bytes32) public headerHashOf;

    event EpochAnchored(
        uint64 indexed epoch, bytes32 headerHash, bytes32 prevHeaderHash,
        bytes32 stateRoot, bytes32 journalRoot, bytes32 auditHead, uint64 auditCount,
        uint128 sumPoints, uint128 pickupOutstandingTwd,
        uint64 cutoffAt
    );

    /// 只有登記的 anchorer（HSM 金鑰）可呼叫；owner 為 CafecaMultisig
    function anchorEpoch(
        uint64 epoch, bytes32 prevHeaderHash, bytes32 headerHash,
        bytes32 stateRoot, bytes32 journalRoot, bytes32 auditHead, uint64 auditCount,
        uint128 sumPoints, uint128 pickupOutstandingTwd, uint64 cutoffAt
    ) external;
    // require: epoch == lastEpoch + 1
    // require: prevHeaderHash == headerHashOf[lastEpoch]（第一期為 0x0）
    // require: auditCount >= lastAuditCount
}
```

- 合約不驗證 header 內容與 `headerHash` 的對應（鏈上計算成本高）；驗證者以事件中的欄位與鏈下 header 自行比對。
- anchorer 金鑰沿用 v0.x PKCS#11 HSM；owner 與 anchorer 變更走 CafecaMultisig。
- 每月約 720 筆交易，gas 由平台支付。

### 11.6 凍結狀態機與執行

```mermaid
stateDiagram-v2
  [*] --> frozen: 稽核 fail
  frozen --> correcting: 財務提交修正（pending_approval）
  correcting --> frozen: 修正被退回
  correcting --> reauditing: 另一人核准並套用
  frozen --> reauditing: 規則／程式修正後要求重新稽核
  reauditing --> released: 重新稽核 pass 或 warn
  reauditing --> frozen: 重新稽核仍 fail
  released --> [*]
```

- **沒有手動解凍**：唯一進入 `released` 的轉移是 `account_audits.kind = reaudit` 且 `result ≠ fail`。
- 重新稽核以**目前的帳本完整重算**（不只本期），並檢查自上次通過狀態以來的所有分錄；通過後 `account_states` 更新為目前餘額，下一期存證即恢復正常葉節點。
- 更正分錄型別為 `correction`，使用帳戶 `adj:correction`，仍須借貸平衡；冪等鍵 `correction:{id}:{n}`。
- 解凍後清除 `users.freeze_id`、通知會員、在客服對話加上系統訊息。

**限制執行點**：

| 位置 | 規則 |
|---|---|
| 點數 `redeem()`、會員發起的發放（贈點券領取） | `users.freeze_id IS NOT NULL` → `account_frozen` |
| 系統發起的消費回饋 | 寫入 `pending_cashback`，解凍後由 `points.release_frozen` 補發（FR-AUD-13） |
| 報價與下單 | 凍結中 `points` 一律視為 0（只能全額以 Apple Pay／Google Pay 付款），不回錯誤 |
| API 中介層 | `/orders/*/refund`、`/pickup-vouchers/*/revoke`、`/coupons/claim`、`DELETE /me/login-methods/*`、OIDC `intent=link`、Passkey `intent=register`、`/onchain/enable` → `account_frozen` |
| 訂閱續期 | 照常以 token 扣款，但不折抵 CFC（FR-AUD-14） |
| 驗票、禮物卡領取與提貨 | 不受影響（FR-AUD-12） |

### 11.7 API

**會員**

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/v2/audit/status` | `{ frozen, since?, allowed: [...], blocked: [...], supportTicketId? }` |
| GET | `/api/v2/audit/proof?epoch=latest` | 證明檔（下方格式）；凍結中的帳號回傳其凍結葉節點的證明 |

**公開（不需登入）**

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/public/v2/audit/epochs?cursor=` | 存證期列表：期別、截止時間、header、鏈上交易 |
| GET | `/api/public/v2/audit/epochs/{id}` | 單期 header 與上鏈資訊 |
| — | `/verify` | 驗證頁：上傳或貼上證明檔，以公開 RPC 讀取 `EpochAnchored` 事件並在瀏覽器內驗證 |

**管理**（`/api/admin/v2/audit`）

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/epochs`、`/epochs/{id}` | 存證期狀態、失敗重試 |
| GET | `/freezes?status=` | 凍結清單（含 SLA 剩餘時間） |
| GET | `/freezes/{id}` | 失敗檢查明細、相關分錄與業務紀錄 |
| POST | `/freezes/{id}/corrections` | 發起修正（財務） |
| POST | `/corrections/{id}/approve` / `reject` | 核准或退回（不可為發起人） |
| POST | `/accounts/{userId}/reaudit` | 要求重新稽核（規則或程式修正後），須填原因 |
| GET | `/accounts/{userId}/audits` | 稽核歷史 |

### 11.8 證明檔格式

```json
{
  "version": 1,
  "chainId": 28222,
  "anchorContract": "0x…",
  "epoch": { "id": 10421, "cutoffAt": "2026-11-10T08:00:00Z", "headerHash": "0x…", "anchorTx": "0x…" },
  "header": { "stateRoot": "0x…", "sumPoints": "3456789", "...": "…" },
  "account": {
    "memberNo": "M10002345",
    "auditSalt": "0x…",
    "status": 0, "kycLevel": 1,
    "points": "1080", "epochId": 10421
  },
  "path": [
    { "side": "right", "hash": "0x…", "sumPoints": "880" },
    { "side": "left",  "hash": "0x…", "sumPoints": "15320" }
  ]
}
```

**驗證步驟**：重算 `accountRef` 與 `leaf` → 沿 `path` 重算到根，得到 `(stateRoot, sumPoints)` → 以 `epoch.anchorTx` 讀取 `EpochAnchored` 事件，比對 `epoch`、`stateRoot`、`sumPoints` 與 `headerHash` → 全部相符即通過。驗證程式以 TypeScript 撰寫、只依賴 viem，開源於 `app/sdk/cafeca-audit-verify.ts`。

### 11.9 區塊鏈轉接層與上鏈佇列（2026-12-07）

**網路設定**：`deployments/networks.json`，以 `CAFECA_NETWORK` 選擇（預設 `borgchain`；開發與 CI 可用 `local`＝本機 Anvil 31337）。

**環境與部署位址**由 `CAFECA_ENV`（development、staging、production）區分。每個環境各自部署合約、使用各自的金鑰。部署結果寫在 `deployments/<network>.<env>.json`，**不進 git**。在 [管理後台](caloud.md#管理後台設定合約地址) 驗證並套用地址，尚未儲存過後台版本才讀取 `CAFECA_DEPLOYMENT`（JSON）。伺服器由根 layout 將公開地址注入瀏覽器（`window.__CAFECA_DEPLOYMENT__`）。

| 項目 | 值 |
|---|---|
| chain ID | 28222 |
| Caloud 伺服器 JSON-RPC | 專案內網 `http://borg-node:8555`。節點失聯或落後時暫停鏈上操作 |
| 用戶端 JSON-RPC | 同源 `/api/rpc` 僅允許查詢。以 `/api/rpc/health` 確認同步和可查歷史範圍 |
| 瀏覽器 | `https://borg-explorer.caloud.tw`（`/borg`、`/borg/drone/<地址>`） |
| 原生代幣 | nanite（18 位小數） |

**合約 `CafecaAnchor`**：

```solidity
function anchor(bytes32 seqType, uint64 seqId, bytes32 root, bytes32 prevHeaderHash, bytes meta) returns (bytes32 headerHash);
// require: seqId == heads[seqType].seqId + 1；prevHeaderHash == heads[seqType].headerHash；root != 0
function checkpoint(bytes32 seqType, uint64 seqId, bytes32 headerHash, bytes32 historyRoot, bytes meta); // 換鏈：序列尚未開始時接續
function backfill(bytes32 seqType, uint64 seqId, bytes32 root, bytes32 prevHeaderHash, bytes meta) returns (bytes32); // 補 checkpoint 之前的歷史
headerHash = keccak256(abi.encode(keccak256("CAFECA_ANCHOR_HEADER_V1"), seqType, seqId, root, prevHeaderHash, keccak256(meta)))
```

- `seqType = keccak256(序列名稱)`：`epoch`（資產）、`evidence`（資料證明）、`audit`（稽核紀錄）。各環境（development、staging、production）部署各自的 `CafecaAnchor`，所以序列名稱不需要環境前綴。
- headerHash **不含 chainId**：同一份歷史在任何鏈上的 header 雜湊相同。
- owner 為部署者（之後移交 CafecaMultisig，兩段式）；operator 為上鏈金鑰 `ANCHOR_PRIVATE_KEY`。

**伺服器**（`app/src/server/anchor/`）：

| 檔案 | 內容 |
|---|---|
| `chain-adapter.ts` | `ChainAdapter` 介面：`health`、`head(seqType)`、`submit`、`receipt`、`txUrl` |
| `evm-adapter.ts` | EVM 實作（BorgChain） |
| `header.ts` | 鏈下 header 計算（與合約一致，有對照測試） |
| `outbox.ts` | `enqueueAnchor`、`processOutbox`、`anchorStatus` |
| `worker.ts` | 每分鐘處理佇列、同步金鑰目錄 |

**上鏈佇列**（`anchorOutbox`；正式版為 `anchor_outbox` 資料表）：`{ id, seqType, seqId, root, meta, prevHeaderHash, headerHash, attempts, nextAttemptAt, lastError, pendingTx }`。完成後移到 `anchorRecords`（`anchor_records`：同一筆可有多條鏈）。

處理規則：

1. 每個序列只處理最前面一筆，確保順序。
2. 送出前檢查鏈健康與合約進度：鏈上已有該筆且 header 相符 → 視為完成；不連續或 header 不符 → 停住並告警，需人工確認。
3. 失敗以指數退避重試（30 秒起、上限 1 小時）；送出 2 分鐘仍未確認即重送（合約拒絕重複序號，不會重複上鏈）。
4. `anchorStatus.health`：`ok`、`delayed`（最久等待 ≥ 1 小時）、`warn`（≥ 6 小時）、`critical`（≥ 24 小時）、`not-configured`。延遲**不影響**任何帳號狀態。

**換鏈流程**：新增一個 `ChainAdapter` 實作 → 新鏈部署 `CafecaAnchor` → 依序重新上傳歷史（或 `checkpoint` 接續後 `backfill`）→ 期間新工作雙寫兩條鏈 → 新鏈追上後舊鏈停止寫入。既有收據以 CAFECA 簽章＋舊鏈 anchor 仍可驗證，可另行取得補上新鏈 anchor 的版本。

### 11.10 鏈下 Passkey 驗證（身分與區塊鏈脫鉤）

- **金鑰目錄**（`keyDirectory`；正式版為 `passkeys` 資料表）：帳戶 → keyId → `{ qx, qy, rpIdHash, keyClass, addedAt, syncedAt }`。
- **驗證**（`app/src/server/passkey-auth/`）：解開 ERC-1271 簽章（validator ‖ `abi.encode(SignatureData)`），以目錄中的公鑰執行與合約 `WebAuthnLib.verify` 相同的檢查：rpIdHash、UP＋UV 旗標、無 AT 旗標、`"type":"webauthn.get"`、`"challenge":"<base64url(hash)>"`、low-s、P-256 簽章。登入、條款同意、資料調閱同意都改用此驗證。
- **同步**：背景每分鐘依索引的 `KeyAdded`、`KeyRemoved`、`KeysWiped`、`RecoveryExecuted` 事件更新目錄；目錄沒有的金鑰（剛新增的裝置）才嘗試向鏈補讀，鏈不可用時回 503「這個裝置是新加入的，暫時無法確認」，其他已登記的裝置照常登入。
- **邊界**：`src/app/api/auth/**`、`server/session.ts`、`server/login.ts`、`server/passkey-auth/**`（`key-sync.ts` 除外）不得引用 `server/chain` 或 `server/anchor`（ESLint `no-restricted-imports`）。
