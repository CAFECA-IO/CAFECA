# CAFECA 部署錢包與 BORG 出塊獎勵

## 管理員只看目前任務

在 `/admin/activation` 完成授權、目錄及節點同步檢查後，CAFECA 會讀取已核准的部署帳戶、費用上限和可領獎勵。部署及匯入不需要上傳錢包、私鑰、工單或收據。管理員不必讓瀏覽器保持開啟。

| 狀態 | CAFECA 的動作 | 管理員的動作 |
| --- | --- | --- |
| 餘額足夠 | 等候或顯示核准端交付的工單 | 預覽並核對費用，再用 Passkey 核准 |
| 正在累積獎勵 | 由專用 BORG 驗證席出塊，等候按期結算 | 可離開頁面 |
| 正在領獎 | 確認足以補滿需求後，用獨立代付帳戶觸發一次領款 | 不用轉帳 |
| 已確認無法領足 | 只顯示目前差額的付款 QR Code | 核對鏈、收款地址及金額，掃碼轉帳一次 |
| 交易、節點或證據待查 | 暫停核准並隱藏 QR Code | 等待核對，勿重送或補款 |

網站等待時會自動重新讀取狀態。餘額入帳後自動前往下一步，不會自動核准合約。[網站部署](caloud-web-deployment.md)由同一管理員用兩把不同 Passkey 依序確認，核准後可以離開網頁。其他功能如私密登入的驗收報告有獨立流程。

## 適用範圍與金額

此設計適用於 [CAFECA 專用試辦鏈](caloud-dedicated-borg.md) 13303498。BORG 使用 PoS 出塊，只有被指定的驗證席可為錢包累積獎勵。跟隨節點同步歷史不會取得出塊收入。專用鏈的測試 BOLT 沒有外部價值。結算時間與實際收益以鏈上紀錄為準。

新創世保留第一席的原所有權，將該席的獎勵收款地址指定為 CAFECA 建立的部署錢包。其他席位、使用者錢包、Passkey、站台保管鑰與治理席位不共用該鑰。部署錢包從 0 開始。因為第一筆領款本身要付費，創世只替另一把代付鑰預留 0.0000036 BOLT，不依賴管理員先匯款。

| 用途 | 支出上限（測試 BOLT） |
| --- | ---: |
| 錢包、實名及存證 29 筆，含存款與質押各 0.01 | 0.021954884 |
| 主人合約工廠 1 筆 | 0.00010093605 |
| 上述兩批所需餘額 | 0.02205582005 |
| 獨立代付帳戶首次領款費 | 0.0000036 |
| 含領款費的總上限 | 0.02205942005 |

出塊時，部署錢包也可能收到該區塊的優先費。對帳會分開計算付款總額、優先費收入及餘額變化。優先費會減少下一次需補的差額，不會增加授權支出上限。

實際金額來自當版雙簽計畫，所有支出合計不得超過 0.023 BOLT。第一批之前預留兩批的全部上限。第一批啟用後只檢查第二批。領款合約 `RewardDistributor.claim(1)` 會將該席**全部已結算獎勵**交付鏈上登記的收款人。超出部署需要的餘額留在部署錢包，沒有追加支付或自動轉出權限。代付帳戶的 nonce 固定為 0，轉帳金額為 0，最多 120,000 gas，每 gas 上限 30,000,000 wei。它不會消耗部署者的 nonce。

已運行的鏈保留原創世、地址、金鑰及已決議的工單。沒有 `mining` 授權時不讀取其他席位收益。原部署錢包餘額足夠就沿用核准的簽署端。既有金鑰不會自動轉入新保管卷。出塊獎勵尚未綁定到部署錢包時，不能把原驗證席的收入計入可用餘額。啟用新配置須核對實際節點和授權，不會因更新網頁而改寫既有鏈。

## 何時顯示 QR Code

確認最終區塊與創世、部署地址、預期 nonce、空白合約地址、最新及已確認餘額一致，並確認沒有未決操作。只有存在正差額且符合下列條件之一才可補款。

- 本次發布沒有授權使用該鏈的出塊獎勵。
- 領款期限已過，鏈上時間也已經過期。
- 指定席位已停用，已結算獎勵不足。
- 代付帳戶不足以負擔已核准的首次領款上限。

已核准領獎的方案須由領獎程序先排他記錄切換至補款，網站才顯示 QR Code。領款已送出但回應遺失、來源不明、領獎帳戶遭換綁、網路逾時、費率異常、資料卷失聯或同步中斷時都不得要求轉帳。領獎程序與網站各讀取一次鏈上狀態，簽核時再次驗證。

