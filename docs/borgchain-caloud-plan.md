# CAFECA v2 更新計畫：改用 BorgChain、身分與區塊鏈脫鉤、部署到 Caloud

> 本文保留原始規劃。現行 Caloud 各環境以自有節點同步 BorgChain 測試網。網路、合約地址、部署與驗收請依[現行部署文件](caloud.md)。

第一個里程碑實作中（2026-12-07）｜適用文件：`docs/architecture.md`、`docs/system-spec.md`、`docs/requirements.md`（4.9 AUD）、`docs/design-system.md`、設計稿 18／20／21

## 0. 目標與原則

1. **區塊鏈只承載證明，不承載身分**：鏈上保留兩類證明：(a) 資產證明：CFC 點數帳本每小時存證、禮物卡（提貨券）未兌付總額；(b) 資料證明：資料存證、契約簽署紀錄的雜湊批次。身分、登入、實名、驗票都不寫入鏈、也不讀取鏈。
2. **鏈異常時認證照常**：登入、Passkey、實名驗證、Sign in with CAFECA、契約簽署、資料存證收據、企業憑證、入場 QR 驗票，全部不依賴鏈的可用性。
3. **鏈異常不等於稽核失敗**：「上鏈延遲」與「帳本不一致」分開處理；只有帳本本身不一致才凍結。
4. **證據可攜、鏈可替換**：平台保存完整證據（原始批次、Merkle 樹、簽章收據）作為唯一真實來源，鏈上 anchor 只是可替換的見證。換鏈時平台把既有證據重新上傳到新鏈，服務不中斷、既有收據不失效。
5. **Caloud 原生部署**：以 compose 上傳部署（不使用 build、ports、privileged、主機路徑），映像在 CI 建好推到 `ghcr.io/cafeca-io`。

## 1. 目前已知的事實

| 項目 | 狀態 |
|---|---|
| BorgChain 規格 | **相容 EVM**；Proof of Stake；出塊時間 6 秒（目標 6 秒）；已最終確認高度與最新高度相同；原生代幣 nanite，base fee 0.010 Gwei；4 個驗證者（共質押 4,000 nanite）。截至 2026-12-07 高度 1,260、Epoch 0 |
| 主網端點 | chain ID **28222**；JSON-RPC `https://borg-rpc.caloud.tw`；瀏覽器 `https://borg-explorer.caloud.tw`（Borg 頁面 `/borg`、drone 頁面 `/borg/drone/<地址>`）；nanite 為 18 位小數 |
| 網路選擇 | **只使用 BorgChain 主網，不使用 testnet**；寫入交易一律經 JSON-RPC `https://borg-rpc.caloud.tw`，服務不依賴自家節點 |
| nanite 來源 | **架設 Borg 賺取**（在 Caloud 上以獨立 App 運行 borg-node＋borg-drone，與既有 `borg-testnet` App 相同組成） |
| 費用計價 | **Caloud 託管、DropHere 備份、LiveKit、上鏈手續費皆以 nanite 計價**，由 Borg 收益支付 |
| 風險 | 主網剛起步、驗證者僅 4 個，所以平台資料庫仍是唯一真實來源，鏈只做見證；可換鏈設計（4.2）是此風險的保險 |
| Caloud | CAFECA 自營、內部測試中；環境在 gVisor 沙箱中，彼此網路隔離；自動 HTTPS 與自訂網域；正式／預備／驗證環境以網址代碼長度區分（8／12／16 字元） |
| Caloud WebSocket | 網域轉發支援 WebSocket 長連線 |
| Caloud 限制 | 一般 App：compose 不可用 `ports`、`privileged`、主機路徑掛載、`build`；特權 App（管理員，從公開 Git）才可用 host 網路與 UDP |
| 可共用資源 | 已有特權 App `livekit`（LiveKit＋TURN/TLS，DropHere 與 Hills 共用）可承接視訊通話 |

## 2. 架構變更總覽

