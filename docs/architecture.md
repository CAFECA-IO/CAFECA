# CAFECA 服務重新設計：系統架構

> 此為早期架構草案。現行機構登入、實名合約與 BORG 主人識別以[身分服務](identity-services.md)及[實作驗收](identity-implementation.md)為準。
| 項目 | 內容 |
|---|---|
| 版本 | v2.0 草案（2026-11-10；2026-12-07 改用 BorgChain、身分與區塊鏈脫鉤、部署於 Caloud） |
| 相關文件 | [需求規格](requirements.md)、[系統規格](system-spec.md)、[Design System](design-system.md) |

本文件說明 v2 由哪些元件組成、元件之間如何互動，以及主要的技術決策與理由。資料表、API 與狀態機的細節寫在[系統規格](system-spec.md)。

---

## 1. 架構原則

1. **中心化帳務、去中心化身分（選用）**。點數、訂單、票券的正確性靠一個交易一致的資料庫保證；鏈上只放「需要第三方不必信任 CAFECA 就能驗證」的東西：實名證明與稽核雜湊。
2. **模組化單體優先**。一個 TypeScript 程式碼庫、一個部署單位，內部以領域模組切開、模組之間只透過公開介面呼叫。等某個模組真的需要獨立擴充時再拆出去。
3. **帳本是唯一真相**。餘額是帳本分錄的彙總，可以隨時重算；任何點數異動都必須經過帳本模組。
4. **外部呼叫一律冪等、可重試、可對帳**。金流、發票、簡訊都可能逾時或重送，系統以冪等鍵、交易寄件匣（outbox）與每日對帳處理。
5. **卡號不進 CAFECA**。Apple Pay／Google Pay 的付款憑證只在瀏覽器與 TapPay 之間傳遞，後端只拿到一次性的 prime。
6. **可被外部驗證的帳務**。每小時把帳號狀態、帳本與稽核紀錄的承諾寫上鏈；帳號狀態稽核不通過就凍結，直到修正並重新稽核通過，系統不提供繞過的途徑。

---

## 2. 系統脈絡

```mermaid
flowchart LR
  member([會員<br/>Web / PWA])
  staff([驗票／核銷人員<br/>驗票 PWA])
  ops([營運／客服／財務<br/>管理後台])
  rp([第三方網站<br/>Sign in with CAFECA])

  subgraph CAFECA
    sys[CAFECA v2 平台]
  end

  apple[Apple<br/>Sign in / Apple Pay]
  google[Google<br/>Sign in / Google Pay]
  tappay[TapPay 金流]
  sms[簡訊服務商]
  mail[Email 服務]
  inv[電子發票加值中心]
  logi[物流服務商<br/>宅配・超商取貨]
  chain[(BorgChain)]

  member --> sys
  staff --> sys
  ops --> sys
  rp -. 公開 RPC 驗證 .-> chain
  sys <--> apple
  sys <--> google
  member -- 付款憑證 --> tappay
  sys <--> tappay
  sys --> sms
  sys --> mail
  sys <--> inv
  sys <--> logi
  sys <--> chain
```

| 外部系統 | 用途 | 介接方式 |
|---|---|---|
| Apple | Sign in with Apple（OIDC）、Apple Pay on the Web | OIDC；Apple Pay 透過 TapPay SDK，網域驗證檔放在 `/.well-known/apple-developer-merchantid-domain-association` |
| Google | Sign in with Google（OIDC）、Google Pay | OIDC；Google Pay API 以 `gateway: "tappay"` 取得付款憑證 |
| TapPay | 訂單付款、訂閱定期扣款、查詢、退款 | 前端 TPDirect SDK 取得 prime；後端呼叫 Pay by Prime（首次訂閱帶 `remember: true` 取得卡片 token）、Pay by Card Token（續期）、Record、Refund API；接收 backend notify |
| 簡訊服務商 | L1 手機門號驗證 | HTTPS API（廠商待定，介面抽象化） |
| Email 服務 | 驗證信、收據、通知 | HTTPS API（如 Amazon SES） |
| 電子發票加值中心 | 開立、作廢、折讓電子發票 | HTTPS API（廠商待定，介面抽象化） |
| 物流服務商 | 禮物卡物流配送：宅配、超商取貨（含門市選擇）、出貨單與配送狀態 | HTTPS API ＋狀態回呼（廠商待定，以 `LogisticsProvider` 介面抽象化） |
| BorgChain（測試網，chain ID 28222） | 承載資產存證（點數 epoch、禮物卡未兌付總額）、資料證明（存證、簽署雜湊批次）和稽核紀錄。**不承載身分** | 由 `ChainAdapter` 與上鏈佇列透過自有節點 `http://borg-node:8555` 寫入 `CafecaAnchor`。瀏覽器透過本站 `/api/rpc` 唯讀查詢。手續費以 nanite 支付 |

---

## 3. 元件

