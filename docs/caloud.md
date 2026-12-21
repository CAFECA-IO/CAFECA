# 在 Caloud 部署 CAFECA

若要讓 production 承接既有 `cafeca.io`，請先看[環境遷移](production-migration.md)和[維運驗收表](production-migration-runbook.md)。目標需保留空白的業務資料卷，移交前不建立管理員、不套用合約。未在兩端配置限時配對時，移交控制入口預設關閉。

## 匯入與驗證

1. 在 [Caloud](https://caloud.tw/guide#import) 選「匯入專案」，指定 `CAFECA-IO/CAFECA` 和含有本設定的分支。**根目錄留空**。平台會從 [`.caloud/compose.yml`](../.caloud/compose.yml) 讀取設定，以 `app/` 為 Docker 建置目錄。
2. 確認對外服務為 **`app`、TCP `10002`**，由 Edge 提供 HTTPS。`cron` 和 `borg-node` 僅在內網執行。選「先停後啟」，每個環境只跑一份錢包服務，避免兩個程序同時改寫 JSON 檔。
3. 保留 `app-data:/app/data`、`app-data-2:/app/deployments`、`app-data-3:/app/models`。首次匯入時保留組態中的卷名。現有環境以原掛載為準，避免重建或遮蔽資料。移交另用 `migration-control:/app/migration-control` 與 `app-data-next:/app/data-next`。啟用後，目標持續以控制卷選擇候選卷內的正式目錄。不要卸載任一卷。節點離線時選「不自動搬移」，避免在其他節點以空卷啟動。
4. 按「驗證」。[驗證設定](../.caloud/verify.yml) 在 Node.js 24.22.1 下以 npm 鎖檔安裝依賴，產生 Next.js 路由型別，執行型別檢查、測試與 ESLint，再檢查首頁、開戶、後台、條款、登入探索文件、OAuth 和 SDK。PR 驗證不需要正式私鑰。`CALOUD_ENV=verify` 時暫停節點同步、背景工作與排程。
5. 在「發布 → 全部紀錄與回滾」選擇通過驗證的 commit，按「部署到 staging」。以 staging 網址核對下列設定及驗收項目。若開啟版本標頭，確認 HTTPS 回應的 `X-Caloud-Commit` 等於該 commit 的前七碼。Compose 變更後要重新確認解析結果，變數變更後要重新部署。

**容器健康只代表網站與儲存目錄可用。** 未提供完整合約時，網站可供預覽，`/start` 會提示尚未部署，探索文件回傳 `contracts: null`。驗證與容器啟動都不會自動部署合約。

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
- production 固定由創世開始，沿用已有的 `borg-history`。新空卷透過自己的 P2P 節點預取各週期與尾段，再由節點逐塊執行。`--archive` 不保證永久保存每一高度的歷史狀態。使用 `cd app && npm run migration:history` 核對第 235 塊以來的日誌、收據與近期共同高度的合約。
- 每次 Caloud 發布會將 `CALOUD_DEPLOYED_AT` 帶入跟隨節點的 `CAFECA_PEER_DEPLOYMENT`。即使節點映像與程式版本相同，也會等 app 健康後用原卷重新撥號。c054 在中繼容器更換後可能持續停留在零連線。若中繼意外重啟後未恢復，請保留所有卷，在 Caloud 重新部署同一版本並核對兩次確認高度。管理後台套用合約時只重啟 Next.js 子程序，中繼不受影響。
- staging 新卷由[啟動程式](../app/scripts/borg-bootstrap.mjs)向指定瀏覽器核對創世與已確認週期末的快照。也可在首次啟動前指定已獨立核對的 `BORG_CHECKPOINT=高度:0x區塊雜湊`，高度須為 14,400 的正整數倍。既有節點重啟仍使用本地資料。
- 自動模式首次啟動或舊卷首次升級時，[預取程式](../app/scripts/borg-prefetch.mjs) 從區塊瀏覽器取得週期索引與分段起點，再透過內網 `borg-node:8556` 讓自己的節點以 P2P 批次取得資料並核對 CID，減少逐塊等待的時間。最多同時兩批，每批最多 64 筆。指定 `BORG_BOOTNODE` 時略過預取。staging 人工指定 `BORG_CHECKPOINT` 時也略過。
- 預取結束（含失敗）會寫入 `prefetched`。每個同步起點僅執行一次，production 最多等候 80 分鐘，staging 最多等候 12 分鐘，接著關閉暫用服務，以原生同步驗證快照及後續區塊。正常模式只在內網提供 RPC 8555 和監控 9017，關閉 `--rpc-storage`。切勿以標記或容器啟動判斷同步完成，請依下方步驟驗收。
- 使用快照時，事件自同步起點的下一塊起可查。匯入錢包合約前核對真實的 `startBlock`。需要更早事件時，先還原含相應歷史的 `borg-data` 和同步設定，或在獨立空卷以 `BORG_CHECKPOINT=genesis` 嘗試從頭同步並驗證完整性。不要提高部署起始高度來略過遺漏事件。
- 預設[同步程式](../app/scripts/borg-peer.mjs) 只連到已核對 Peer ID 的測試網節點。每次撥號生成新隨機值，限定測試網用 HTTPS 回查指定環境的 `/api/rpc/peer`，只公開短效摘要，沒有握手時回 404。更換 Caloud 主機名稱前必須同步變更[入口允許的來源](../deploy/borg-testnet/peer.py)。新專案可用 `BORG_BOOTNODE` 指定可直連的完整 multiaddr，含 `/p2p/<PeerID>`，此時不啟動 HTTPS 同步入口。

### 驗收與故障處理

1. 在 Caloud 確認 `borg-node` 已啟動。首次同步時，等到 production 從創世完成重播或 staging 完成快照，再等節點追上最新區塊。每次重新部署均保留原卷。
2. 在「設定 → 合約地址」查看高度、最終確認、連線及可查事件範圍。讀取 `GET /api/rpc/health`，須同時看到 `source=project`、`status=ready`、`chainId=28222`、`peers>0`。相隔兩個出塊時間再讀，高度應前進。以 `eth_getBlockByNumber` 對照[區塊瀏覽器](https://borg-explorer.caloud.tw) **同一高度**的雜湊。
3. 對 `/api/rpc` 呼叫 `eth_getCode` 查詢協定地址 `0x000000000000000000000000000000000000b046`。瀏覽器只可讀，含寫入方法的整批請求會被拒絕。CAFECA 的錢包、存證、地址驗證及 Borg 代送使用內網 RPC。使用者自行執行的外部 `droned` 登記指令需要可送出已簽交易的鏈端點，沿用網路公布的 RPC。
4. 斷線、創世不符、超過 60 秒沒有新區塊或未完成最終確認時，鏈上操作暫停，RPC 回 503。登入和後台仍可用。先查 `app` 的同步連線、`borg-node` 的快照與網路狀態，再檢查 Caloud 網域和資料卷。回滾時選用對應版本的映像與 Compose，保留所有資料卷。移交後不可直接改回舊資料目錄或舊版映像。切回採用外部 RPC 的舊版前須確認該端點受信任。

## 合約與環境設定

在專案的[環境變數](https://caloud.tw/guide#vars) 分頁填入執行期變數。自建的 `app` 會取得專案變數，`cron` 只取得環境名稱及排程密鑰。**staging 會沿用未覆寫的 production 變數**，啟用前逐一核對網域、合約、私鑰、HSM 和外部服務。不要將秘密放在 Docker 建置參數、`NEXT_PUBLIC_*` 或 Git。

| 用途 | 設定 |
| --- | --- |
| 網址 | 預設用 `CALOUD_ORIGIN`。自訂 `PUBLIC_ORIGIN` 時填實際 HTTPS 來源，含協定、不含路徑。請在註冊 Passkey 之前確定長期使用的網域。 |
| 工作階段與排程 | 新環境預設由平台產生 `CALOUD_GEN_SESSION_SECRET`、`CALOUD_GEN_CRON_SECRET`。可用 `SESSION_SECRET`、`CRON_SECRET` 覆寫。搬移既有資料必須沿用原本的 `SESSION_SECRET`，它也用來保護 DropHere 和 Borg 金鑰。若需跨專案還原，自行保管並填入原值，平台產生的值無法讀回。 |
| 網路與合約 | 映像預設使用 `borgchain`，chain ID 為 `28222`。Compose 以 `CAFECA_BORG_NODE=1` 固定內網節點，優先於舊的 `RPC_URL`、`BORG_RPC_URL`、`PUBLIC_RPC_URL` 和後台設定。對外公布本站的 `/api/rpc`。在[管理後台設定合約地址](#管理後台設定合約地址)。未儲存過後台版本時仍可由 `CAFECA_DEPLOYMENT` 提供公開 JSON。 |
| 錢包與存證 | 依該環境原有金鑰設定 `DEPLOYER_PRIVATE_KEY`、`PAYMASTER_SIGNER_KEY`、`GUARDIAN_ROOT_KEY`、`GUARDIAN_SEED`、`ANCHOR_PRIVATE_KEY`。發卡、票券與支付功能另需對應的 `CARD_ISSUER_KEY`、`MERCHANT_KEY`、`VISA_OPERATOR_KEY`。 |
| 實名與管理 | 原型環境使用 `KYC_SIGNER_KEY`、`KYC_PAIRWISE_KEY` 和 `DISCLOSURE_SIGNING_KEY`。後台首次使用請見[註冊首位管理員](#註冊首位管理員)，可在設定合約前完成。 |
| 外部服務 | Email 驗證與通知需 `SMTP_URL`、`MAIL_FROM`。聊天可設定 `DROPHERE_URL`，帳號刪除通知需與 DropHere 共用 `DROPHERE_WEBHOOK_SECRET`。 |

### 註冊首位管理員

1. 先讓 staging 完成第一次部署，確認「專案設定 → Staging」中顯示的 HTTPS 網址，並核對 `/.well-known/cafeca-configuration` 的 `issuer`。網域會影響後續登入。正式環境需另行設定。
2. 在可信任的本機進入 `app/`，執行 `npm run admin:setup -- https://你的網站網域`。指令會生成一組限時 24 小時的隨機碼，原碼只存入目前使用者可讀寫的暫存檔。終端會列出檔案路徑、期限和 `CAFECA_ADMIN_SETUP` 的驗證設定。
3. 開啟 Caloud 的「環境變數」，選定 **staging**，新增 `CAFECA_ADMIN_SETUP`，值只填指令輸出等號後的內容。請勿將原碼放進 Caloud、網址、Git、建置參數或聊天紀錄。重新部署同一 staging 版本，保留原資料卷與工作階段密鑰。
4. 在自己的裝置開啟同一網域的 `/admin`，輸入姓名與檔案中的註冊碼。按「驗證註冊碼」，確認後再按「建立 Passkey 並完成註冊」。若瀏覽器內嵌視窗無法建立金鑰，請在支援 Passkey 的瀏覽器直接開啟該網址。
5. 確認能以這把後台 Passkey 再次登入，再刪除本機註冊碼檔案。已有人員時會關閉首位註冊，其他人請從「人員管理」邀請。可清除該環境的 `CAFECA_ADMIN_SETUP` 並重新部署。若已開啟正式模式且移除了所有首次註冊設定，請同時設 `CAFECA_ALLOW_NO_BOOTSTRAP=1`。

**常見問題**　未設定時會顯示「尚未設定首位管理員」。註冊碼過期、遺失或網址不符時，請在正確的環境重新產生、替換驗證設定並部署。既有環境仍可用 `KYC_REVIEW_TOKEN` 當註冊碼。設定了 `CAFECA_ADMIN_SETUP` 時只接受該設定，過期也不回退。Caloud 自動產生的密鑰無法讀回，請勿用於需要手動輸入的註冊碼。

### 管理後台設定合約地址

1. 以具備 `admin` 角色的人員 Passkey 登入，開啟「設定 → 合約地址」(`/admin/contracts`)。確認網域、環境、網路及使用中版本。已有設定時先匯出 JSON，另備份整個資料卷。切換前避開簽章、上鏈及維護工作。
2. 選取該環境最後產生的 `deployments/<network>.<env>.json`，或貼上 `CAFECA_DEPLOYMENT=…` 整行。也可「編輯目前設定」逐欄修正。匯入會取代整份草稿，請核對選填合約是否被移除。**只提供公開部署資料**，金鑰、RPC 憑證及 HSM 設定留在伺服器。
3. 按「驗證並預覽」。伺服器使用自己的 RPC，核對鏈 ID、創世區塊及起始高度，在同一高度檢查每個地址的程式碼和已知合約關聯。沒有 `genesisHash` 時會從鏈上帶入。逐欄比對新舊值，並與可信的部署紀錄、簽章者及營運權限交叉核對。這項唯讀檢查無法證明合約來源或所有權。
4. 按「確認套用」，填寫變更原因並輸入鏈 ID。若將相同的環境設定移交後台，選「轉由後台管理」。伺服器會重新驗證，五分鐘內有效。另一位管理者先儲存、程式碼改變或驗證過期時需重新預覽。
5. 等待畫面顯示新版已生效。Caloud 使用 [容器啟動程式](../app/scripts/serve.mjs) 依序停止舊程序及啟動新程序，期間可能短暫中斷連線。直接執行 `next dev`、`next start` 或 `node server.js` 時須自行重啟。若畫面仍顯示等待，先重新整理核對版本，再檢查服務日誌與資料卷。開啟中的錢包需重新載入，第三方 SDK 也可能保留快取。
6. 核對 `/.well-known/cafeca-configuration` 和錢包首頁。只有整條鏈重置或重建合約時，才依[鏈重置復原](chain-reset.md)檢查 `/admin/chain`。套用地址本身不會發送交易。正常背景工作會於啟動後恢復，可能繼續處理待上鏈項目。

**來源與復原**　每個環境使用獨立資料卷。啟動時優先載入目前資料目錄下的 `contracts-<network>.json`，未建立時才讀 `CAFECA_DEPLOYMENT` 或本機部署檔。檔案損壞會中止啟動，此時請由同環境的備份還原。切勿刪除資料卷來切換版本。操作可從稽核紀錄 `contracts.approve` 追查。若需回復，從最近 10 個歷史版本中載入草稿，再次驗證並套用為新版本。此操作只切換地址，不會撤銷交易或還原資料庫。鏈重置後不能直接套用舊創世區塊的部署檔。

**獨立合約**　只部署通用存證、多簽或共同帳戶時可匯入 `deployed: false` 的獨立部署檔，此時探索文件仍回傳 `contracts: null`。錢包啟用後，請編輯目前設定或匯入包含全部錢包欄位的部署檔。ERC-7739 停止開戶請只移除 `factory3`，保留已升級身分需要的驗證合約。

**同步影響**　金鑰目錄與恢復事件的同步進度會比對兩代驗證合約。已使用 `keyring2` 的環境首次升級到這個版本時會從起始區塊重掃一次，請預留同步時間。只停用 `factory3` 不會改變同步進度。

**智能代理**　主人合約工廠使用獨立的 Borg 設定。前往 `/admin/borg` 的「主人合約工廠 → 匯入地址」，核對協定、鏈 ID 與地址推導結果，確認後立即生效。已有會員主人合約或由 `BORG_OWNER_FACTORY` 固定時不得更換。只有按「部署」才會使用代送錢包建立新工廠。

### 已有部署或新建合約

- 已有錢包環境請沿用對應的合約 JSON、服務金鑰和資料備份。重新部署網站不需要重建合約。
- 僅在**新建鏈上環境**時使用 [app/scripts/deploy.ts](../app/scripts/deploy.ts)。在獨立的工作副本內指定 `CAFECA_ENV=staging` 或 `production`，只放該環境的金鑰檔。腳本在目標帳戶無餘額時會搜尋其他 `.env*`，可能選到另一個有餘額的部署者。執行前先確認部署者、資金與權限。
- 完整部署需要網路的 `create3Factory`。若尚未設定，先核對既有工廠與專用部署金鑰，只有首次建立工廠才使用 `npm run deploy -- --create3-factory`。完整部署用 `npm run deploy`，另需通用存證時才追加 `npm run deploy -- --cafeca-anchor`。這些操作會發送交易。以最後的 `app/deployments/<network>.<env>.json` 為準，確認 `deployed` 為 `true` 且位址齊全。

### 正式模式

Caloud 的環境名稱與錢包的正式模式分開設定。正式服務需明確設 `CAFECA_MODE=production`，並符合[上線檢查](../app/src/server/mode.ts)。使用 `KEY_BACKEND=pkcs11` 時，映像包含 Node.js 的 `pkcs11js`，仍須在 [Dockerfile](../app/Dockerfile) 的 runtime 階段安裝相容的 HSM 廠商函式庫，確認容器可連線到裝置或服務。依 [HSM 設定](../app/README.md) 填入 `PKCS11_MODULE`、`PKCS11_TOKEN_LABEL`、`PKCS11_PIN` 與 KYC、資料調閱及 pairwise 金鑰標籤。不要把 PIN、用戶端私鑰或正式環境設定放進映像。

## 驗收與維運

- 讀取 `https://<網域>/.well-known/cafeca-configuration`，確認 `issuer`、`chain.id`、`chain.rpc` 與該環境的 `contracts.factory`、`contracts.keyring`。以 staging 帳號完成 Passkey 登入及一次重新部署，確認資料保留。
- `cron` 約每五分鐘同步身分恢復，臺灣時間 03:17 起查法人、03:41 起執行維護。未帶密鑰的 `POST /api/maintenance` 應回 401。檢查日誌、存證佇列和排程結果，留意 staging 休眠期間工作會暫停。
- 建置需能下載 npm、Debian、Google Storage 和 Hugging Face 資源。檢查建置記錄有無模型下載失敗，缺少後台模型會轉人工複核。預備環境可執行 `node scripts/probe.mjs` 檢查對外連線。
- 建置階段用完整的 Node Bookworm 映像編譯 `pkcs11js`，執行階段用 slim 映像。若 Runner 回報 `unable to make backup link`，先確認建置階段沒有在 slim 映像上安裝編譯器並觸發 `libc6` 升級。
- 升級前備份 `app-data` 並確認能還原。回滾程式不會回滾資料或鏈上交易。

原有的手動 App 流程仍可用 [deploy/caloud/compose.yml](../deploy/caloud/compose.yml) 與 [GHCR 工作流程](../.github/workflows/caloud-image.yml)。該流程只引用已發布的映像，環境變數需依該份 Compose 明確傳入。