```text
              ┌──────────── 身分平面（不碰鏈）────────────┐
使用者 ─HTTPS─▶ web（Next.js）：Passkey、Apple/Google、KYC、OIDC（Sign in with CAFECA）
              │  簽署／存證收據／企業憑證：CAFECA 簽發金鑰（JWS、X.509）
              │  驗票：裝置金鑰＋發行者簽章，離線可驗
              └──────────────────────────────────────────┘
              ┌──────────── 證明平面（唯一碰鏈的地方）────┐
worker（pg-boss）─ ledger.epoch（資產，每小時）    ─┐
                 ─ evidence.batch（資料，每小時）  ─┴▶ anchor outbox ─▶ ChainAdapter[] ─▶ BorgChain（之後可換或並存）
              └──────────────────────────────────────────┘
```

- 新增 `ChainAdapter` 介面（`submitAnchor`、`getAnchor`、`health`），實作 `BorgChainAdapter`（EVM JSON-RPC）；Boltchain 相關程式全部移除。
- 只有 `audit` 與 `evidence` 模組可以 import `ChainAdapter`；以 dependency-cruiser 規則在 CI 擋下 `auth`、`kyc`、`identity`、`tickets`、`chat` 對它的依賴。

## 3. 身分與鏈脫鉤（工作項目）

| # | 項目 | 做法 |
|---|---|---|
| I-1 | 移除鏈上身分 | 停用 IdentityRegistry、ERC-4337／7579 智慧帳戶作為登入或身分來源；帳號、Passkey、KYC 等級只存在 PostgreSQL |
| I-2 | Sign in with CAFECA | 改為標準 OIDC Provider（JWKS 公開於 `/.well-known/jwks.json`），ID Token 含 `kyc_level` 等 claims；不需鏈上查詢 |
| I-3 | 數位身分證明 | 以 CAFECA 簽發金鑰簽 VC／JWS（`did:web:cafeca.io`），驗證方只需公鑰即可離線驗證 |
| I-4 | 契約簽署 | 使用者以 Passkey（WebAuthn assertion）簽署文件雜湊，CAFECA 加簽時間戳；產生 PDF 簽章（PAdES）或 JWS 收據 |
| I-5 | 資料存證 | 立即發出 CAFECA 簽章時間戳收據（不必等鏈）；雜湊進入每小時資料證明批次並上鏈（見 4.1）；收據狀態「待上鏈／已上鏈」，鏈異常時收據仍有效、只是上鏈延後 |
| I-6 | 企業憑證 | 傳統 X.509 憑證鏈（CAFECA 中繼 CA），不上鏈 |
| I-7 | 存證葉節點去身分化 | 葉節點移除 `kycLevel`，改為 `CAFECA_ACCT_V3 = H(accountRef ‖ points ‖ pickupOutstanding ‖ epochId)`；`accountRef` 為加鹽假名 |

## 4. 資產上鏈與鏈異常處理