```mermaid
flowchart TB
  subgraph Clients[用戶端]
    web[會員 Web / PWA<br/>Next.js]
    scan[驗票 PWA]
    admin[管理後台]
  end

  edge[CDN / WAF]

  subgraph App[應用層：cafeca-app（Next.js 16，Node 24）]
    bff[Route Handlers / Server Actions<br/>會員 API・管理 API・Webhook]
    subgraph Modules[領域模組]
      auth[identity<br/>帳號與登入]
      kyc[kyc]
      ledger[ledger<br/>點數帳本]
      pay[payments<br/>付款・定期扣款・退款]
      pts[points<br/>回饋點數]
      cat[catalog<br/>商品・活動・訂閱方案]
      order[orders<br/>結帳・訂單]
      tkt[tickets<br/>免費索票・兌換券]
      cpn[coupons]
      pv[pickup<br/>禮物卡・出貨]
      sub[subscriptions]
      chat[chat<br/>聊天・通話・客服案件]
      ntf[notifications]
      inv2[invoicing]
      onchain[onchain<br/>鏈上身分層]
      audit[audit]
    end
  end

  worker[cafeca-worker<br/>同程式碼庫・背景工作]
  rt[cafeca-realtime<br/>WebSocket：聊天與通話信令]
  turn[TURN / STUN<br/>coturn]

  subgraph Data[資料層]
    pg[(PostgreSQL 17<br/>主庫＋唯讀副本)]
    redis[(Redis<br/>Session・限流・庫存保留)]
    obj[(物件儲存<br/>KYC 影像・附件・加密)]
    kms[KMS / HSM<br/>資料加密金鑰・簽章金鑰]
  end

  web & scan & admin --> edge --> bff
  web & admin <-. WebSocket .-> rt
  rt --> redis
  web <-. 媒體（點對點或轉送） .-> turn
  bff --> Modules
  Modules --> pg & redis & obj
  worker --> pg & redis & obj
  Modules -. 加解密／簽章 .-> kms
  worker -. 外部呼叫 .-> ext[TapPay・簡訊・Email・發票・物流・BorgChain]
  pay -. 同步付款 .-> ext
```

### 3.1 用戶端

| 用戶端 | 技術 | 說明 |
|---|---|---|
| 會員 Web／PWA | Next.js 16 App Router、React 19、Tailwind CSS 4 | 可安裝為 PWA；Service Worker 快取靜態資源與票券錢包，讓入場 QR code 離線可用 |
| 驗票 PWA | 同一程式碼庫的 `/check-in` 路由 | 活動驗票與提貨據點核銷共用；相機掃描（沿用 jsQR）、IndexedDB 存放活動或據點清單與離線紀錄 |
| 管理後台 | 同一程式碼庫的 `/admin` 路由，部署在獨立子網域 | 只對公司 IP／零信任代理開放；人員以 Google Workspace＋Passkey 登入 |

### 3.2 應用層

一個 Next.js 應用（`cafeca-app`）同時提供頁面與 API，另以同一份程式碼啟動 `cafeca-worker` 執行背景工作。

- **Route Handlers** 提供 REST 風格的 JSON API（`/api/v2/**`），供 PWA 與驗票 PWA 使用；**Server Actions** 只用在管理後台表單。
- **領域模組**放在 `src/modules/<name>/`，每個模組有 `service.ts`（公開介面）、`repo.ts`（資料存取）、`schema.ts`（Zod 驗證）。跨模組只能呼叫對方的 `service.ts`，以 ESLint 規則限制。
- **資料庫交易邊界**由呼叫端的應用服務決定，例如「結帳」在一個交易內完成：扣點分錄、建立訂單、扣庫存、核銷優惠券、寫入 outbox。

### 3.3 背景工作（worker）

以 PostgreSQL 為佇列（pg-boss），讓「寫入業務資料」與「排入工作」在同一個資料庫交易中完成（transactional outbox）。

| 工作 | 觸發 | 說明 |
|---|---|---|
| `payment.reconcile` | 付款卡在 `PENDING` 超過 60 秒；每 5 分鐘掃描 | 呼叫 TapPay Record API 確認結果並推進狀態 |
| `payment.daily_settlement` | 每日 03:00 | 比對 TapPay 撥款報表與付款、退款紀錄 |
| `audit.epoch` | 每小時 :05 | 截止前一小時：指派分錄到存證期、稽核本期有異動的帳號、不通過即凍結、建立帳號狀態加總樹與分錄樹、上鏈（CafecaEpochAnchor）；00:05 那一期完成後產生前一日點數日報 |
| `audit.full` | 每日 03:00 | 對所有帳號執行完整稽核（同樣不通過即凍結）；檢查全帳本借貸平衡 |
| `audit.reaudit` | 修正核准或要求重新稽核時 | 以目前帳本完整重算該帳號，通過即解凍 |
| `bookmark.publish` | 每日 00:00 | 發布當日書籤、清除前一天書籤的 CDN 快取；當日未排程時告警並套用備用書籤 |
| `points.expire` | 每日 00:05 | 到期點數批次沖銷；7 天後到期者寄送提醒 |
| `points.release_frozen` | 解凍時 | 補發凍結期間暫存的消費回饋 |
| `subscription.renew` | 每小時 | 到期訂閱：先以 CFC 折抵（會員可關閉），餘額以 TapPay 卡片 token 扣款；失敗進入寬限期並通知 |
| `wallet.expire_items` | 每日 00:10 | 兌換券到期、優惠券到期、逾時報價與庫存保留釋放 |
| `pickup.deliver` | 指定寄送時間 | 寄送禮物卡領取連結 email |
| `logistics.ship` | outbox | 收禮者選擇物流配送後建立物流單，失敗重試 |
| `logistics.sync` | 物流回呼；每 30 分鐘補查 | 同步出貨、配達、退件狀態；配達後禮物卡轉為已送達 |
| `notify.*` | outbox | 寄送 email、Web Push、站內通知 |
| `invoice.issue` | outbox | 開立／作廢電子發票，失敗重試 |
| `kyc.process` | 提交 KYC | OCR、人臉比對、活體判斷（沿用 v0.x `kyc-pipeline`） |
| `retention.purge` | 每日 | 依保存期限清除 KYC 影像、實名制票券個資 |

