# cafeca.io 正式移交演練與驗收表

> **實站演練暫停。** 本表保留未來驗收所需的證據欄位。啟用新身分對照後不得用舊版同鑰流程搬送簽發材料。先完成[離線換鑰檢查](identity-migration.md)，保留原站唯一寫入權。

配合[環境遷移](production-migration.md)使用。自有節點已重播與驗證，合成雙站已在隔離環境演練。此表中的現場核准、來源資料檢查及切換均需另外完成。每次正式作業建立一份受控紀錄，只填作業 ID、數字、公開識別或證據編號。不得把私鑰、密碼、個資或原始檔放入 Git、工單或平台日誌。

| 本次作業 | 演練／實際值 |
|---|---|
| 作業 ID、類型、UTC 時段、來源管理員、Caloud 操作人、復原負責人 | 待填 |
| 來源版本、schema、資料位置識別、備份與還原測試紀錄 | 待填 |
| 目標專案、環境、映像摘要、原卷與候選卷 ID、目前寫入世代 | 待填 |
| 金鑰版本檢查、合約設定版本、共同高度 H 與最終高度 Hf | 待填 |
| DNS／代理管理者、舊路由、原 TTL、TLS 驗收、備援入口 | 待填 |
| 可接受中斷、實測停寫與復原時間、最晚回復決策時間、觀察期和資料保留期限 | 待填 |
| 最終清單摘要、差異報告、切流與開寫核准、首次寫入及結案證據 | 待填 |

## 維運指令

在受控主機的 `app/` 下，使用與部署相同版本的程式和 Node.js 24.22.1。兩端都要先部署此功能。以下資料路徑為範例，指令不會登入 Caloud、配置 DNS 或把配對自動上傳。限時配對依賴 HTTPS 與兩端準確時鐘，預設 48 小時，上限 168 小時。工作時間和回復預算必須落在有效期內。

```sh
npm run migration:history
npm run migration -- inventory /srv/cafeca/data --deployment=/srv/cafeca/public-deployment.json
npm run migration -- help
```

`inventory` 僅在獲准讀取的來源主機使用。已有 `contracts-borgchain.json` 時可省略 `--deployment`。無法確認既有身分、合約、資料格式、有效管理員或稽核紀錄時停止，先處理缺漏。完整附件雜湊與密鑰驗證另在傳輸及驗收時進行。

### 建立單次配對

在獨立維運工作站上操作。`JOB` 的上層目錄必須已存在且位於儲存庫外，最後一層由工具建立，權限為 0700。

```sh
JOB="$HOME/.cafeca-handoff-01"
npm run migration -- pair "$JOB" --hours=48
```

### 只演練，不切換網域

Caloud 的一般專案變數可能由 staging 繼承，也可能提供給驗證容器。此流程只在平台保存公開指紋，使用原站既有管理員核准。兩端都需更新到含 `/api/migration/enroll` 的版本。適用於自管的 `https://cafeca.io` 和指定的 Caloud production，兩端使用本機金鑰後端。使用硬體金鑰時須由保管人另行設定兩端 HSM，不能匯出或改用測試金鑰。

1. 在維運工作站執行 `npm run migration -- pin "$JOB" target`。在指定專案的 production 將回傳的 64 位公開指紋存入 `CAFECA_MIGRATION_PIN`，並設定公開專案代碼 `CAFECA_MIGRATION_PROJECT=b391289b-6432-4527-b8e5-4e437c230de9`。收件及重啟都會核對專案代碼，請保留此值。保留平台提供的環境、主機、工作階段密鑰、Borg 設定及所有資料卷。不要輸入配對檔、私鑰、業務機密或原站登入密鑰。重新部署 main 後，只有 production 進入接收維護模式，暫時網址維持 `https://a1txikal.caloud.tw`。原站維持現行網址與寫入權，不設定 `CAFECA_MIGRATION_PROJECT`、`CAFECA_MIGRATION_ROLE`、`CAFECA_MIGRATION_PAIR` 或 `CAFECA_MIGRATION_PIN`。
2. 依序執行下列命令。目標的 `problems` 須為空才繼續原站。維運使用 Ed25519 分別簽署收件要求與密文，固定 HTTPS 站點不跟隨轉址。收件金鑰以 90 秒票證綁定站點、操作和指紋。配對以各站獨立的工作階段密鑰派生專用金鑰加密，存於受限控制卷。原站向目標確認同一筆已安裝的作業才收件。

```sh
npm run migration -- enroll "$JOB" target
npm run migration -- status "$JOB" target
npm run migration -- enroll "$JOB" source
```