| # | 項目 | 做法 |
|---|---|---|
| A-1 | 合約 | 在 BorgChain 主網部署 `CafecaAnchor`（Solidity）：`anchor(seqType, seqId, root, meta, prevHeaderHash)`，資產 epoch 與資料證明批次共用；部署前在本機 EVM（Anvil，chain ID 設為 28222）完成測試 |
| A-1a | 連線設定 | `BORG_CHAIN_ID=28222`、`BORG_RPC_URL=https://borg-rpc.caloud.tw`、`BORG_EXPLORER_URL=https://borg-explorer.caloud.tw`；收據與驗證頁的交易連結指向瀏覽器；啟動時比對 `eth_chainId`，不符即拒絕送出 |
| A-1b | 手續費 | 每小時 2～3 筆交易，以 base fee 0.010 Gwei 估算費用極低；上鏈錢包由 nanite 金庫補款（見 5.1），只保留約 90 天用量；餘額低於 30 天用量時告警，用完前 anchor 只會延遲、不影響服務 |
| A-1d | 各環境獨立合約 | development、staging、production 各自部署合約、各自一套金鑰與上鏈錢包（`CAFECA_ENV`）；部署結果不進 git，執行時以 `CAFECA_DEPLOYMENT` 提供；開發與 CI 也可用本機 Anvil（`CAFECA_NETWORK=local`） |
| A-1c | 確認 | 6 秒出塊、即時最終確認：交易進入已最終確認區塊即視為完成；超過 10 個區塊未上鏈即重送 |
| A-2 | 上鏈流程 | epoch 封存（純鏈下）→ 寫入 `anchor_outbox` → worker 送出 → 等待最終性 → 記錄 txHash／區塊；失敗以指數退避重試，依 epochId 順序補送 |
| A-3 | 稽核檢查拆分 | 鏈下檢查（雙式記帳平衡、Merkle 總和、批次到期）不通過 → 依現行規則凍結；鏈上檢查（anchor 是否存在、是否一致）因鏈不可用而無法完成 → 標記 **延遲**，不凍結 |
| A-4 | 鏈異常時的服務 | 點數折抵、回饋、付款、禮物卡都照常（以鏈下帳本為準）；後台與「存證證明」頁顯示「上鏈延遲 N 小時」；延遲超過 6 小時通知營運、超過 24 小時升級事件 |
| A-5 | 鏈恢復 | 依序補送積壓的 epoch；每筆 header 含 prevHeaderHash，補送後仍可驗證完整鏈接 |
| A-6 | 放棄 Boltchain | 不遷移 Boltchain 上的存證；BorgChain 從第一筆 epoch／批次重新開始（prevHeaderHash 為 0）；公開驗證頁只支援 BorgChain |
| A-7 | 安全 | 上鏈簽署金鑰只給 worker，與身分簽發金鑰分開存放、分開輪替 |

### 4.1 資料證明上鏈

| # | 項目 | 做法 |
|---|---|---|
| E-1 | 範圍 | 資料存證、契約簽署紀錄（文件雜湊＋簽署者 Passkey 簽章雜湊＋CAFECA 時間戳）；只上傳雜湊，不上傳內容或個資 |
| E-2 | 批次 | 每小時一批 `EVIDENCE_V1` Merkle 樹；header 含 batchId、root、count、prevHeaderHash；與資產 epoch 共用 anchor outbox，但為獨立序列 |
| E-3 | 收據 | 每筆收據含葉節點、Merkle 路徑、batch header、CAFECA 簽章，以及 `anchors[]`（每條鏈一筆：chainId、txHash、區塊、時間） |
| E-3b | 存證時間 | **對外主張的存證時間以 CAFECA 簽章時間戳為準**；上鏈時間只用來證明該時間戳之後資料未被竄改，收據與驗證頁都以簽章時間為主要顯示 |
| E-4 | 驗證 | 公開驗證頁只要收據即可驗：先驗 CAFECA 簽章與 Merkle 路徑，再到 `anchors[]` 任一條鏈核對 root；只要有一條有效即通過 |

### 4.2 換鏈與重新上傳證據