### 3.3b 即時通訊（聊天與通話）

| 元件 | 說明 |
|---|---|
| `cafeca-realtime` | 獨立的 Node WebSocket 服務（同程式碼庫），以 session cookie 驗證；透過 Redis pub/sub 在多個實例間分送 `message.*`、`typing`、`call.*` 與 WebRTC 信令。訊息寫入仍走 `cafeca-app` 的 HTTP API（交易與權限檢查集中一處），寫入後由 outbox 發布到 Redis |
| 端對端加密 | 會員間對話沿用 v0.x `chat-crypto`：每台裝置有身分金鑰與 prekeys，傳送端為每個收件裝置各加密一份；伺服器只存密文，收取後刪除。客服對話不加密（FR-CHAT-05），以 KMS 做靜態加密 |
| 通話 | WebRTC 一對一；信令經 `cafeca-realtime` 轉送；ICE 先試點對點，失敗時經 TURN（coturn，部署於台灣區域，TURN 憑證為 10 分鐘短效 HMAC）。媒體為 DTLS-SRTP，TURN 只轉送密文 |
| 推播 | 離線時以 Web Push（VAPID）通知新訊息與來電 |

### 3.4 資料層

| 儲存 | 用途 | 備註 |
|---|---|---|
| PostgreSQL 17 | 所有業務資料、帳本、佇列 | 取代 v0.x 的 `data/store.json`；主庫＋同步副本，PITR 保留 35 天 |
| Redis | Session、限流計數、WebAuthn challenge、庫存保留 | 資料遺失可接受（Session 失效即重新登入；庫存保留同時記錄在 PostgreSQL） |
| 物件儲存（S3 相容） | KYC 影像、聊天附件（會員間為加密後檔案）、活動圖片 | KYC 與附件以 KMS 信封加密，桶不公開，以短效簽名網址存取 |
| KMS／HSM | 欄位加密金鑰、票券發行簽章金鑰、鏈上平台金鑰 | 鏈上金鑰沿用 v0.x PKCS#11 HSM 方案 |

---

## 4. 關鍵流程

### 4.1 登入（Sign in with Apple／Google）

```mermaid
sequenceDiagram
  participant U as 瀏覽器
  participant A as cafeca-app
  participant P as Apple / Google
  U->>A: GET /auth/oidc/apple/start
  A->>A: 產生 state、nonce、PKCE，存 Redis（10 分鐘）
  A-->>U: 302 至 Apple 授權頁
  U->>P: 使用者同意
  P-->>U: 302 / form_post 回 /auth/oidc/apple/callback（code, state）
  U->>A: callback
  A->>P: code + PKCE verifier 換 id_token
  A->>A: 驗證 id_token 簽章、iss、aud、nonce、exp
  A->>A: 以 (provider, sub) 找帳號；沒有則建立
  A-->>U: Set-Cookie session；導向首頁（新帳號則先到條款頁）
```

Passkey 登入沿用 v0.x 的 WebAuthn 實作，但驗證後只建立 session，不再要求鏈上帳戶。

### 4.2 結帳與 Apple Pay／Google Pay 付款

```mermaid
sequenceDiagram
  participant U as 瀏覽器
  participant A as cafeca-app
  participant DB as PostgreSQL
  participant T as TapPay
  participant W as worker
  U->>A: POST /api/v2/checkout/quote（品項、優惠券、CFC 折抵）
  A->>DB: 檢查庫存與限購、優惠券、實名限制；保留庫存 10 分鐘
  A-->>U: quoteId、小計、優惠、可折抵 CFC、應付金額、預計回饋
  U->>A: POST /api/v2/orders（quoteId、Idempotency-Key）
  A->>DB: BEGIN → 鎖定會員點數列 → 依到期日消耗點數批次（redeem 分錄）→ 建立訂單 = PENDING_PAYMENT → COMMIT
  alt 應付 = 0（CFC 全額折抵）
    A->>DB: 訂單完成、履約（票券／禮物卡／訂閱…）
    A-->>U: 完成
  else 應付 > 0
    A-->>U: orderId、應付金額
    U->>U: TPDirect：Apple Pay / Google Pay（Face ID／指紋）
    U->>T: 付款憑證
    T-->>U: prime
    U->>A: POST /api/v2/orders/{id}/pay（prime）
    A->>T: Pay by Prime（order_number = 付款編號、amount = 應付、3DS、notify URL）
    alt 成功
      T-->>A: rec_trade_id、卡片末四碼
      A->>DB: 單一交易：payment = SUCCEEDED、訂單完成、履約、回饋入帳、outbox（收據、發票）
      A-->>U: 完成與本筆回饋
    else 需要 3DS
      A-->>U: 導向 payment_url → 驗證後導回
      T->>A: backend notify → A 以 Record API 查詢確認（冪等）
    else 失敗
      A->>DB: 訂單取消、退回折抵點數（release 分錄）、釋放庫存
    else 逾時／網路錯誤
      A-->>U: 處理中
      W->>T: Record API 查詢（指數退避，最長 24 小時）
    end
  end
```

