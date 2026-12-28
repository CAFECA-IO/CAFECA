# 在 Caloud 啟用 CAFECA 專用試辦鏈

本流程適用於已認領、已安裝 `sealed-v1` 私密目錄且沒有既有身分、合約或工單的試辦站。保留登入材料、站台保管鑰、核准公鑰、原管理員和 Passkey。正式服務仍須兩名管理員。若已有身分、機構綁定或合約，先停止換鏈，逐一評估地址和權限延續。

## 網路與職責

```mermaid
flowchart LR
  A[管理員的兩把 Passkey] --> S[試辦網站]
  G[兩把保管鑰的發布授權] --> S
  S --> R[borg-reader]
  P[borg-producer 四席 PoS] <-->|私有 P2P| R
  M[網站監督程序] -->|比較區塊 0 和同高區塊| P
  M --> R
  M -->|限時公開摘要| E[(同步證據卷)]
  W[獨立派送工具] -->|唯讀| E
  W -->|已核准的交易| R
  R -->|收據及部署狀態| S
```

鏈號 `0xCAFECA`（13303498），每 slot 2 秒，epoch 為 43,200 slots。測試 BOLT 沒有外部價值，無跨鏈兌換。四席由同一個出塊程序持有，在同一 Runner 無法驗證獨立故障域或多方治理。開發鏈關閉預設帳戶、免費 Locutus 及開發 TEE 根。外部只經原網站提供既有的唯讀 RPC 與 `/chain/address/…`、`/chain/tx/…` 查詢。不得對外發布兩個節點的 RPC、P2P 或健康埠。

| 創世用途 | 數量 | 每份測試 BOLT |
| --- | ---: | ---: |
| 平臺 | 1 | 10,000 |
| 出塊收款帳戶 | 1 | 1,000 |
| 合約部署專戶 | 1 | 1 |
| 2/3 治理成員 | 3 | 10 |
| 存證、實名、卡片、復原、轉送、政策、代理發行和代送 | 8 | 10 |
| 驗證席質押 | 4 | 1,000 |

14 個帳戶共 11,111 BOLT，另有 4,000 BOLT 質押。創世檔的 SHA-256 與鏈上第 0 塊的雜湊分別核對。雙簽授權使用兩端實際讀出的第 0 塊。禁止以目前 RPC 回覆動態信任未知創世。

## 建置與準備

1. 在已備妥 Rust 依賴的 Linux x86-64 或 macOS 以 `bash deploy/caloud/dedicated/build-engine.sh /path/to/Borg /path/to/new-workdir` 建置。macOS 需要 cargo-zigbuild、Zig 及 Linux 目標。來源固定在 Borg `71c0f5c1fdc4186fc61de4dbcb3f21654e50c33a`，只將狀態歷史保留上限由 128 提到 432,000 塊，約涵蓋十天，以便試辦期間回查部署。監測磁碟用量，長期運作須另訂歷史和備份策略。不同工具鏈可能產生不同的執行檔摘要，先審閱並固定當次產物。
2. 由站外工具產生獨立帳戶與不含密鑰的 `allocation.json`。包含數字 `chain`、來源提交 `source`、執行檔 `sha256`、`accounts`、`amounts`。角色與格式見 [啟動檢查](../deploy/caloud/dedicated/start.cjs)。每把 EVM 鑰留在站外，四席出塊鑰只在 Runner 建立。
3. 先查核舊版映像、實際 Compose、卷與稽核。備份窗口內停止 cron 和 app，唯讀封存已安裝的網站及控制卷。用原站外 RSA 公鑰封裝資料金鑰，在隔離環境逐檔還原、查核名冊、封裝和稽核。保留備份與回執，恢復原服務。即時資料金鑰還原與站外 RSA 實際解封須分開記錄。
4. 無網路的一次性容器掛載五個新的空卷，分別對應 `/engine`、`/boot`、`/seats`、`/producer`、`/reader`。用 [stage.cjs](../deploy/caloud/dedicated/stage.cjs) 以 stdin 接收一行三個位元組長度的 JSON 陣列與依序緊接的配置、啟動器和 Linux 執行檔。獨立核對整個輸入的 `PACKAGE_SHA256`。保留原站及舊鏈的卷。只有新卷可接收一次性初始化許可。
5. 在原工作站執行 `node deploy/caloud/dedicated/render.mjs original.yml pins.json reviewed.yml`。原模板須是經核對的 sealed-v1 試辦站模板。`pins.json` 提供原模板 SHA-256 `previousCompose`、舊版完整 Git SHA `previousCommit`、已安裝且已消耗票據的封裝 SHA-256 `previousSupply`、新 Git SHA `revision`、試辦站 HTTPS `origin`、配置和啟動器 SHA-256 `allocation`、`launcher`。任一欄不符就停止。用合成變數渲染 production、staging、verify，核對服務、掛載、權限、命令、對外入口與發布策略。
6. 確認 Caloud 產生的 `CALOUD_GEN_CAFECA_SEAT_WRAP` 及 `CALOUD_GEN_CAFECA_READER_WRAP` 各自只交給對應節點的 `CAFECA_NODE_WRAP`。保留 app 的目錄包裝鑰。勿重新產生或複製到一般專案變數。選擇先停後啟並固定 Runner，避免雙重出塊。staging 使用原跟隨節點，verify 不啟動專用鏈。