| # | 項目 | 做法 |
|---|---|---|
| M-1 | 鏈中立資料模型 | `anchor_records(seq_type, seq_id, chain_id, tx_hash, block, status, anchored_at)`；同一批可有多筆 anchor；`chains` 設定表記錄每條鏈的 adapter、狀態（active／retiring／retired） |
| M-2 | 證據保存 | 所有批次的葉節點、Merkle 樹、header 永久保存在 PostgreSQL，另每日匯出證據封存檔（含雜湊目錄）加密後上傳 DropHere，確保能完整重建 |
| M-3 | 重新上傳 | 換鏈時 worker 執行 `reanchor`：依序把所有歷史批次 root 上到新鏈；批次數量大時，先上傳一筆「遷移 root」（涵蓋所有歷史 header 的 Merkle root，並記錄舊鏈最後一筆 txHash），再於背景逐批補上 |
| M-4 | 不影響服務 | 換鏈期間新批次同時寫入新舊兩條鏈（雙寫），舊鏈 anchor 保留於收據；新鏈追上後舊鏈改為 retiring，不再寫入 |
| M-5 | 收據更新 | 既有收據不需重發即有效（CAFECA 簽章＋舊鏈 anchor）；使用者或驗證方可隨時以收據 ID 取得補上新鏈 anchor 的更新版 |
| M-6 | 演練 | 每次換鏈前在 CI 以兩條本機 EVM（Anvil）模擬完整 reanchor，再以預備環境的正式資料副本演練一次；正式換鏈須 reanchor 完成率 100% 且公開驗證頁抽樣通過 |
| M-7 | 本次不換鏈 | Boltchain 存證已決定放棄（A-6），本次直接以 BorgChain 起算；M-1～M-6 為之後換鏈預先建好 |

## 5. Caloud 部署（工作項目）

**compose（一般 App，不需特權）**

| service | 映像 | 說明 |
|---|---|---|
| `web` | `ghcr.io/cafeca-io/cafeca-web:<sha>` | Next.js；網域綁定 `web:3000` |
| `worker` | `ghcr.io/cafeca-io/cafeca-worker:<sha>` | pg-boss、epoch、anchor、到期、推播 |
| `realtime` | `ghcr.io/cafeca-io/cafeca-realtime:<sha>` | WebSocket 長連線；綁定 `rt.` 子網域 |
| `postgres` | `postgres:17` | named volume；每日備份（見 D-5） |
| `redis` | `redis:7` | 快取、pub/sub |

**另一個 App：`cafeca-borg`**（borg-node＋borg-drone，named volume）：專門賺取 nanite，與服務 App 分開部署；它停擺只影響 nanite 收益，不影響服務與上鏈（上鏈走公開 RPC）。

| # | 項目 | 做法 |
|---|---|---|
| D-1 | CI／CD | GitHub Actions 建置並推送映像 → 以 Caloud MCP `deploy_staging`（預備）驗證 → `update_app`／`deploy_app` 上正式；資料庫 migration 以一次性 service 在部署前執行 |
| D-2 | 視訊通話 | 不再自建 coturn（需 UDP 與特權）；改接共用 `livekit` App，開啟 LiveKit E2EE 維持會員間端對端加密；客服通話同樣走 LiveKit |
| D-3 | 網域 | `create_domain` → 設定 DNS → `verify_domain` → `bind_domain`；Apple Pay 網域驗證檔由 `web` 提供 |
| D-4 | 機密 | TapPay、OIDC、KYC 供應商、簽發金鑰以 App env 設定（之後查詢只回傳名稱）；簽發金鑰優先放外部 KMS（待確認 Caloud 是否提供） |
| D-5 | 備份與還原 | 使用 **DropHere**（S3 相容：端點 `https://drophere.io/s3`，bucket＝6 位數房間號、path-style）：worker 每日 `pg_dump` 與證據封存檔先以 age 加密（DropHere 頁面未說明加密）再以 rclone 上傳；以 nanite 付費取得長期保存，房間設「只有我能新增」、關閉首頁顯示、設定密碼；保留規則：每日備份 90 天、每月備份 7 年、證據封存檔永久；DropHere API key 只放 worker env；每季從 DropHere 還原到預備環境演練 |
| D-6 | 對外連線 | 確認沙箱允許連到 TapPay、Apple、Google、KYC 供應商、Web Push 服務 |
| D-6b | nanite 費用 | Caloud、DropHere、LiveKit 帳單皆以 nanite 支付（見 5.1） |
| D-7 | 監控 | `get_app_logs` 之外，需確認 metrics 與告警方式（至少：anchor 積壓、epoch 失敗、付款對帳差異） |

### 5.1 nanite 金庫