設計重點：

- **先保留點數、再扣款**：CFC 折抵在建立訂單時就寫入分錄並消耗批次，付款失敗或逾時取消時以 `release` 分錄退回；這樣同一批點數不會被兩筆訂單同時使用。
- **訂單完成只發生一次**：付款狀態轉移、訂單完成、履約與回饋分錄在同一個資料庫交易內，以 `payment:{id}:succeeded` 為冪等鍵。
- **TapPay 通知不附簽章**，只當作「去查詢」的訊號；最終狀態以後端主動呼叫 Record API 為準，並限制通知來源 IP。
- **金額以後端為準**：前端只傳 prime，金額、付款編號都由後端依訂單帶入。
- **訂閱續期**：首次訂閱付款時帶 `remember: true` 取得卡片 token（Apple Pay／Google Pay 對應的 TapPay token），續期由 worker 以 Pay by Card Token 扣款；此作法需與 TapPay 確認（需求規格 9.3 #10）。

### 4.3 回饋點數

- **發放**：付款成功的同一交易內，依商品類別的回饋比例 × 實付金額（無條件捨去）寫入 `cashback` 分錄，建立 12 個月到期的點數批次。
- **扣回**：退款時依退款比例寫 `clawback` 分錄；點數不足時，差額從退款金額扣除並記錄在退款單上。
- **活動與任務**：贈點券、營運發放與任務完成（完成實名驗證、新增第二種登入方式等）各自以來源帳戶區分，便於行銷成本分析。

### 4.4 動態 QR 門票與離線驗票

活動只提供**免費索票**：`POST /events/{id}/reservations` 在單一交易內以條件式 UPDATE 扣名額並發行票券（額滿則加入候補），不經結帳、付款與點數。

```mermaid
sequenceDiagram
  participant D as 會員裝置
  participant A as cafeca-app
  participant S as 驗票 PWA
  D->>D: WebCrypto 產生不可匯出的 P-256 金鑰（存 IndexedDB）
  D->>A: 綁定票券裝置公鑰
  A-->>D: 發行憑證 = 發行金鑰簽署（ticketId, eventId, 裝置公鑰, 票種, 實名遮罩）
  Note over S: 活動前下載活動清單：發行公鑰、票券狀態、撤銷清單
  loop 每 30 秒
    D->>D: QR = 發行憑證 + 時間片 + 裝置私鑰簽章(時間片)
  end
  S->>S: 驗發行簽章 → 驗裝置簽章 → 時間片 ±1 → 不在撤銷清單 → 本機未入場
  S->>S: 記錄入場（離線暫存）
  S->>A: 連線後同步入場紀錄；伺服器偵測重複入場
```

- 截圖無效，因為時間片每 30 秒改變，且簽章需要裝置私鑰。
- 換裝置時重新綁定公鑰，舊憑證進入撤銷清單；驗票 PWA 每次連線時更新撤銷清單。
- **禮物卡現場自取**沿用同一機制：收禮者領取並選擇據點後綁定裝置公鑰，核銷 PWA 下載該據點的禮物卡清單離線核銷。
- 這延續 v0.x `tickets.ts`「發行方簽署票券 id＋持有人」的概念，把持有人從鏈上地址改為裝置公鑰。

---

## 5. 點數帳本設計

帳本採**複式記帳**，單位是 CFC 整數。每次異動是一筆「交易」（journal），包含兩筆以上分錄（entries），借貸加總為零。

| 帳戶 | 性質 | 說明 |
|---|---|---|
| `user:{id}:points` | 負債 | 會員未使用的 CFC（到期日記在批次上） |
| `src:cashback` | 來源 | 消費回饋發放的點數 |
| `src:promo` | 來源 | 活動、贈點券、補償發放的點數 |
| `src:mission` | 來源 | 完成指定動作發放的點數 |
| `sink:redeemed` | 費用 | 結帳折抵使用的點數（會計上為銷貨折讓／行銷費用） |
| `sink:expired` | 沖銷 | 到期點數 |
| `adj:manual` | 調整 | 人工補點／扣回，須兩人核准 |
| `adj:correction` | 調整 | 稽核修正，須兩人核准 |

帳本只記點數（CFC）；新台幣的付款、退款與禮物卡價金記在 `payments`、`refunds`、`orders` 與 `pickup_vouchers`，由對帳報表與會計系統處理。

各情境的分錄：

| 情境 | 借 | 貸 |
|---|---|---|
| 消費回饋 30 | `src:cashback` 30 | `user:points` 30 |
| 贈點券 100 | `src:promo` 100 | `user:points` 100 |
| 結帳折抵 150（建立訂單時） | `user:points` 150 | `sink:redeemed` 150 |
| 付款失敗，退回折抵（release） | `sink:redeemed` 150 | `user:points` 150（還原原批次） |
| 訂單退款，退回折抵 | `sink:redeemed` 150 | `user:points` 150（保留原到期日；已過期或 30 天內到期者給 30 天效期） |
| 退款扣回回饋（clawback） | `user:points` 30 | `src:cashback` 30 |
| 點數到期 20 | `user:points` 20 | `sink:expired` 20 |