## 驗收與失敗處理

- 網站在 `CAFECA_BORG_PROFILE=dedicated-v1` 且舊封裝完全吻合時停寫。探索文件回覆 `awaiting-chain-review` 只表示等待核准。錯誤的舊封裝拒絕啟動登入。未裝入新授權前不得建立部署工單。
- 查核兩個節點識別、創世、共識狀態、歷史起點、四席、帳戶餘額、部署序號和預測地址。先停止兩個節點，唯讀備份創世、加密身分、驗證席與兩份鏈狀態，還原核對後再開機確認同一鏈。保管 Caloud 兩把對應包裝鑰的復原能力。禁止在驗證副本啟動同一席的簽署程序。
- 隔離維護工具以 `CAFECA_MAINTENANCE_REVIEW=1` 和已核實的 `CAFECA_BORG_GENESIS` 查核名冊，網站只信任原保管鑰雙簽的限時發布。授權綁定本版、映像、解析設定、Runner、還原、原名冊、創世、費用、回呼及範圍，期限最長七天。以 `pilot-supply.cjs grant` 重封原登入材料，重啟並核對原登入公鑰。保留回呼只限定可用網址，仍需機構及 DNS 證明。
- 監督程序每 12 秒比較同高區塊，連續五分鐘通過才開放工單。跟隨節點無同儕且鏈高停滯、出塊端仍前進才會限頻重撥。獨立派送容器唯讀掛載 `borg-cafeca-evidence`，指定 `CAFECA_PEER_PROOF` 以 `/peer` 結尾，使用自己的持久派送紀錄，禁止注入登入材料和出塊鑰。
- 核准錢包與存證工單後才派送，核對鏈上收據與權限並啟用版本 1。接著處理主人合約工廠。兩張工單合計上限 0.023 測試 BOLT，操作及匯入均沿用 [管理站驗收](caloud.md) 的核准限制。中斷時先查已確認及待處理序號與派送紀錄，不能盲目重送。
- 若啟動、復原或權限不符，先停寫並保留所有卷、回執和一次性許可紀錄。換版尚未重封或寫入新鏈時，可在核對原映像、設定與兩卷後還原原版本。若已有新鏈寫入，須保留最新共識狀態及稽核，在隔離卷先驗證修復。不得重建創世、倒退共識狀態或讓舊鏈交易取代新鏈狀態。

### 回歸檢查

```sh
node --test deploy/caloud/*.test.mjs
(cd app && npm exec --offline -- next typegen && npm run typecheck && npm run lint && npm test)
(cd app && CAFECA_STANDALONE=1 npm run build && npm run test:pilot-supply)
(cd contracts && forge test --offline)
```

兩節點實測另須核對初次啟動、停止後重新建立容器、錯誤包裝鑰拒絕、跨鏈拒絕、30 筆部署收據及超過 128 塊後的狀態回查。單機演練無法代替 Caloud 的實際回執和使用者 Passkey 核准。