| # | 項目 | 做法 |
|---|---|---|
| N-1 | 錢包分層 | **收益錢包**（Borg drone 收款）→ **營運金庫**（支付 Caloud、DropHere、LiveKit）→ **上鏈錢包**（只付 gas）；三者私鑰分開，上鏈錢包私鑰只在 worker |
| N-2 | 自動補款 | 每日由營運金庫補足上鏈錢包到 90 天用量；營運金庫支付需人工核准或設單筆上限 |
| N-3 | 預算 | 每月 nanite 報表：Borg 收益、各項支出（DropHere 保存費隨證據封存累積而成長，需列入長期預估）、餘額可撐天數；收益 < 支出連續 2 週即告警 |
| N-4 | 斷炊保護 | 營運金庫保留至少 3 個月支出；Borg 停擺或收益下滑時，服務照常、上鏈依 A-4 延遲，不影響認證 |

## 6. 文件與設計稿更新

- `architecture.md`：新增 ADR-12「區塊鏈只承載資產」、ADR-13「部署於 Caloud」；改寫第 6 節鏈層、3.3b 即時通訊（LiveKit）、部署圖
- `system-spec.md`：audit 章節改 `ChainAdapter`、anchor outbox、延遲／失敗兩種狀態、葉節點 V3；新增資料證明批次、收據格式、`anchor_records`／`chains` 資料表、reanchor 流程；移除 IdentityRegistry 與智慧帳戶 API；新增部署與機密章節
- `requirements.md`：FR-AUD 補「鏈不可用時不凍結、顯示延遲」；新增非功能需求「鏈不可用時認證服務可用性 ≥ 99.9%」
- 設計稿：18 存證證明、20 公開驗證頁改為 BorgChain 與瀏覽器連結並加「上鏈延遲」狀態；21 後台稽核加積壓指標

## 7. 時程（建議）

| 階段 | 內容 | 預估 |
|---|---|---|
| 0 | 定 ADR、預備環境連線探測（R-10）、開始記錄用量（R-1） | 3～5 天 |
| 1 | 身分脫鉤 I-1～I-7、模組依賴規則 | 2～3 週 |
| 2 | BorgChain adapter、anchor outbox、稽核拆分、資料證明、換鏈機制 A-1～A-7、E-1～E-4、M-1～M-7 | 3 週（可與 1 平行） |
| 3 | Caloud 預備環境、`cafeca-borg` App、nanite 金庫、DropHere 備份、LiveKit 接入 D-1～D-7、N-1～N-4 | 2 週 |
| 4 | 驗證與上線 | 1 週 |

## 8. 待確認問題

已確認（2026-12-07）：只用主網（chain ID 28222、JSON-RPC 寫入、不用 testnet）、相容 EVM、6 秒出塊、架設 Borg 賺取 nanite、費用皆以 nanite 計價、DropHere 備份（付 nanite 長期保存）、WebSocket 可用、存證時間以 CAFECA 簽章為準、放棄 Boltchain 存證。

以下三項尚未定案，先採建議預設，都不阻擋階段 1、2 開工；預設值可在上線前依實測調整。

### 8.1 nanite 價目與 Borg 收益（未定）

| # | 建議 |
|---|---|
| R-1 | **先量用量，不等價目**：預備環境上線即記錄每日用量：Caloud（CPU、記憶體、磁碟）、DropHere（GB、上傳次數）、LiveKit（通話分鐘）、上鏈（交易數、gas）。價目公布後，月支出＝用量×單價，可立即算出 |
| R-2 | **收益看得到**：worker 每日從 `/borg/drone/<地址>` 對應的鏈上資料記錄 Borg 收益，寫入 nanite 月報 |
| R-3 | **決策門檻**：收益／支出 < 1.5 → 加開 drone 或減少支出；< 1.0 連續 2 週 → 告警並啟用金庫存量；金庫 < 1 個月 → 暫停非必要支出（例如停止每月備份以外的額外副本） |
| R-4 | **主要成本在儲存**：gas 每小時 2～3 筆可忽略；DropHere 依累積量計費，所以備份壓縮後上傳，資料庫超過 10 GB 時改為每週完整＋每日增量 |
| R-5 | **會計**：以 nanite 支付的費用如何入帳、是否需換算新台幣，請會計確認（列入需求規格第 9 節） |