另外以「**點數批次**」（lot）追蹤每一筆入帳的剩餘量與到期日，用來決定使用順序（最早到期先用）與退款時還原哪些批次。批次是帳本的輔助索引，帳本分錄才是真相；每小時的帳號稽核確認兩者一致（見 5.1）。

CFC 為免費回饋點數，不是預付價金，**原則上不需履約保證**（待法務確認）。每日 00:05 的存證期上鏈後產生**點數日報**（發放、使用、扣回、到期、期末未使用點數）與未提貨禮物卡金額，供會計估列與稽核核對，格式見[系統規格](system-spec.md)第 10 節。

---

### 5.1 帳號狀態稽核與鏈上存證

中心化帳本的弱點是「CAFECA 可以事後改帳」。v2 以每小時一個**存證期**（epoch）處理：先逐一稽核本期有異動的帳號，再把所有帳號狀態、本期分錄與稽核紀錄的承諾寫上鏈。上鏈之後，任何改寫都會讓重算的根與鏈上不符。

```mermaid
sequenceDiagram
  participant W as worker（audit.epoch）
  participant DB as PostgreSQL
  participant H as HSM
  participant C as CafecaEpochAnchor
  participant M as 會員／稽核人員
  W->>DB: 指派截止前未分期的分錄到第 n 期
  W->>DB: 稽核本期有異動的帳號（C1–C11）
  alt 不通過
    W->>DB: 凍結帳號、建立高優先客服案件、通知會員
    Note over W,DB: 葉節點保留上次通過的餘額，差額揭露於 header
  end
  W->>W: 建立帳號狀態 Merkle 加總樹、分錄樹、組 header
  W->>H: 簽署上鏈交易
  W->>C: anchorEpoch(n, prevHash, headerHash, stateRoot, sums…)
  C-->>W: EpochAnchored 事件
  M->>C: 讀取事件（公開 RPC）
  M->>M: 以證明檔重算根與總額，比對事件
```

設計重點：

- **Merkle 加總樹**：每個節點同時承諾雜湊與點數總和，會員的證明可以確認「我的點數被算進公告的點數總額」，同時看不到其他人的餘額；這也讓點數日報的總額有密碼學依據。
- **個資不上鏈**：葉節點以會員專屬的隨機鹽值遮蔽帳號，鏈上只有雜湊與總額。
- **錯誤的餘額不上鏈**：稽核不通過的帳號在樹中保留上一次通過的狀態並標記凍結，與帳本的差額在 header 中公開揭露，等修正後再更新。
- **凍結只擋點數相關操作**：不能用 CFC 折抵、退款、撤回禮物卡；仍可登入、查詢、以 Apple Pay／Google Pay 全額付款、門票入場、禮物卡提貨與客服；凍結期間的回饋暫存，解凍後補發。
- **解凍只能靠重新稽核通過**：財務修正須兩人核准，修正後系統自動重算；後台沒有解凍按鈕。
- **存證失敗不凍結會員**：上鏈失敗是平台問題，只告警並重試，期別必須依序補上鏈。
- **鏈不可用只算「延遲」**：存證期在鏈下封存後排入上鏈佇列；區塊鏈不可用時稽核把鏈上檢查標為「延遲」而非不通過，點數、付款、禮物卡、登入全部照常。延遲超過 6 小時通知營運、超過 24 小時升級事件（第 6 節）。

細節（檢查項目、承諾編碼、合約介面、證明格式）見[系統規格](system-spec.md)第 11 節。

---

## 6. 區塊鏈層：只承載證明，不承載身分

目前使用 **BorgChain 測試網**（相容 EVM、PoS、6 秒出塊、即時最終確認、原生代幣 nanite 18 位小數）。每個 Caloud 環境各自運行無驗證者金鑰的跟隨節點。服務會核對創世雜湊、鏈別、同儕、鏈頭時間和最終確認，未就緒時暫停鏈上操作。詳見[部署與驗收](caloud.md)。

1. **區塊鏈只承載證明**：資產證明（點數 epoch、禮物卡未兌付總額）、資料證明（存證、契約簽署紀錄的雜湊批次）、稽核紀錄。身分、登入、實名、驗票都不寫入鏈、也不讀取鏈。
2. **鏈異常時認證照常**：登入與 Passkey 簽章以**鏈下金鑰目錄**驗證（與合約 `WebAuthnLib` 相同規則）；Sign in with CAFECA、契約簽署、存證收據、企業憑證、入場 QR 都不依賴鏈的可用性。
3. **證據可攜、鏈可替換**：平台保存完整證據（header 鏈、Merkle 樹、簽章收據）為唯一真實來源；header 雜湊不含 chainId，換鏈時把歷史原樣重新上傳（或以 checkpoint 接續後背景補上），服務不中斷、既有收據不失效。
4. **對外主張的存證時間以 CAFECA 簽章時間戳為準**；上鏈只證明該時間之後資料未被竄改。