付款 QR 在瀏覽器本機產生。使用 [EIP-681](https://eips.ethereum.org/EIPS/eip-681) 原生幣請求 `ethereum:<收款地址>@13303498?value=<差額的整數 wei>`。不夾帶合約呼叫、密鑰、工作階段或身份資料。掃碼端必須是能在該專用鏈簽署與送出交易的管理錢包，並已接入核准的節點。網站的公開 RPC 只供查詢。請勿使用一般身分掃描器，也不要為了補款對外開放 RPC。頁籤隱藏或查核結果超過 30 秒就撤下付款碼。截圖本身仍可能被錢包接受，請勿保存、轉傳或重複使用。部分入帳後只顯示剩下的差額。

## 維運端接線

這一節供建置與維運端使用。管理員的瀏覽器只收取狀態與公開摘要，不執行下列工作。使用同一個已核對的 production 映像。每個工作由獨立的容器與帳號權限執行，不使用一般專案變數、容器映像、網頁或 CI 日誌傳遞私鑰。

| 工作 | 專屬掛載與權限 | 唯一可用的錢包包裝鑰 |
| --- | --- | --- |
| 建立或離線簽署部署帳戶 | 獨立卷掛到 `/app/wallet-vault`，建立後唯讀，停用網路 | `CAFECA_DEPLOY_WALLET_WRAP` |
| 建立或使用領獎代付帳戶 | 不同卷掛到 `/app/wallet-vault`，建立後唯讀。領獎另掛 `/app/funding-ledger` 可寫，節點同步證據唯讀 | `CAFECA_REWARD_WRAP` |
| 交付已簽署的工單及清單 | `/app/deployment-inbox` 可寫，停用網路 | 無 |
| 網站 | `/app/deployment-inbox` 與 `/app/funding-ledger` 皆唯讀，不掛任何錢包卷 | 無 |
| 證據與派送 | 僅專案內網、節點同步證據唯讀，派送另有獨立且持久的 nonce 紀錄 | 無 |

持久目錄由對應執行身分擁有，權限 0700，檔案權限 0600。只掛載各自的用途，不能共用包裝鑰或同一錢包卷。`.caloud/compose.yml` 為 app 預留兩個唯讀掛載。`render.mjs` 會在原本無交付卷的自訂專用範本中加入這兩個掛載。只新增交付能力時，既有專用範本可用 `attachDelivery` 核對原摘要後產生更新。各工作需另由已核准的 Runner 提供隔離、專案內網與相應機密。網站本身無權新增容器、產生錢包私鑰或廣播。

### Runner 自動初始化與領獎

[Runner 入口](../deploy/caloud/dedicated/run-wallet.mjs)呼叫[錢包工作程序](../deploy/caloud/dedicated/wallet-jobs.mjs)。只在已有本機 Docker 讀寫權限、Compose 及 runsc 的 Linux Runner 執行。優先使用 `docker compose`，也支援獨立的 `docker-compose`，工作開始後不切換版本。它不替管理員提權，不連遠端 Docker，也不會自己建立新鏈。由發版流程排定兩個時點，開站網頁不呼叫這支工具。

- **創世前**執行一次 `prepare`。先檢查原始角色、金額及沒有已配置的部署者。再依序啟動四個隔離工作，分別建立和讀回部署與代付兩個帳戶。每個帳戶都由自己的容器建立。回傳 `allocation` 及 `digest`。配置採 UTF-8 的 `JSON.stringify(allocation)`，不含換行。核對摘要後才可納入創世套件。
- **兩端創世和發布雙簽核對後**執行一次 `fund`。它以同一份分配、原始公開證明和三把核准公鑰啟動領獎端。在網站之外等待結算，無需管理員開著瀏覽器。回傳 `FUNDED`、`CLAIM_CONFIRMED` 或 `TRANSFER_ONLY`。最後一項只允許網站重新檢查是否能顯示差額。
- 任何工作中斷都需先對照實際卷與已確認交易。`HOLD CHECK_WALLET_JOB` 不表示尚未產生金鑰或尚未送出交易。不得自動清卷、重建或重送。

**輸入與隔離**　以公開 JSON 的原始位元組作為標準輸入，由審核端另外提供該份資料的 SHA-256。協調程式只處理公開資料。領獎與部署簽署工作在各自的容器內解封對應私鑰。使用 `node deploy/caloud/dedicated/run-wallet.mjs <prepare|fund> <已核對的摘要>`。兩次輸入都包含 `namespace`（原專案 Compose 名稱）、`station`（公開的試辦站設定物件）、`commit`、`image`（本機映像 ID 的 64 碼內容）與 `anchor`。

| 階段 | 其他公開輸入 | 必要的外部資源 |
| --- | --- | --- |
| `prepare` | `base` 含 `chain`、`source`、`sha256`、`accounts`、`amounts`，尚無部署地址或部署額度 | `cafeca-vault-deploy` 與 `cafeca-vault-claim` 兩個獨立空卷。四次工作皆無網路 |
| `fund` | `allocation`、`allocationDigest`、含兩份簽章的 `release`、`signers`（`contract`、`worker`、`acceptance`） | 代付卷及 `borg-cafeca-evidence` 唯讀，`cafeca-reward-status` 可寫，僅專案 `default` 網路 |

各卷與網路的完整名稱以 `<namespace>_` 開頭。包含交付卷 `cafeca-orders` 在內的持久卷應事先由 Runner 配置正確擁有者及權限。工作程序不會在掛載缺失時自動改用新卷。機密供應端在受保護的記憶體檔案系統 `/run/cafeca/<namespace>/<anchor>/` 以 UID 1000、0400 準備獨立的 `cafeca-deploy-wrap` 與 `cafeca-claim-wrap`。每份為 32 個隨機位元組的 64 碼小寫十六進位表示，或 Caloud 的 32 碼隨機英數值。檔案只供對應工作唯讀掛入 `/run/secrets/`，不可放入映像或一般專案變數。混用掛載與環境值時會中止。包裝鑰與錢包加密卷分開復原，網站與備份均不得持有兩者的組合。

### 隔離工作與後續簽核

採用 `web-v1` 時，完成創世及一次性領獎核對後，改用[限定授權與常駐服務](caloud-web-deployment.md#維運人員的一次性開站準備)。下列人工交付與逐次站外簽核只適用原模式，禁止混用。

1. 使用 [部署錢包工作程序](../app/scripts/deployment-wallet.mts) 的獨立建置版 `node scripts/deployment-wallet.cjs`。從 `/app` 啟動。帶入經查核的公開站台設定、當版提交、`CAFECA_WORKER_ANCHOR`、`CAFECA_DEPLOY_WORKER=1`、`CALOUD_ENV=production`、`CAFECA_BORG_PROFILE=dedicated-v1`、`CAFECA_BORG_NODE=1` 與 `BORG_CHAIN_ID=13303498`。不得繼承登入、控制卷、出塊或其他職務的機密。
2. **僅新創世**，在隔離環境分別以 `CAFECA_FIRST_GENESIS=1` 執行 `provision deploy` 與 `provision claim`。只接受空卷，且不得帶有既有創世雜湊或發布授權。每一職責以獨立隨機金鑰加密保存。核對各自的 `verify <職責> <公開地址>` 輸出，另存已加密的卷與獨立復原材料，實際還原並比對兩個公開地址後再啟動出塊。遺失時停止，不可補產。
3. 將兩份公開識別交給 [managedAllocation](../deploy/caloud/dedicated/start.cjs)。輸入基礎配置不含 `deployer`、`mining` 或部署額度。核對新分配和引擎摘要後，按[創世流程](caloud-dedicated-borg.md)驗證兩節點，再依[試辦授權](caloud-pilot.md)執行 `pilot managed`。輸入公角色、營運限制、名冊與實際映像等證據，核對生成的兩批工單與第一席收款人。兩位保管人簽同一份新授權。禁止沿用不同地址的既有工單。
4. 其後工作使用經核對的 `CAFECA_BORG_GENESIS`、三把核准公鑰及公開雙簽 `CAFECA_RELEASE`。連鏈者設定 `CAFECA_PEER_PROOF=/app/borg-evidence/peer`。專用領獎端啟動 `mine claim` 後在背景等候五分鐘穩定同步及按期結算。它只在費用不足時觸發一次領獎，模擬和重新核對通過後先寫入預期雜湊，再送出。收據、事件、區塊和餘額全數吻合才確認。已足額、已領獎或已轉入補款模式即停止。失敗先核對日誌，禁止設定自動重送。
5. 使用 [證據程序](../app/scripts/activation-evidence.mts) 的 `planned wallet` 或 `planned owner` 從雙簽授權取得當批交易。交付端透過標準輸入接收合約核准端的公開簽章與內文，執行 `publish wallet` 或 `publish owner`。核准匯入前改用 `publish contracts` 或 `publish factory`。一般雙人流程使用 `publish deployment` 交付部署工單。網站只能以用途及完整內容摘要引用，預覽、挑戰和核准各自重新驗證。
6. 兩把 Passkey 核准後先查原決議、稽核與治理簽章。用 `activation-evidence.cjs managed-sign <核准工單>` 產生限時申請。派送核准端和兩位保管人分別用 `station sign managed-sign` 簽署，使用 `station combine managed-sign` 合併。僅將 `{order,authorization,signatures}` 經私有管道交給 `sign deploy`，它只向描述符 3 的管道傳送核對過的已簽交易。另用 `dispatch` 逐筆核准交易雜湊後，才可依[派送流程](caloud-operations.md#確定需要新建時)執行 `check` 和 `submit`。中斷後先重建已確認前綴，不能重播舊工單。

## 本機驗證

- `npm test` 涵蓋私有卷、錯誤綁定、領款狀態、拒絕重送、差額 QR、簽章權限與兩批交易。另以 `npm run test:pilot-chain` 在本機 Anvil 核對部署、匯入及私密登入。
- 在不含任何實際環境設定的隔離副本建置 standalone 後，以 `node --conditions react-server --import tsx scripts/test-wallet-mining.mjs /絕對路徑/borg-chain` 在本機建立兩個臨時 Borg 節點。加入 `--full` 使用與新試辦鏈相同的兩秒時槽、300 槽結算，驗證五分鐘同步、編譯後的工具、合成核准、合約收據與出塊收入。加入 `--top-up` 則讓授權期限早於首個結算期，核對補款、分次入帳及撤下付款碼。快速模式只在本機副本調整時槽，結束移除測試材料。
- `experiments/identity-browser` 的 `test:pilot` 使用隔離瀏覽器核對沒有錢包上傳欄位、等待與入帳轉換、實際 QR 像素，以及切換頁籤與資料過期時的保護。