### 8.2 Caloud 金鑰管理、監控、對外連線（未定，先假設都沒有）

| # | 建議 |
|---|---|
| R-6 | **金鑰分級**：(a) 簽發金鑰（OIDC、VC、收據、票券）與上鏈金鑰放 App env，由部署時注入的主金鑰解密（envelope encryption），程式只在記憶體中使用；(b) 營運金庫與收益錢包私鑰**不放上 Caloud**，用離線硬體錢包、人工轉帳；(c) 上鏈錢包只放 90 天用量，外洩損失有限 |
| R-7 | **可換 KMS**：所有簽章經 `Signer` 介面；JWKS 同時發布新舊金鑰，每 90 天輪替；之後 Caloud 若提供 KMS 只需換實作 |
| R-8 | **監控先自建**：各服務提供 `/healthz`、`/metrics` 與 JSON 結構化日誌；worker 每 5 分鐘自檢（anchor 積壓、epoch 失敗、付款對帳差異、上鏈錢包餘額、DropHere 最近備份時間），異常寫入後台告警並推送給值班人員 |
| R-9 | **外部心跳**：在 Caloud 之外放一個心跳監測（worker 定時回報，逾時即通知），避免 Caloud 整體停擺時沒人收到告警 |
| R-10 | **對外連線第一週就測**：預備環境部署一個連線探測，逐一連 TapPay、Apple Pay、Google Pay、Sign in with Apple／Google、KYC 供應商、Web Push（Apple、Google、Mozilla）、`borg-rpc.caloud.tw`、`drophere.io`；被擋的請 Caloud 管理員開放 |

### 8.3 共用 LiveKit 的容量與隔離（未定）

| # | 建議 |
|---|---|
| R-11 | **先共用、留好拆分路**：CAFECA 使用獨立的 LiveKit API key、房間名稱前綴 `cafeca-`、獨立 webhook；需要時以同一份 compose（`SwarmStorage/deploy/livekit`）另開專屬 App，CAFECA 只需改連線設定 |
| R-12 | **容量估算**：只有一對一通話，每通約 2 路 × 1.5～2 Mbps；以「同時通話數 ≈ 日活 × 1%」估算起步，伺服器 CPU 持續 > 60% 或同時通話 > 50 通時拆成專屬 App |
| R-13 | **內容隔離**：會員間通話開 LiveKit E2EE，伺服器與其他共用者看不到內容；客服通話同樣加密、不錄影 |
| R-14 | **故障隔離**：LiveKit 不可用時，聊天照常，通話按鈕顯示「暫時無法通話」；不影響認證與付款 |

## 9. 驗收

- **斷鏈演練**：在預備環境阻斷對 `borg-rpc.caloud.tw` 的連線 24 小時，期間登入、Passkey、實名、Sign in with CAFECA、簽署、存證收據、驗票、付款、點數全數正常；稽核顯示「延遲」且無任何凍結；恢復後積壓 epoch 依序上鏈並可在公開驗證頁驗證
- **換鏈演練**：在 CI 以兩條本機 EVM 把全部歷史資產 epoch 與資料證明批次從鏈 A 重新上傳到鏈 B，期間存證、簽署、付款不中斷；舊收據不重發即可驗證，更新後的收據可在兩條鏈驗證
- **依賴檢查**：CI 規則確認身分相關模組無任何對 `ChainAdapter` 的引用
- **nanite**：`cafeca-borg` 實際產生收益並自動補款上鏈錢包；停掉 `cafeca-borg` 時服務與上鏈不受影響
- **部署**：預備環境以 Caloud 完整部署、從 DropHere 還原備份成功、自訂網域與 Apple Pay 網域驗證通過