```mermaid
flowchart LR
  subgraph id[身分平面（不碰鏈）]
    login[登入／Passkey 簽章] --> dir[(鏈下金鑰目錄)]
  end
  subgraph proof[證明平面（唯一碰鏈的地方）]
    epoch[資產 epoch] --> outbox[(上鏈佇列)]
    evidence[資料證明批次] --> outbox
    audit[稽核紀錄] --> outbox
    outbox --> adapter[ChainAdapter] --> borg[(BorgChain<br/>CafecaAnchor)]
  end
  borg -. 背景同步（只在鏈可用時） .-> dir
```

- **上鏈佇列**：鏈下先決定序號與 header，再由 worker 依序送出；鏈不可用時以指數退避重試，恢復後依序補送。
- **模組邊界**：只有存證、稽核模組可以使用 `ChainAdapter`；ESLint 規則禁止登入、session、身分模組引用區塊鏈。
- **金鑰**：上鏈金鑰只付手續費、與身分簽發金鑰分開保存與輪替；nanite 由架設 Borg 賺取，經營運金庫補款（只保留約 90 天用量）。

v0.x 的鏈上元件在 v2 的定位：

| 元件 | v2 用途 |
|---|---|
| 身分帳戶（ERC-4337＋ERC-7579） | L2 會員啟用後建立；Passkey 為裝置金鑰，CAFECA 保留備援金鑰（沿用金鑰模型 v0.3） |
| IdentityRegistry | 寫入實名等級證明，供第三方以 `statusOf` 查詢 |
| Sign in with CAFECA | 改由 CAFECA 簽發、可離線驗證的憑證（OIDC ID Token／JWS）；不再要求依賴方呼叫鏈上 `isValidSignature` |
| CafecaAnchor（新，通用） | 以「序列種類＋遞增序號」上鏈 header：資產 epoch、資料證明批次、稽核紀錄共用；取代 v0.x AuditAnchor。Boltchain 上的既有存證不遷移 |
| CAFECA 實體卡 MASTER 金鑰 | 實體卡以 Apple Pay／Google Pay 購買（可折抵 CFC）；寄達後會員若已啟用鏈上身分，可綁定為 MASTER 金鑰 |
| Paymaster | 只贊助鏈上身分層的操作；點數與鏈上 gas 無關 |

### 6.1 例外：Borg drone 的主人（ADR-15）

會員可申請建立 Borg drone 主人合約，透過 CAFECA 與自己的代理對話及撥款。專用試辦鏈以 BOLT 顯示餘額。身分與主人合約分開管理。

- **主人合約**採用 `CafecaBorgOwner`（ERC-1271），由會員的 Passkey 控制。合約地址以 CREATE2 推導，salt 不直接使用 identityId。網站在受保護的資料庫保留對應關係，仍須避免在訊息和交易內容中透露身分。
- CAFECA 為完成實名的會員核發 BORG 主人資格。私密模式在加密目錄中保存專用隨機代號，與機構的 `pairwise_id` 分開。換鑰保留對應關係。
- **對話**保存在 CAFECA。代理主動向 `POST /api/borg/drone` 提交簽章請求，取信、回覆或發送警戒，無須開放對外網址。網站核對鏈上主人和通訊狀態。會員可用 Passkey 暫停和恢復個別代理的通訊。詳見[收件匣協定](borg-drone-inbox.md)。
- **撥款**只允許主人合約呼叫 Borg 協定，撥給自己的代理或按協定將可收回的餘額轉回主人合約。合約不允許提領至任意外部地址。會員須逐筆核准，核准配對本身不授予撥款權。
- **代送**：主人合約的部署與 Passkey 簽署的操作由獨立的代送錢包送出，與上鏈錢包（只付存證手續費）分開，每位會員設代送上限。
- **模組邊界**：鏈上操作全部在 `borg` 模組，經自己的 BorgChain 用戶端；登入、session、身分、實名模組不得引用它（ESLint 規則）。鏈異常時只有 drone 功能暫停，身分功能照常。
- **上線關卡**：服務條款（第一條的例外與第六條之二）、隱私權告知（鏈上主人合約與 nullifier 無法刪除）隨 2027-01 版釋出，並經法律顧問確認 nanite 撥款與發行者角色的監理定位。一般站台沿用現有代理後台，專用試辦鏈使用下節的授權及管理介面。

CFC 點數**不上鏈**：點數是免費、不可轉讓的回饋，放在鏈上不會增加使用者權益，反而增加監理與隱私風險。帳本完整性改以每小時存證（5.1）證明「事後沒有被改寫」，會員也能自行驗證自己的餘額。

---

### 6.2 Caloud 專用試辦鏈的代理與節點收益

網站政策、開站部署及日常營運各自授權。網站政策允許原管理員查詢四席狀態與已入帳收益。日常操作另需兩把不同的保管鑰簽署 `caloud-borg-v1`，可分別授予代理或驗證席權限。試辦允許同一人保管兩把鑰匙。原管理員再以兩把 Passkey 安裝及開啟各項功能。縮減權限可用一把 Passkey。