3. 原站顯示 `APPROVAL_REQUIRED` 時，既有管理員在 [環境遷移](https://cafeca.io/admin/migration) 核對作業、公開指紋、production 網址和期限。依序以 Passkey 核准配對、預檢與隔離演練。預檢和演練會將指定的本機簽署金鑰、資料密鑰和必要服務設定以 JWE 加密送到 production，在單次請求的記憶體中重新驗證。只允許明列的欄位。若原站以舊登入密鑰保護資料，其值也會作為資料密鑰送驗，請先確認此授權。目標仍須使用自己的獨立登入密鑰。演練憑證不會寫入一般變數、快照或背景工作。
4. 以 `status` 分別查兩端。要求 `rehearsalOnly=true`、同一作業、`PREPARED`、`epoch=0`、`report.kind=rehearsal`、相同清單摘要、件數和鏈驗證結果，且 `historyBase=0`。確認原站仍可登入，目標拒絕業務寫入。此作業禁止停寫、最終快照、交出寫入權與接管。實際移交須另行核准和配對。
5. 若要結束已核准的作業，於到期前依下方中止程序先由來源 `abort`，再於目標 `retire`。保留兩端簽署紀錄與隔離卷，換新指紋前完成封存。到期後不能繼續使用配對。不得刪除控制紀錄、重置工作階段密鑰或重用舊配對。若需要回復程式版本，保留資料與封鎖標記，先確保目標持續停寫。

```mermaid
sequenceDiagram
    participant O as 維運工作站
    participant S as cafeca.io
    participant P as Caloud production
    participant A as 原站管理員
    O->>P: 公開指紋與簽署的加密配對
    O->>S: 簽署的收件請求
    S->>P: 核對指紋與維運簽章
    O->>S: 加密配對
    A->>S: Passkey 核准單次演練配對
    A->>S: Passkey 核准預檢
    S->>S: 核對留在原站的 BORG 金鑰與付款代理私鑰
    S->>P: 加密核驗其他服務金鑰、合約和節點
    A->>S: Passkey 核准演練
    S->>P: 加密快照、公用參照與限時核驗資料
    P->>P: 重算主人合約地址與核對參照
    P->>S: 隔離卷驗收回執
    O->>S: 核對 PREPARED 與摘要
    O->>P: 核對 PREPARED 與摘要
```

若目標回報 `TARGET_NOT_EMPTY`，由維運查詢 `status "$JOB" target` 的 `occupied`。其中 `slot` 是候選卷檢查、`deployment` 表示現行部署是否存在、`areas` 是檔案分類計數、`groups` 列出非空資料類別及件數。報告不回傳檔名、帳號或內容。先釐清資料來源和保留方式，禁止清空原卷或繞過檢查。

#### 原站有舊版付款代理

舊版付款代理的 `agents[*].operatorKey` 是個別簽署私鑰，與現行 AI 代理、Borg 金鑰和服務簽署金鑰分開處理。不要把私鑰、資料檔或環境設定貼到工單、管理介面或平台變數。

1. 兩端更新後，由既有管理員在來源盤點確認「僅限演練」和「私鑰留在原站的付款代理」件數。只有專屬的 `rehearsalOnly` 配對支援此方式。管理端收到待核准配對時即可在原站驗證，沒有 Passkey 核准就不會傳輸快照。
2. 原站依舊版建立規則核對代理識別碼、salt、操作者地址、原私鑰和通道格式。保留原站資料及權限。只在記憶體副本中將私鑰改為原站網址和公開地址組成的 `operatorKeyRef`，不以這些代理私鑰簽署或付款。若私鑰也出現在其他資料欄位或送驗設定，會停止作業。遇到 `OPERATOR_KEY_MISMATCH`、`OPERATOR_KEY_REUSED` 或 `OPERATOR_RECORD_INVALID` 時，請由保管人在原站核實資料，勿自行換鑰或刪除紀錄。
3. 預檢、建立快照和還原會核對代理、擁有人、通道和操作者參照。參照有變動須重新預檢。核對兩端回執的 `sourceOnlyOperators` 和後台件數一致。演練不驗證舊版代理的付款能力。其他服務金鑰仍依前述 Passkey 流程加密送驗，後台封存的 BORG 金鑰依下節單獨處理。
4. 一般配對、離線 `inventory` 和正式移交維持嚴格模式，拒絕原始代理私鑰及演練參照。正式移交前須另行決定退役或受保護保管方式、核對鏈上剩餘權限並完成驗收。不得將演練卷當成營運資料卷。

若遇到 `UNKNOWN_FILE`，請先在原主機上識別檔案。過去改版留下的 `store.json.bak…` 可能仍含私鑰和個資。確認沒有服務或復原作業依賴後，由保管人封存至資料卷與儲存庫以外的私有位置。跨檔案系統時須先落盤並核對每個位元組，保留已驗證副本，確認原檔沒有異動後才移出原位置。不得把所有備份加入遷移清單或略過未知檔案。

#### 原站保管三把 BORG 金鑰

只適用於管理員同意的隔離演練。先在原站「區塊鏈智能代理」核對主人合約推導、發行者與代送錢包三把金鑰均為「伺服器產生、加密保存」，且已有主人合約可核對。原站若使用 HSM，維持原來的硬體金鑰驗收流程。不要更換金鑰、調整鏈上權限、複製密文或將金鑰填入 Caloud。

1. 兩端更新後，原站在記憶體副本移除 `borgSettings.keys`。原站本機解封後，核對三把不同的金鑰、每筆主人合約的推導值及發行者與代送地址。依建立合約時使用的鏈、工廠、協定、根 Passkey 與 salt 重算 CREATE2 地址。拒絕缺少主人紀錄、密文損壞、金鑰混用或相同金鑰另見於 Store 或送驗設定的情形。
2. 盤點應顯示「留在原站的 BORG 金鑰」為 3，且「已核對的 BORG 主人合約」與原站管理頁相符。確認其他會加密送驗的服務金鑰與資料密鑰範圍，再使用 Passkey 分別核准。這三把金鑰及密文不送驗。快照中 `sourceKeyRefs` 只保留原站推導用途及兩個公開地址的參照，不提供簽署能力。
3. 兩端都會重新計算主人合約地址，核對綁定至作業的公開資料證明。兩站回執的 `sourceOnlyBorgKeys` 與 `verifiedBorgOwners` 應與原站盤點一致。公開地址相符無法證明目標可推導新地址、簽發憑證或代送交易。沒有鏈上寫入，也不變更現有服務設定。
4. 遇到 `BORG_TARGET_UPDATE`，請先更新目標端。遇到 `BORG_KEY_CONFLICT`、`BORG_KEY_REUSED`、`BORG_KEY_MISMATCH` 或 `BORG_OWNER_MISMATCH`，停止送驗並由原站保管人核對原始設定、備份、實際金鑰來源及主人合約，切勿直接重建。預檢後變更地址或主人合約須重新預檢。重送既有快照前也會重新檢查原站金鑰。
5. 正式移交仍要求 HSM 保管、核對既有地址及權限，拒絕原站密文及演練參照。HSM 能否延續舊有金鑰，須在正式移交前另行驗收。不得將隔離卷接為營運卷。

#### 原站有舊版聊天附件

舊版 CAFECA 在切換至 DropHere 前會寫入 `data/chat-blobs/<UUID>.bin`，在 `store.json` 保留 `chatBlobs` 附件索引和 `messages` 訊息。這些是既有資料。來源與接收端都需使用支援此格式的版本。保留原資料、控制卷及既有配對，勿移走聊天目錄、重設登入密鑰或重新註冊管理員。

1. 先核對來源的 `store.json`、稽核和全部附件為同一份備份。在來源後台按「重新檢查」，核對「舊版聊天訊息」和「舊版聊天附件」兩個件數。舊附件的參照在加密訊息內，訊息數與檔案數不必相等。
2. 每份密文只接受舊版 UUID v4 檔名，必須對應唯一的索引記錄及相同位元組數，大小限 1 至 10,485,824 位元組。遇到 `CHAT_ATTACHMENT_MISSING`、`CHAT_ATTACHMENT_ORPHAN` 或 `CHAT_ATTACHMENT_SIZE`，請停止，核對同一時間點的索引、附件及備份。遇到 `CHAT_MESSAGE_INVALID` 或 `CHAT_ATTACHMENT_INVALID`，請在來源主機核對原始版本和格式。禁止刪除記錄、補造索引或在工單貼上內容。
3. 兩端核對清單件數、每檔 SHA-256 及回執。舊版索引沒有保存密文摘要，這項核對只證明打包至還原的位元組一致性。裝置私鑰留在原瀏覽器，伺服器無法核對原始明文。保留原加密信封和系統訊息，不復啟舊下載介面或將檔案匯入 DropHere。

#### 演練保留既有匿名失敗稽核

若 `occupied.groups` 為空、合約未設定、候選卷空白且只有管理介面登入或註冊失敗的匿名稽核，核對 `occupied.audit` 的逐筆驗證結果。`eligible` 必須是 true，`other` 必須是 0。逐一核對登入、註冊失敗件數與完整檔案摘要後，維運才可使用本次 `status` 所列的版本和**目標原檔**摘要執行下方命令。

```sh
npm run migration -- preserve-audit "$JOB" target --revision="$REV" --digest="$AUDIT_SHA256" --confirm=cafeca.io
npm run migration -- status "$JOB" target
```

原檔留在目標原卷，演練快照另存候選卷。此操作將摘要簽入目標控制紀錄，建立目標停寫標記，保持 `PREFLIGHT` 和寫入世代 0。確認 `preservedAudit` 等於原摘要且 `problems` 為空。預檢、還原前後和狀態查核均會重驗原檔。增加、刪除、替換紀錄，存在其他檔案、帳號或合約都會阻擋。正式接管仍要求空卷，應另行完成稽核保存和核准。

### 具備獨立機密管理管道的正式移交

- `operator.pem` 僅由維運人員保管。`pair` 包含單次密鑰和維運公鑰，只用機密管理通道將其內容提供給指定兩端的 `CAFECA_MIGRATION_PAIR`。不得透過命令列參數、公開日誌或瀏覽器移交表單傳送。各憑證檔權限為 0600。
- 來源設定 `CAFECA_MIGRATION_ROLE=source`、`PUBLIC_ORIGIN=https://cafeca.io`。來源需持久化工作目錄下的 `data` 和 `migration-control`，確認重啟後仍能讀取同一組檔案。既有非 Caloud 主機可省略 `CALOUD_ENV`，不得在 staging 或 verify 啟用。
- 目標限定專案 `b391289b-6432-4527-b8e5-4e437c230de9` 的 production。設定 `CAFECA_MIGRATION_ROLE=target`、`CAFECA_MIGRATION_PROJECT=b391289b-6432-4527-b8e5-4e437c230de9` 和 `CAFECA_BORG_NODE=1`。確認 `CALOUD_ENV=production`。平台入口必須保留 `https://a1txikal.caloud.tw` 直連。初期允許使用平台 origin，停寫前須切換目標設定為 `PUBLIC_ORIGIN=https://cafeca.io` 並重新預檢。只改目標設定不會改 DNS。
- [部署設定](../.caloud/compose.yml)保留原有 app、部署、模型與節點卷。確認 `migration-control`、`app-data-next` 位於獨立持久卷，app 使用者可寫。當 `target` 在 production 生效，目標會進入維護模式。不要把目標機密注入 staging 或 verify。
- 兩端的 `SESSION_SECRET` 必須不同且在作業中保持固定。由保管人透過機密通道單獨延續 `CAFECA_RECORD_SECRET`。舊站沒有此設定時，該值為舊站長期資料所使用的原 `SESSION_SECRET`。它在目標只供既有資料用途，禁止用於新 session。若舊值無法安全取得，先停止移交。另核實下方 C 節列出的所有簽署金鑰、角色、回呼和 HSM。
- 停寫前目標必須啟用 `CAFECA_MODE=production`、`KEY_BACKEND=pkcs11`、`CAFECA_ALLOW_NO_BOOTSTRAP=1`，移除 `CAFECA_ADMIN_SETUP` 和 `KYC_REVIEW_TOKEN`。先安裝相容的 PKCS#11 廠商函式庫並驗證原有金鑰，勿以測試金鑰替換。原型核准、測試工商憑證、未處理的代理私鑰、後台 sealed Borg 金鑰及未確認上鏈交易會阻擋移交。

### 演練、停寫與簽署

1. 以來源既有管理員在「設定 → 環境遷移」預檢並演練。核對目標專案、兩站部署、HSM、可接收容量及資料件數。每一步都必須重新確認原因與 Passkey。只有六小時內的同一份成功演練才能停寫。
2. 每次操作前先取該端 `status`。以下範例使用手動核對後的 `REV` 與 `DIGEST`。`REV` 為該端的 `revision`，`DIGEST` 必須精確等於 `report.digest`，沒有 `report` 時填 `none`。兩端版本獨立，驗收 Passkey 也會使版本遞增。

```sh
npm run migration -- status "$JOB" source
npm run migration -- status "$JOB" target
```

3. 維護窗口內在後台確認 `cafeca.io`、原因與停寫。來源變成 `FREEZING`，封鎖新請求並重啟。未使用容器內建管理程序時，由主機管理者重啟一次。前一程序須確實退出。查核排程、外部交易及備份後，才可簽署以下命令。旗標是維運人員對現場檢查的確認，程式不會代替人員操作外部系統。

```sh
npm run migration -- seal "$JOB" source --revision="$REV" --digest="$DIGEST" --confirm=cafeca.io --drained --backup
```

4. 等待兩端都顯示 `VERIFIED`，比對最終清單和回執。以原控制卷及候選卷重啟目標，確認 `data-next/<作業 ID>/final` 已載入。在受控網路讓驗收者先以正式 HTTPS 網域存取目標的 `/admin/migration/check`。管理員與會員分別使用原 Passkey。驗收工作站須能到達目標，維運工作站與站間通訊仍需讓 `cafeca.io` 指向來源。核對 TLS、OAuth、DNS 計畫以及原路由的回復能力。
5. 確認雙角色驗收在 30 分鐘內，重新讀取目標狀態並簽署 `route`。命令會把綁定清單的驗收證明保存在 `route.jwe`。此時仍可中止。

```sh
npm run migration -- route "$JOB" target --revision="$REV" --digest="$DIGEST" --confirm=cafeca.io --tls --oauth --dns
```

6. **不可直接回切的界線是來源成功執行 `release`。** 核准後先讀來源狀態再用新版本執行下列命令。只有 `RELEASED` 確實落盤後才會取得 `release.jwe`。若回應遺失，先查來源狀態，使用當下版本及相同清單重取原憑證。不得先把維運工作站的來源路由移往 production。

```sh
npm run migration -- release "$JOB" source --revision="$REV" --digest="$DIGEST" --confirm=cafeca.io
```

7. 接管憑證已妥善保存後，經核准切流，檢查新舊上游都沒有開放業務寫入。查目標最新狀態，核准後簽署 `activate`。若驗收逾時，在目標重新核對雙角色。目標經過 `OPENING` 後重啟，重新驗收資料、密鑰、索引及鏈，成功才成為 `ACTIVE`。

```sh
npm run migration -- activate "$JOB" target --revision="$REV" --digest="$DIGEST" --confirm=cafeca.io --traffic
```

8. 觀察、對帳與獨立還原通過後，再次取目標狀態並結案。清除兩端配對機密，保留 `CAFECA_MIGRATION_PROJECT`、目標角色、控制卷、兩個業務卷、穩定的 session 密鑰與長期資料密鑰。原站永遠保留封鎖。控制卷使用當地 `SESSION_SECRET` 驗證完整性，不能獨立輪換此值。

```sh
npm run migration -- finish "$JOB" target --revision="$REV" --digest="$DIGEST" --confirm=cafeca.io --restored --reconciled
```

### 重試、中止與復原

| 情況 | 維運操作 |
|---|---|
| 匯出或傳送失敗 | 檢查錯誤、磁碟與配對，出現錯誤或五分鐘無進度後可在來源後台重試。停寫後由維運執行 `retry "$JOB" source`，重用已驗證的分段。不要重送業務交易 |
| 停寫前取消，或尚未交出寫入權 | 確認目標持續停寫且原路由已恢復，先用 `abort "$JOB" source --originalRoute` 取得 `abort.jwe`，再用 `retire "$JOB" target` 封存目標。即使後台已取消，仍可簽署 abort 取證。更換新的作業 ID，不可重用原配對 |
| 已交出寫入權 | 優先完成或修復目標。目標進入 OPENING、ACTIVE、COMPLETE 後，可由仍有效的操作人簽署 `halt "$JOB" target`，狀態改為 `RECOVERY_REQUIRED`。禁止直接回切 |
| 配對逾時、控制卷損壞、卡在控制鎖或狀態不明 | 在主機層封鎖寫入，保全完整卷與憑證，查明最後成功的版本與寫入端。受權人員核對後再依 F 節復原。禁止刪除標記、建立新控制卷或倒轉系統時間 |

表內子命令均須在 `npm run migration --` 後使用，並帶入最新 `--revision="$REV" --digest="$DIGEST" --confirm=cafeca.io`。所有時效以伺服器時間為準。備份應包含必要機密的獨立保管安排。演練、中斷及舊快照可能含敏感資料，使用加密卷與受限權限，依保存規範另行清理。

## A. 來源與目標盤點

- [ ] **確認來源位置。** 從正式主機確認版本、實際掛載、工作目錄、排程、外部儲存、發信及回呼。若是外部主機，使用相容該版本的主機端匯出器。公開 API 無法還原完整身分、KYC、密鑰或稽核檔。
- [ ] **確認是否能用平台交接。** 現行站間協定不使用平台的整卷移交。僅在來源確認為 Caloud 的舊系統服務 App、已停止、目標 production 已部署過且暫停、Runner 在線、指定接收卷已宣告且完全空白、傳輸滿足保密與容量條件時，才考慮平台的 App 資料卷移交（Caloud ADR 0054）。該功能只複製卷。若含未處理的機密，只移交由匯出器產生的加密暫存卷。暫停整個專案會影響節點，須重測追塊。其他情況走受控匯出／接收流程。
- [ ] **確認目標有無既有資料。** 以唯讀方式列出每個掛載和版本，區分初始目錄、已產生的設定、稽核或業務資料。任何獨立帳戶、交易、合約、管理員或無法分類的檔案都阻擋接管。不可自動清空、覆寫或合併。完整保留舊 `app-data`、額外部署與模型卷、節點及啟動設定。
- [ ] **建立隔離接收區。** 在核准的 production 範圍使用新具名卷 `app-data-next`，與控制紀錄、舊卷、節點卷分離。先檢查剩餘容量能同時容納新舊資料、暫存、索引、節點和回復副本。預演使用獨立目錄與停用外部寫入的執行環境。禁止真實資料進入 staging 或 verify。
- [ ] **檢查掛載守衛。** [現有 Store](../app/src/server/store.ts)只在程序內序列化寫入，一般新站找不到檔案時會回空資料，已掛載遷移目錄時拒絕降級。匯入和啟動必須驗證卷 ID、核准的快照標記、版本、權限和必備檔案，缺檔、格式不符或掛錯卷時禁止以新站啟動。不可邊跑服務邊覆蓋 `/app/data`。

## B. 資料移交對照

以下列出基準版 [Store](../app/src/server/store.ts) 的頂層欄位。由來源版本的實際 schema 產生清單，區分不存在、空、已到期及已刪除。未知欄位、未知枚舉或缺少必要關聯時先停下來補轉換器。業務 ID、時間戳、原狀態與關聯保持不變。允許的例外只有有紀錄的版本轉換、重新加密、失效處理與衍生資料重建。

| 分組 | 欄位 | 通過條件 |
|---|---|---|
| 身分與憑證 | `identities`、`identityKeys`、`usedKeyChanges` | 舊版、v2、v3 依實際存在的類型比對 ID、帳戶、公鑰、RP 雜湊、憑證識別、撤銷和已用變更。禁止由地址重新建立身分 |
| 使用者與代稱 | `handles`、`profiles`、`retiredHandles`、`handleFees`、`reservedHandles`、`emails` | 所有權、保留與退役名稱、已用付費紀錄、信箱驗證狀態均相符 |
| 個資生命週期 | `accountActivity`、`accountDeletions`、`accountDeletionLog`、`termsConsents`、`termsNotices` | 保留排程、刪除標記、版本與簽章。預檢不觸發活動更新或取消刪除 |
| 實名、法人與資料調閱 | `kyc`、`entities`、`relyingParties`、`disclosures` | 案件、狀態、附件參照、RP 網域、金鑰雜湊、加密公鑰、約定和已調閱狀態可核對。禁止重發資料 |
| 管理與網站 | `staff`、`siteSettings` | 保留人員 ID、角色、停用、Passkey 與計數器。核對測試網標示，匯入後仍禁止未授權 bootstrap |
| 金鑰目錄 | `keyDirectory`、`keyDirectoryKeyring`、`keyDirectoryDeployment`、`keyDirectorySync`、`identitySync` | 保留本地及撤銷紀錄，核對兩代 keyring、部署指紋、同步高度與動作歷史。重建衍生部分時比對差異，禁止重播已執行動作 |
| 存證與待送 | `auditAnchors`、`anchorOutbox`、`anchorRecords`、`anchorCheckpoints`、`reattestRuns` | 核對序號、前後摘要、歷程、重試與 `pendingTx`。先讀交易收據並確認最終性，未明結果保持暫停，不能直接重送 |
| 錢包業務 | `agents`、`visa`、`visaChannels`、`cardOrders`、`tickets` | 通道、訂單、已兌換票券與待處理授權相符，禁止重複扣款或發行。個別代理金鑰另依 C 節 |
| 舊版聊天 | `messages`、`chatBlobs` | 原樣保存加密信封、系統訊息和收發關聯，逐一核對附件大小及清單記錄 |
| 訊息與通知 | `dropHere`、`dropHereRooms`、`chatInvites`、`chatContacts`、`chatBlocks`、`systemNotices` | 保留外部房間關聯、封鎖、邀請時效與通知狀態。確認外部資料仍可讀，不複製第三方儲存內容 |
| AI 代理 | `aiAgents`、`aiAgentConnections`、`aiAgentNotices`、`aiAgentMessages`、`aiAgentMsgSeq`、`aiAgentReports` | 保留 client ID、secret 雜湊、redirect URI、scopes、`sub`、封鎖／撤銷及訊息序號。禁止重發已送通知 |
| BORG | `borgOwners`、`borgDrones`、`borgRelays`、`borgPairs`、`borgPairCooldown`、`borgSettings`、`borgMessages` | 保留 owner、factory、憑證、配額、配對歷史、冷卻、訊息與已讀序號。使未完成的配對憑證過期。RPC 固定使用專案節點 |
| 短期授權 | `kycChallenges`、`moeacaChallenges`、`emailCodes`、`pairings`、`staffInvites`、`aiAgentGrants` | 將可用挑戰、代碼、配對、邀請、授權碼和 refresh token 作廢，保留必要歷史與反濫用計數，記錄處理筆數，要求重新驗證或授權 |

| 檔案或資源 | 處理與驗收 |
|---|---|
| `store.json`、`kyc/`、`entity/` | 停寫後做同一時間點的完整清單，驗證每個案件、附件長度與雜湊。依留存政策已清除的資料須有依據且不復活，其他缺檔都阻擋 |
| `audit/audit.jsonl`、舊 `kyc/review-log.jsonl` | 各按原格式逐筆核對，保留原始位元組、順序及既有銜接關係。使用[稽核驗證](../app/src/server/audit.ts)檢查序號、鏈尾與已上鏈錨點。控制面日誌分開保存，開寫後再追加移交事件 |
| `contracts-borgchain.json` | 依[合約設定](../app/src/server/contract-settings.ts)確認有效來源，卷內版本優先於 `CAFECA_DEPLOYMENT` 與部署檔。保留 current、previous、修訂號與 checksum。舊版無此檔時以核准的有效部署建立首版並記錄轉換。另核對 `BORG_OWNER_FACTORY`，不可用探索文件的 6 個地址拼裝 |
| `chat-blobs/<UUID>.bin` | 舊版聊天附件密文，依來源索引逐檔驗證，缺檔、孤立檔、連結、額外檔案或雜湊不符均阻擋 |
| `index/state.json`、`index/events.jsonl` | 在隔離路徑重建並核對[索引指紋](../app/src/server/indexer.ts)、事件、游標與 Hf。保存舊索引作比對，禁止把快照起點當作部署起點 |
| 使用者裝置與第三方 | 驗證器私鑰留在裝置。瀏覽器[通道](../app/src/lib/channel-store.ts)及[登入歷史](../app/src/lib/signin-history.ts)由原瀏覽器依[同源規則](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy)保存。驗收同瀏覽器升級與新裝置登入，不承諾新裝置帶回全部本機資料 |

### 歷史重播基準

2026-12-21 唯讀查核，限同一創世、部署與下列七個地址。用途是抓出空結果、漏事件與索引錯誤。來源查詢結果仍要用完整鏈重播獨立驗證。

1. 依序取有效部署的 `keyring`、`keyring2`、`recovery`、`recovery2`、`identityRegistry`、`memberValidator`、`entityFactory`。轉成小寫地址陣列，以 UTF-8 編碼的 `JSON.stringify` 計算 SHA-256。此次地址清單摘要為 `060b9b29f6e0bf6354adc970548e5de6e23f525096844c993445bd0f437337cc`。
2. `eth_getLogs` 一次查這七個地址，不限 topics。從第 235 塊起每段最多 10,000 塊，兩端含入，下一段從前段末尾加一開始，最後截至 100,800。來源首段 235 至 10,234 有 12 筆，其餘 10 段均回 0 筆。第 247 塊可作非空原始日誌樣本。每一筆都要核對區塊雜湊、交易歸屬與收據原文，拒絕缺段、移除或重複項目。
3. 每列依序為 `[blockNumber,blockHash,transactionHash,logIndex,address,topics,data]`。高度與 logIndex 為 JSON 整數，十六進位字串含 `0x` 且小寫，保留 topics 原序。按高度、logIndex 數值升冪，再按交易雜湊字典序排序。對整個列陣列做 `JSON.stringify`，不加換行，以 UTF-8 計算 SHA-256。12 筆原始結果的摘要為 `0da58cc3d7d78eadea3445322c65bc12aa44cf5a82606c1d9aa27e05404bb220`。
4. 依 `683b1c0` 的 ABI 和各合約允許事件過濾。預期得到 2 筆 `KeyAdded`，分別在 7,790 和 8,868 塊，摘要為 `bdba7b69459c50ba8c1a7943297f96bf112f95170c10eee78ffb8485c547a267`。逐塊查驗目標兩筆，確認資料可讀且進入索引，再比對 100,801 至 Hf 的新增事件。排除的 10 筆仍須納入原始收據驗證。

若部署或 ABI 版本不同，先核對差異再另建可追溯基準。不得以新摘要直接取代失敗的驗收。

## C. 身分與密鑰連續性

**先分離長期資料用途與短期登入用途，再讓舊登入失效。** 平台自動產生的 secret 不能假設可以讀回，也不能直接拿 production 的新值取代來源值。只在受控主機或保管服務內驗證，移交報告只留版本、公開地址和結果。

| 相依項目 | 必做驗證 |
|---|---|
| [KYC 紀錄](../app/src/server/env.ts) | 現有 `kycIdHash` 使用由 `SESSION_SECRET` 加上 `:kyc-record` 衍生的密鑰。將相容的長期用途密鑰獨立保管並版本化，以固定測試向量驗證舊資料仍可匹配。既有摘要不能反推原文或直接換密鑰 |
| [代理識別](../app/src/server/agents.ts)與 pairwise | 核實實際生效的 `AGENT_PAIRWISE_KEY`，含原來缺值時依賴 session 的情況。核對 `KYC_PAIRWISE_KEY`、HSM 標籤與 Borg nullifier 的實際來源。相同輸入須得到原有 `sub` 與識別結果，不同依賴方仍保持隔離 |
| [DropHere](../app/src/server/drophere.ts)與 [Borg 密鑰](../app/src/server/borg/keys.ts) | `dropHere.secret` 和 `borgSettings.keys` 的 sealed 值依賴舊 session 密鑰。DropHere 以獨立的長期資料密鑰核對可解封性，BORG 正式移交限定兩端可使用同一 HSM 物件。僅限演練的原站保管方式見[三把 BORG 金鑰](#原站保管三把-borg-金鑰)。正式模式禁止以後台 sealed Borg 金鑰啟用。無法延續必要密鑰與地址就停止 |
| 錢包、代理與簽署 | 逐項核對營運、存證、Paymaster、發卡、Visa、商家、guardian root／seed、KYC、資料調閱、Borg issuer／relayer／MAC、郵件和回呼設定。驗證公開地址、鏈上角色、權限及離線簽驗，不發交易。`agents[*].operatorKey` 可能是原始測試網私鑰，若存在，先支援受保護的保管與引用，否則禁止匯出 |
| 舊登入與短期憑證 | 長期用途已獨立後，更換 session 簽章密鑰或強制驗證新世代。測試會員與員工 cookie、Passkey challenge、登入／註冊／已驗證金鑰 JWT、合約預覽票據、Agent access token、授權碼及 refresh token 全部失效。只清除瀏覽器 cookie 不足。回復舊站也不可復活已撤銷的權限 |
| 上線模式 | `CALOUD_ENV=production` 是目標環境。正式營運另要求 `CAFECA_MODE=production` 及[啟動檢查](../app/src/server/mode.ts)通過。實測 PKCS#11 函式庫、HSM 可達性、實際使用的後端、排程密鑰及禁止的模擬設定。有可登入的既有管理員後才可明確關閉首位註冊。詳見[正式部署](caloud.md) |

## D. 演練與時間預算

- [ ] 準備合成資料覆蓋舊版身分、撤銷、多代合約、禁用人員、刪除排程、已使用票券、KYC 已依法清除附件、未決交易與第三方連結。通過後才以獲准的加密快照在 production 隔離區演練。禁止外寄、簽發、交易廣播、真實回呼與背景工作。
- [ ] 每組比對來源／還原筆數、ID 集合、標準化內容摘要與關聯。逐檔核對附件和稽核鏈，確認每一筆差異都屬核准轉換。快照重複匯入到新的隔離卷應得到同一業務結果。測試備份實際可還原與原站重新啟動。
- [ ] 先完成[節點歷史與索引驗收](production-migration.md)。來源仍在線時可預複製大檔和建立隔離索引。量測資料量、變更率、最慢傳輸與驗證時間。正式停寫預算包含排空、最終差異、解封與還原、校驗、路由生效、驗收及安全餘裕。以多次演練結果訂定，未量測前不承諾分鐘數。
- [ ] **復原目標**為已確認接受的寫入零遺失。最晚中止時間為「核准維護結束時間減去實測回復時間與餘裕」。開寫前達到此時間仍未通過就中止。若 DNS 或 CDN 無法在時限內可靠回切，先保留能立即改上游的原入口，否則重訂時段。
- [ ] 確認正式網域驗證、憑證與路由支援。保留舊 DNS、A／AAAA、代理、TLS 與快取設定。需調低 TTL 時至少提前一個原 TTL。若憑證須先改解析才能簽發，用原 HTTPS 入口維持服務或維護頁，未驗證前不開放流量。

## E. 正式移交次序

1. **鎖定版本並公告。** 核准演練報告、維護時段、回復門檻和角色。告知使用者需重新登入、第三方需重新授權，維持原域名。封鎖自動部署、重啟舊版及設定變更。確認來源最近備份可復原。
2. **停寫與排空。** 先封鎖新業務請求，未接受的請求回 `503` 和 `Retry-After`。已承諾接收的 webhook 必須持久化、按原事件 ID 去重並納入最終清單。停掉 `cron`、身分／法人同步、維護清除、Borg、KYC 佇列、金鑰與存證 worker，排空在途檔案和交易。對交易雜湊、序號、回呼和外部結果逐一對帳，未知結果不得自動重試。
3. **確認兩端真的停寫。** 不單靠 `CAFECA_BACKGROUND_JOBS=off`。檢查[啟動工作](../app/src/instrumentation.ts)、[KYC 佇列](../app/src/server/kyc-queue.ts)和舊站自動復原程序。`GET` 也可能經[會員驗證](../app/src/server/session.ts)更新活動或由索引查詢啟動同步。驗收走專用唯讀檢查器。維護模式保留必要健康探針、節點證明與只讀 RPC，不開放交易廣播。重啟後仍須封鎖業務寫入。
4. **取得最終快照並接收。** 記錄停止證明、最後接受的請求、稽核鏈尾與共同最終高度 Hf。依最終清單完成分段傳輸、清除候選區已刪項目、校驗和必要轉換。在隔離卷追完索引並核對 B、C 節。任何未解差異都不得放行。
5. **切換候選卷與主機名。** 停止原目標 app 和排程，依[部署設定](../.caloud/compose.yml)維持原卷於 `/app/data`、候選卷於 `/app/data-next`、控制卷於 `/app/migration-control`，由簽章狀態選取 `<作業 ID>/final`，核對識別再啟動一份維護模式 app。明確設定 `PUBLIC_ORIGIN=https://cafeca.io`，重新部署後核對實際值。保留原平台主機名的健康探針及 P2P 回查，其他瀏覽器入口不接受以臨時網域登入。確認節點可冷啟動並重新連線。
6. **在同一正式網域驗收。** 以受控路由和有效 HTTPS 先讓測試裝置到候選服務，檢查版本證據、憑證、Host、反向代理、快取、探索文件、合約與 SDK。以原使用者及管理員 Passkey 執行隔離的挑戰驗證，不建立正式 session、不寫回計數器或發送業務操作。核對實際 RP ID、`rpIdHash` 和 origin，錯誤網域及撤銷金鑰須拒絕。依 [WebAuthn RP ID](https://www.w3.org/TR/webauthn-3/#rp-id) 與 [origin 驗證](https://www.w3.org/TR/webauthn-3/#sctn-validating-origin)辦理。核對 OAuth issuer 精確為 `https://cafeca.io`、redirect URI、client 與 `sub` 連續性，參照 [RFC 8414 第 3.3 節](https://www.rfc-editor.org/rfc/rfc8414#section-3.3)。
7. **先驗收與簽署 route、release，切流後仍維持停寫。** 經核准更新入口，從 IPv4、IPv6 及外部網路核對正式網域的上游與憑證。舊路由收到延遲流量只可維護或受控轉送。確認來源無寫入且兩端實際狀態與控制紀錄相符，取得獨立的開寫核准。
8. **啟用與觀察。** 先持久化 production 獨占的新寫入世代，再啟用 app。用受權帳號實測登入和最小可復原寫入，核對稽核延續與重啟後持久性。依序恢復排程、佇列及外部作業，每項遵守原去重鍵。追蹤登入失敗、OAuth、5xx、卷容量、稽核鏈、節點落後、索引高度、待送與重複交易。未明交易繼續隔離。

## F. 復原與結案

| 故障發生時間 | 可執行的復原方式 |
|---|---|
| 停寫前 | 取消作業、撤銷配對授權、封存錯誤摘要。來源照常服務，未通過驗收的資料不得啟用 |
| 兩端停寫中，能證明來源尚未 RELEASED 且未授權 production 寫入 | 先封鎖候選 app、背景工作與外部動作，核對無新寫入。還原原路由並驗證舊站原卷、憑證、合約與待辦後，授予來源新的寫入世代，才可恢復服務與排程。確保已接受的外部事件只處理一次 |
| 來源已 RELEASED、已授權 production 寫入、已有外部操作，或狀態不明 | 立即封鎖新業務及外部寫入，保留兩側快照與控制紀錄。優先修復 production。若必須搬回，先證明舊版相容，以 production 最新一致快照或已驗證差異反向移交到乾淨卷，對帳刪除、撤銷、序號、稽核、收據及佇列，再走完整驗收與單一寫入交接。禁止只改 DNS、回滾映像或重送鏈上交易 |

**結案條件**為核准觀察期內無雙寫、無未解差異、關鍵服務在演練訂定的允許範圍內，且新站備份已獨立還原。恢復 DNS TTL，撤除臨時權限與配對，留存具期限、加密、唯讀的回復副本。期限屆滿後依授權與資料保留要求處理暫存和舊卷，另留執行證據。不得自動刪除來源。

## G. 必測故障與預期結果

| 演練情境 | 通過條件 |
|---|---|
| 目標卷有資料、掛錯卷、漏檔、未知 schema、空間不足 | 匯入或啟動前即阻擋，原有兩邊資料與權限不變 |
| 分段斷線、重送、竄改、錯誤目的地、過期授權 | 可從最後驗證點續傳，內容衝突或跨環境請求被拒。記錄不含秘密與原始內容 |
| KYC 附件不符、稽核鏈斷裂、HSM 不可用、`sub` 改變 | 列出受影響分類與筆數，禁止切換，修復後重驗 |
| 有效舊裝置、已撤銷金鑰、停用員工、錯誤網域、舊 cookie、舊 token | 只有相符的有效 Passkey 可重新登入，沒有角色提升或刪除排程被誤取消 |
| 同一鏈 ID 但不同創世、歷史缺一段、錯合約、peer 回查被轉址 | 網站可開啟仍不放行，須通過完整重播、角色比對與重連 |
| 兩位操作人同時啟用、網路分割、排程重啟、舊程序自動拉起 | 最多一端可寫，狀態不明時兩端禁止新寫入。控制作業與交易重試都不重複生效 |
| 切流前後各失敗一次，含 DNS 舊快取、已回應成功但收據未定的交易 | 能分別演練開寫前中止和開寫後復原，量測停機，核對已接受寫入、外部事件與刪除紀錄無遺失或重複 |
