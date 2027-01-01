# 在 Caloud 部署 CAFECA

本頁說明新站部署。舊站配對、演練及雙卷切換已[獨立封存](archive/legacy-migration.md)。既有環境若曾啟用移交，請先確認原始掛載與停寫狀態，不可直接套用新設定。

**先確認站台和實際掛載。** 在原專案保留已核准的啟動命令和 `app-data-v2`。新站從[開站操作手冊](caloud-operations.md)開始，先核對備份、卷和站台用途，正式用途可採個人憑證名冊，以一位管理員和兩把已驗證的 Passkey 開站。單人試辦則由原認領人依[專用流程](caloud-pilot.md)完成備援與站外名冊核准。需要私密登入時，在有會員或業務資料之前先核准安裝目錄。禁止用空檔覆蓋原卷。

[網站部署及設定合約](caloud-web-deployment.md)另需簽署授權、分開的交付卷、無網路簽署容器和常駐派送服務。提交程式或套用預設 Compose 不會單獨開啟這個權限。

若既有專用鏈試辦站已完成合約設定，請看[讓 Caloud 自動發布網站](caloud-website.md)。保留專案已核對的五服務設定與原資料卷。下方匯入流程適用於新站。

## 匯入與驗證

1. 在 [Caloud](https://caloud.tw/guide#import) 選「匯入專案」，指定 `CAFECA-IO/CAFECA` 和含有本設定的分支。**根目錄留空**。平台會從 [`.caloud/compose.yml`](../.caloud/compose.yml) 讀取設定，以 `app/` 為 Docker 建置目錄。
2. 確認對外服務為 **`app`、TCP `10002`**，由 Edge 提供 HTTPS。`cron` 和 `borg-node` 僅在內網執行。選「先停後啟」，每個環境只跑一份錢包服務，避免兩個程序同時改寫 JSON 檔。
3. 保留 `app-data:/app/data`、`app-data-2:/app/deployments`、`app-data-3:/app/models`。首次匯入時保留組態中的卷名。現有環境以原掛載為準，避免重建或遮蔽資料。新站只使用一個業務資料目錄，請保留舊卷及備份。
4. 按「驗證」。[驗證設定](../.caloud/verify.yml) 在 Node.js 24.22.1 下以 npm 鎖檔安裝依賴，產生 Next.js 路由型別，執行型別檢查、測試與 ESLint，再檢查首頁、開戶、管理員登入、邀請、人員管理、開站檢查、條款、公開設定、OAuth、機構管理、安全及隱私頁。PR 驗證不需要正式私鑰。`CALOUD_ENV=verify` 時暫停節點同步、背景工作與排程。
5. 在「發布 → 全部紀錄與回滾」選擇通過驗證的 commit，按「部署到 staging」。以 staging 網址核對下列設定及驗收項目。若開啟版本標頭，確認 HTTPS 回應的 `X-Caloud-Commit` 等於該 commit 的前七碼。Compose 變更後要重新確認解析結果，變數變更後要重新部署。

**容器健康只代表網站與儲存目錄可用。** 機構登入、鏈上帳戶及 BORG 代理各有自己的啟用條件。未開啟私密登入時，探索文件會回報 `enabled: false`。

### 本機重現無私鑰驗證

在儲存庫根目錄執行。用 `--project-directory .` 讓 Docker Compose 和 Caloud 一樣從根目錄解析 `./app`。以下使用獨立專案名稱與臨時密鑰，結束時只刪除這次的測試容器、網路與資料卷。

```sh
(
  set -e
  export CALOUD_ENV=verify CALOUD_ORIGIN=https://verify.example.invalid
  export CALOUD_GEN_SESSION_SECRET="$(openssl rand -hex 24)"
  export CALOUD_GEN_CRON_SECRET="$(openssl rand -hex 24)"
  unset SESSION_SECRET CRON_SECRET PUBLIC_ORIGIN
  project="cafeca-verify-$(openssl rand -hex 6)"
  cafeca_verify() {
    docker compose --env-file /dev/null --project-directory . -p "$project" -f .caloud/compose.yml "$@"
  }
  trap 'cafeca_verify down --volumes' EXIT
  cafeca_verify up --build --wait
  cafeca_verify exec -T cron curl -fsS http://app:10002/.well-known/cafeca-configuration
)
```

## BorgChain 自有節點

Caloud 的 staging 和 production 各有一個 `borg-node`，使用同一條 Borg 測試網（28222）並各自保存狀態。節點不持有驗證者、錢包或平台金鑰，不挖礦、不投票。c054 的 `validator` 子命令不帶 `--key` 時是跟隨節點。部署請選 Linux amd64 主機。

```mermaid
flowchart LR
  Browser[錢包與第三方網站] -->|唯讀 /api/rpc| App[CAFECA app]
  Admin[合約後台] -->|驗證與預覽| App
  App -->|內網 JSON-RPC 8555| Node[borg-node]
  App -->|健康檢查 9017| Node
  Node -->|libp2p 連到 app 的 4721| Peer[容器內同步入口]
  Peer -->|HTTPS Upgrade| Filter[borg-testnet rpc-filter]
  Filter -->|核對一次性摘要| App
  Filter -->|固定 TCP 4720| Source[測試網出塊節點]
  Node --- Volume[(borg-data)]
```

### 啟動與信任範圍

- 只公開 `app:10002`。保留 `borg-data` 和 `borg-bootstrap` 供 staging 使用及保全原 production 快照。production 使用 `borg-history:/history` 以及 `borg-history-init:/history-init:ro`，app 從 `/app/borg-history-init` 寫入公開創世、起點和預取標記。每個環境的卷與節點金鑰分離。驗證沙箱不參與 P2P。
- [公開創世檔](../app/scripts/borg/genesis.json) 來自[測試網](https://borg-rpc.caloud.tw/.well-known/borgchain-genesis.json)，檔案 SHA-256 為 `4db4c62f351798f2dc8cfc95f4e617bf2cee8838e941cb0dbc36efa18af1837f`。執行時另比對第 0 塊雜湊 `0x57cf525af680a42954a35840de02baafba1521e5a4136a17f1f857108d22bc6c`。遇到鏈重置，先核對新鏈和部署資料，切勿跳過檢查。
- production 固定由創世開始，沿用已有的 `borg-history`。新空卷透過自己的 P2P 節點預取各週期與尾段，再由節點逐塊執行。`--archive` 不保證永久保存每一高度的歷史狀態。 以節點健康頁和後台查核保留範圍、最終高度及部署合約的起始區塊。
- 每次 Caloud 發布會將 `CALOUD_DEPLOYED_AT` 帶入跟隨節點的 `CAFECA_PEER_DEPLOYMENT`。即使節點映像與程式版本相同，也會等 app 健康後用原卷重新撥號。c054 在中繼容器更換後可能持續停留在零連線。若中繼意外重啟後未恢復，請保留所有卷，在 Caloud 重新部署同一版本並核對兩次確認高度。管理後台套用合約時只重啟 Next.js 子程序，中繼不受影響。
- staging 新卷由[啟動程式](../app/scripts/borg-bootstrap.mjs)向指定瀏覽器核對創世與已確認週期末的快照。也可在首次啟動前指定已獨立核對的 `BORG_CHECKPOINT=高度:0x區塊雜湊`，高度須為 14,400 的正整數倍。既有節點重啟仍使用本地資料。
- 自動模式首次啟動或舊卷首次升級時，[預取程式](../app/scripts/borg-prefetch.mjs) 從區塊瀏覽器取得週期索引與分段起點，再透過內網 `borg-node:8556` 讓自己的節點以 P2P 批次取得資料並核對 CID，減少逐塊等待的時間。最多同時兩批，每批最多 64 筆。指定 `BORG_BOOTNODE` 時略過預取。staging 人工指定 `BORG_CHECKPOINT` 時也略過。
- 預取結束（含失敗）會寫入 `prefetched`。每個同步起點僅執行一次，production 最多等候 80 分鐘，staging 最多等候 12 分鐘，接著關閉暫用服務，以原生同步驗證快照及後續區塊。正常模式只在內網提供 RPC 8555 和監控 9017，關閉 `--rpc-storage`。切勿以標記或容器啟動判斷同步完成，請依下方步驟驗收。
- 使用快照時，事件自同步起點的下一塊起可查。匯入錢包合約前核對真實的 `startBlock`。需要更早事件時，先還原含相應歷史的 `borg-data` 和同步設定，或在獨立空卷以 `BORG_CHECKPOINT=genesis` 嘗試從頭同步並驗證完整性。不要提高部署起始高度來略過遺漏事件。
- 預設[同步程式](../app/scripts/borg-peer.mjs) 只連到已核對 Peer ID 的測試網節點。每次撥號生成新隨機值，限定測試網用 HTTPS 回查指定環境的 `/api/rpc/peer`，只公開短效摘要，沒有握手時回 404。更換 Caloud 主機名稱前必須同步變更[入口允許的來源](../deploy/borg-testnet/peer.py)。新專案可用 `BORG_BOOTNODE` 指定可直連的完整 multiaddr，含 `/p2p/<PeerID>`，此時不啟動 HTTPS 同步入口。

### 驗收與故障處理

1. 在 Caloud 確認 `borg-node` 已啟動。首次同步時，等到 production 從創世完成重播或 staging 完成快照，再等節點追上最新區塊。每次重新部署均保留原卷。
2. 讀取 `GET /api/rpc/health`，須有 `source=project`、`status=ready`、`chainId=28222`、`peers>0`、`historyBase=0`。依[節點復原程序](../deploy/caloud/borg-recovery.md)確認持續跟隨。開站另要求 `stable=true`、`stableSeconds>=300`。用 `eth_getBlockByNumber` 對照[區塊瀏覽器](https://borg-explorer.caloud.tw)同高雜湊，確認高度持續前進。
3. 對 `/api/rpc` 呼叫 `eth_getCode` 查詢協定地址 `0x000000000000000000000000000000000000b046`。瀏覽器只可讀，含寫入方法的整批請求會被拒絕。CAFECA 的錢包、存證、地址驗證及 Borg 代送使用內網 RPC。使用者自行執行的外部 `droned` 登記指令需要可送出已簽交易的鏈端點，沿用網路公布的 RPC。
4. 斷線、創世不符、超過 60 秒沒有新區塊或未完成最終確認時，鏈上操作暫停。恢復後要重建連續五分鐘佐證。後台和既有會員的本站 Passkey 登入可用，第三方私密登入各範圍一律暫停。先查 `app` 和 `borg-node` 日誌、內網和掛載，保留原節點與金鑰。回滾須匹配映像、設定、資料版本與核准紀錄。

## 合約與環境設定

在專案的[環境變數](https://caloud.tw/guide#vars)分頁只放非機密設定、公開信任根及限時簽核憑據。**staging 可能沿用未覆寫的 production 變數**，手動驗證也可能收到自訂值。上線前核對實際掛載與注入邊界，尤其是 HSM、簽署及登入密鑰。切勿把秘密放在 Docker 建置參數、`NEXT_PUBLIC_*`、Git 或一般共用變數。未建立獨立安全通道前停用相應功能。

| 用途 | 設定 |
| --- | --- |
| 網址 | 認領時 `CALOUD_ORIGIN`、`PUBLIC_ORIGIN` 與 `CAFECA_STATION` 的 HTTPS 來源須完全一致。暫用 `*.caloud.tw` 只接受 `pilot`。RP ID 使用完整主機名。 |
| 工作階段與排程 | `SESSION_SECRET` 和 `CRON_SECRET` 各自獨立，亦可由平台產生。設定 `CAFECA_RECORD_SECRET` 後不得以工作階段密鑰替代。換鑰時先離線驗證資料可重開。 |
| 網路與合約 | 映像預設 `borgchain`，chain ID 為 `28222`。`CAFECA_BORG_NODE=1` 固定內網節點。託管站只載入經核准的合約版本。[網站部署](caloud-web-deployment.md)使用核准名冊、固定計畫及完整收據。舊一般名冊保留雙人核准。兩者均忽略 `CAFECA_DEPLOYMENT` 與本機檔案。 |
| 錢包與存證 | 代送 `OPERATOR_PRIVATE_KEY`、存證 `ANCHOR_PRIVATE_KEY` 須分離，部署者私鑰不進網站。代付、復原分別核對 `PAYMASTER_SIGNER_KEY`、`GUARDIAN_ROOT_KEY` 與 `GUARDIAN_SEED`。 |
| 發卡、票券與支付 | 只在啟用相應功能時配置專用的 `CARD_ISSUER_KEY`、`MERCHANT_KEY`、`VISA_OPERATOR_KEY`，同樣需要執行期機密隔離。 |
| 實名與管理 | 原型僅用於開發。正式簽發配置 `PKCS11_KYC_SIGNER_LABEL`。管理者見[註冊首位管理員](#註冊首位管理員)。 |
| 機構登入 | 預設關閉。依名冊類型走[受限初始化](caloud-operations.md#建立私密目錄)。驗收通過前僅核准的三個測試帳戶可以試辦。機構密鑰、站台密鑰與簽章端都要分離。 |
| 外部服務 | Email 驗證與通知需 `SMTP_URL`、`MAIL_FROM`。聊天可設定 `DROPHERE_URL`，帳號刪除通知需與 DropHere 共用 `DROPHERE_WEBHOOK_SECRET`。 |

### 註冊首位管理員

1. 依[準備站台](caloud-operations.md#準備站台)取得外部雙簽認領摘要。Caloud 不接受 `admin:setup` 的第一版驗證碼或 `KYC_REVIEW_TOKEN`。已有人員、停寫、錯卷、無法確認新站時停止。
2. 在 `/admin` 先確認網站名稱和 HTTPS 網址。輸入一次性認領碼。用裝置建立後台專用 Passkey，再以同一把登入以完成認領。取消第二步時可在期限內繼續。首位只有 `admin`。
3. 移除 `CAFECA_ADMIN_SETUP`，正式模式依手冊設定 `CAFECA_ALLOW_NO_BOOTSTRAP=1`。核對重啟後認領仍關閉，一般流程再於 `/admin/staff` 邀請另一位管理員。兩人各完成備援裝置和獨立登入。到 `/admin/activation` 查看指紋及待辦，交保管人分別確認名冊。

### 管理後台設定合約地址

從 `/admin/contracts` 查看現況，使用 `/admin/activation` 匯入簽章清單。先比對版本、同鏈證明、程式、治理及權限。啟用 `web-v1` 時由同一位管理員用不同 Passkey 提案及確認，站台自動部署、核對收據。核准套用後等待自動重載、重掃事件，再從瀏覽器讀回確認。原始 JSON、任意 RPC 或單人覆寫不能套用到託管站。主人合約工廠另行核准，詳見[合約流程](caloud-operations.md#核對與套用合約)。

### 已有部署或新建合約

優先查驗現有部署。需新建時使用[隔離工單](caloud-operations.md#確定需要新建時)，先取得預算及治理授權，另行檢查並執行交易。網站不保管部署私鑰，交易完成後仍需重新匯入。測試網 BOLT 也會實際消耗，不要因缺少設定就重送。

### 正式模式

Caloud 的環境名稱與錢包的正式模式分開設定。正式服務需明確設 `CAFECA_MODE=production`，並符合[上線檢查](../app/src/server/mode.ts)。使用 `KEY_BACKEND=pkcs11` 時，映像包含 Node.js 的 `pkcs11js`，仍須在 [Dockerfile](../app/Dockerfile) 的 runtime 階段安裝相容的 HSM 廠商函式庫，確認容器可連線到裝置或服務。依 [HSM 設定](../app/README.md) 配置 `PKCS11_MODULE`、`PKCS11_TOKEN_LABEL`、`PKCS11_PIN` 與 KYC、登入、資料調閱的獨立標籤。私密登入已停用舊 pairwise 金鑰及標籤。不要把 PIN、用戶端私鑰或正式環境設定放進映像或共用變數。

## 驗收與維運

從儲存庫根目錄執行 `node deploy/caloud/observe.mjs "$SITE" "$COMMIT7" --stable` 檢查共用鏈。專用鏈 13303498 需加上 `--dedicated-genesis "$APPROVED_GENESIS"`，使用已核准的創世區塊雜湊。依[公開檢查](caloud-activation.md#怎麼驗證這份設計)分別確認版本、節點、管理入口、錢包、註冊入口及私密登入。受限站台可能同時為節點已穩定和功能未啟用，須逐項解讀。驗收機構由兩個獨立後端使用[私密登入 SDK](integration.md)執行。

- 查 `/.well-known/cafeca-configuration`，停用時應為 `enabled: false`。啟用後核對 `issuer`、模式 A、授權與公鑰端點，不應包含鏈、錢包合約或簽章通道。核對原 Passkey、管理角色、機構代號與撤權。合約從後台檢查。
- `cron` 約每五分鐘同步身分恢復，臺灣時間 03:17 起查法人、03:41 起執行維護。未帶密鑰的 `POST /api/maintenance` 應回 401。檢查日誌、存證佇列和排程結果，留意 staging 休眠期間工作會暫停。
- 建置需能下載 npm、Debian、Google Storage 和 Hugging Face 資源。檢查建置記錄有無模型下載失敗，缺少後台模型會轉人工複核。預備環境可執行 `node scripts/probe.mjs` 檢查對外連線。
- 建置階段用完整的 Node Bookworm 映像編譯 `pkcs11js`，執行階段用 slim 映像。若 Runner 回報 `unable to make backup link`，先確認建置階段沒有在 slim 映像上安裝編譯器並觸發 `libc6` 升級。
- 升級涉及開站或業務狀態時，備份實際掛載的業務卷、控制紀錄、設定及稽核，先驗證能隔離還原。映像回滾無法撤回資料變更或鏈上交易。

原有的手動 App 流程仍可用 [deploy/caloud/compose.yml](../deploy/caloud/compose.yml) 與 [GHCR 工作流程](../.github/workflows/caloud-image.yml)。該流程只引用已發布的映像，環境變數需依該份 Compose 明確傳入。

手動 App 請對照[範本](../deploy/caloud/.env.example)與[身分服務設定](identity-services.md)。預設關閉機構登入。啟用前須備妥相符的站台紀錄與核准目錄。正式環境需 `CAFECA_MODE=production` 及 `KEY_BACKEND=pkcs11`，另確認 HSM 驅動、連線與專屬機密注入可用。只填物件標籤無法開通 HSM。未提供隔離機密管道時先保持停用，不得把舊 `KYC_PAIRWISE_KEY`、維護用換鑰資料或私鑰複製到共用變數、建置或測試容器。