- **代理通道**只服務已有實名核准案且鏈上 L2 有效的會員。網站另查實名證據、復原狀態及原主人合約。代理自行簽署零費 `register` 或 `claimOwner`，透過 `/api/borg/registration` 交付。公開 `/api/rpc` 維持唯讀。
- **節點收益**以驗證席的 `Claimed` 事件和收據對帳，區分待領、已入帳和實付手續費。設定自動領獎後，網站背景工作核對每席門檻和鏈上收款人。收款人異動要由席位擁有人在站外簽署。出塊金鑰留在節點。
- **費用**由營運代付帳戶支付領獎與主人合約的手續費，更改收款人由席位擁有人支付。帳本在送出前保留序號與最高費用，遇到未決交易就暫停新付款，按原雜湊查詢。重啟不得自動重送。權限、明細與復原步驟見[營運指南](borg-operations.md)。

## 7. 安全

| 面向 | 做法 |
|---|---|
| Session | 伺服器端 session（Redis，ID 存在 `__Host-` 前綴、HttpOnly、Secure、SameSite=Lax 的 cookie）；閒置 30 天到期；登入方式變更時撤銷所有 session |
| 重新驗證（step-up） | session 上記錄 `stepUpAt`；敏感 API 要求 5 分鐘內完成 Passkey 或 OIDC 重新登入 |
| CSRF | SameSite＋所有寫入 API 檢查 `Origin`；Webhook 端點另行驗證 |
| 限流 | Redis 滑動視窗：登入、OIDC 回呼、KYC 提交、禮物卡領取、付款都有獨立限額（防濫用，不是消費額度） |
| 欄位加密 | 身分證字號、手機、姓名、地址以 KMS 信封加密（AES-256-GCM）；另存 HMAC 雜湊供唯一性檢查與搜尋 |
| 秘密管理 | TapPay partner key、OIDC client secret、簡訊／發票 API key 放在 Secret Manager，不進程式碼庫與 `.env` 檔 |
| 管理後台 | 獨立子網域、零信任代理、角色權限、敏感欄位查看須填理由、全部寫入留稽核紀錄 |
| 金流 | 不接觸卡號；CSP 只允許 TapPay 與 Apple／Google Pay 必要網域；Webhook 限 TapPay IP 且一律回查 |
| 供應鏈 | lockfile、Dependabot、CI 中執行 `npm audit` 與 SAST |

---

## 8. 部署與維運

```mermaid
flowchart LR
  gh[GitHub] -- CI：lint・typecheck・test・build --> reg[容器映像庫]
  reg --> stg[Staging<br/>TapPay sandbox]
  stg -- 人工核准 --> prod[Production]
  subgraph prod[Production（台灣區域）]
    lb[負載平衡] --> app1[cafeca-app × N]
    app1 --> db[(PostgreSQL HA)]
    w[cafeca-worker × 2] --> db
    app1 --> r[(Redis)]
  end
```

- **區域**：資料與運算放在台灣區域（例如 GCP asia-east1），符合個資在地化期待並降低延遲。
- 開發環境可使用本機 Anvil。Caloud 的 staging（TapPay sandbox）與 production 目前均同步同一條 BorgChain 測試網。**每個環境獨立保存節點資料、合約地址與金鑰**（`CAFECA_ENV`）。切換鏈前須重新核對創世雜湊及部署起始區塊。
- **部署結果不進 git**：合約地址寫在本機的 `deployments/<network>.<env>.json`（已被 `.gitignore` 排除），執行時由環境變數 `CAFECA_DEPLOYMENT` 提供，不在建置時寫進程式；同一個映像可用於預備與正式環境。
- **Caloud**：映像由 GitHub Actions 建置推到 `ghcr.io/cafeca-io`，以 compose 部署（不使用 build、ports、privileged、主機路徑掛載）；排程以 compose 內的 sidecar 呼叫；網域以 `create_domain → verify_domain → bind_domain` 綁定。部署檔在 `deploy/caloud/`。
- **對外連線探測**：`node scripts/probe.mjs` 在容器內確認 BorgChain RPC、DropHere、TapPay、Apple／Google、Web Push 都連得到。
- **資料庫遷移**：以 migration 工具管理（如 Drizzle Kit），部署前先跑向後相容的遷移。
- **可觀測性**：OpenTelemetry 追蹤與指標、結構化日誌（遮罩個資）。告警：帳本對帳差異、新增凍結帳號（每筆）、凍結超過 2 個工作天、存證期連續 2 期未上鏈、付款 `PENDING` 超過 15 分鐘、TapPay 錯誤率 > 2%、KYC 佇列積壓 > 50 件。
- **備份**：PostgreSQL PITR（RPO ≤ 5 分鐘）、每日快照與證據封存檔以 age 加密後上傳 **DropHere**（S3 相容，付 nanite 長期保存：每日備份 90 天、每月備份 7 年、證據封存永久）；每季演練還原。
- **v0.x 資料**：測試網原型資料不遷移；`data/store.json` 與 TWDC 餘額只保留作為封存。

---

## 9. 技術選型摘要

| 層 | 選擇 | 理由 |
|---|---|---|
| 語言／框架 | TypeScript、Next.js 16、React 19、Tailwind 4 | 延續 v0.x，團隊熟悉；PWA 與 SSR 一套搞定 |
| 執行環境 | Node.js 24（`.nvmrc` 24.22.1） | 延續 v0.x |
| 資料庫 | PostgreSQL 17 | 交易一致、行鎖、JSONB、成熟的 PITR |
| ORM／遷移 | Drizzle ORM | 型別安全、SQL 透明，帳本查詢需要精準控制 SQL |
| 佇列 | pg-boss | 與業務資料同一個交易，實現 outbox |
| 快取 | Redis 7 | Session、限流 |
| 驗證 | Zod | API 輸入輸出驗證 |
| 金流 | TapPay | 台灣常用，一套 SDK 支援 Apple Pay、Google Pay，新台幣結算 |
| WebAuthn | 沿用 v0.x `webauthn.ts` | 已驗證可用 |
| 鏈上 | viem、`ChainAdapter`、`CafecaAnchor` | BorgChain 相容 EVM；轉接層讓之後可換鏈 |
| 部署 | Caloud（compose）、ghcr.io | CAFECA 自營平台；費用以 nanite 計價 |

---

## 10. 架構決策紀錄

| # | 決策 | 替代方案 | 理由 |
|---|---|---|---|
| ADR-01 | 混合式架構：帳務中心化、身分鏈上選用 | 全部上鏈；全部中心化 | 主流付款與法遵需要中心化帳務；保留 v0.x 鏈上身分的差異化價值 |
| ADR-02 | CFC 不上鏈 | ERC-20 點數 | 封閉式點數上鏈沒有使用者利益，且增加監理風險 |
| ADR-03 | 模組化單體 | 微服務 | 團隊規模小；帳本與訂單需要同一個資料庫交易 |
| ADR-04 | v2 只做 Web／PWA | 同時做原生 App | 原生 App 內買點數須走 Apple IAP（抽成 15–30%）；Web 可直接用 Apple Pay |
| ADR-05 | 門票以裝置金鑰簽署動態 QR | 伺服器產生一次性碼 | 入場時常常沒有網路，需要離線出示與離線驗證 |
| ADR-06 | TapPay 通知只當作查詢訊號 | 直接信任通知內容 | 通知未簽章；以主動查詢為準可避免偽造通知入帳 |
| ADR-07 | 每小時存證，帳號狀態以 Merkle 加總樹承諾 | 每日只錨定稽核紀錄雜湊；每筆分錄上鏈 | 每小時把可竄改窗口縮到 1 小時、gas 可控；加總樹讓會員能證明自己的餘額被計入公告總額，又不洩漏他人資料 |
| ADR-08 | 稽核不通過即凍結，只能以重新稽核通過解凍 | 只告警不凍結；允許主管手動解凍 | 避免錯誤餘額繼續被使用或擴散；不留手動繞過，確保每次解凍都有可驗證的依據 |
| ADR-09 | 實名驗證為選用，並以國家／地區模組實作（v2 只開放臺灣） | 實名作為消費門檻；只支援臺灣寫死 | 一般消費以 Apple Pay／Google Pay 完成，不需實名；國家模組（證件類型、證號檢核、OCR 版面、手機國碼、保存規定）讓之後新增國家不必改動核心流程 |
| ADR-10 | CFC 為免費回饋點數，所有消費以 Apple Pay／Google Pay 付款，不設消費額度 | 販售儲值點數並以點數付款 | 免除預付履約保證、儲值退款與額度管理；付款體驗與一般電商一致；點數回到行銷工具的角色 |
| ADR-11 | 會員間聊天與通話端對端加密，客服對話不加密 | 全部加密；全部不加密 | 會員私訊的隱私優先；客服需要交接、稽核與關聯訂單資料，且會員已被明確告知 |
| ADR-12 | 區塊鏈只承載證明（資產、資料、稽核），不承載身分；登入以鏈下金鑰目錄驗證 | 登入時呼叫鏈上 `isValidSignature`；身分帳戶上鏈 | 鏈異常時認證服務仍須可用；身分資料不上鏈也降低隱私與監理風險 |
| ADR-13 | 在 Caloud 以自有節點同步 BorgChain 測試網，費用以 nanite 計價 | 共用外部 JSON-RPC | 依環境分開節點、合約和序列前綴。由節點驗證區塊，失聯時停止使用過期狀態 |
| ADR-14 | 證據可攜、鏈可替換。header 雜湊不含 chainId，透過 `ChainAdapter` 與上鏈佇列寫入 | 綁定單一鏈的合約與格式 | 現有網路驗證者少。換鏈時可重新上傳歷史而不影響服務與既有收據 |
| ADR-15 | Borg drone 主人是 ADR-12 的唯一例外：CAFECA 為申請的會員另建 BorgChain 主人合約（ERC-1271，Passkey 控制），擔任 Borg 主人身分憑證發行者（限 L2）；鏈上操作只在 `borg` 模組；nanite 來自 Borg 平台撥款，只在主人合約與自己的 drone 之間流動、不能提領到外部地址（6.1） | 以 identityId 的錢包當主人地址；drone 端直接驗 Passkey；不提供撥款；可提領的一般錢包；CAFECA 販售 nanite | 沒有其他錢包支援 BorgChain，主人不能撥款 drone 就無法使用；主人地址與身分分開，鏈上看不出誰擁有哪些 drone；封閉流向縮小金流與監理範圍；鏈異常不影響身分 |
