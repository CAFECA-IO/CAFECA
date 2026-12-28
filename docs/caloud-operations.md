# Caloud 開站操作手冊

適用於有獨立控制紀錄的新站。先讀[掛載與節點](caloud.md)和[驗收標準](caloud-activation.md)。以下步驟不要求切換網域。暫用網域及 BORG 測試網均有明確限制，不能用一次部署代表已完成管理權或機構的驗收。

| 執行位置 | 可以做的事 | 不可帶入的資料 |
| --- | --- | --- |
| 保管人各自的站外工作站 | 核實站台、還原報告、操作人員，獨立簽署指定用途 | 其他保管人的私鑰、業務卷 |
| 管理網站 `/admin/activation` | 核對證據、提案、依名冊確認、讀回與停發 | 部署私鑰、簽章原料、原始交易、機構密鑰 |
| 停寫的隔離維護環境 | 還原、核對原卷和控制卷、產生版本及名冊摘要 | 其他站台或驗證容器的設定 |
| 網站部署的隔離簽署端 | 只為限定計畫核實兩次憑證及簽署 | 業務卷、網站密鑰、領獎金鑰、治理私鑰、對外網路 |
| 專案內網的唯讀證據程式、派送程序 | 檢查固定節點，重建計畫及校驗已簽封包 | 業務卷、網站密鑰、部署及治理私鑰 |
| 機構與驗收端 | 機構各自持有客戶端密鑰，隔離驗收端只保留測試件數 | 真實會員代號、錢包地址、Passkey、公民身分資料 |

## 準備站台

1. 先在 Caloud 核對專案、環境、完整 commit、映像、解析後的 Compose、Runner、實際掛載與單一寫入者。原專案保留 `app-data-v2:/app/data`、`app-data-2:/app/deployments`、模型卷、`borg-history` 及驗證 `.cafeca-initialized` 的啟動命令。禁止覆蓋原設定或重設 `SESSION_SECRET`。不接回移交舊卷。
2. 停止寫入，驗證可還原的加密備份和獨立存放的復原材料。實際還原至隔離位置，比對業務卷、稽核鏈、控制卷、映像、設定與站外最新認領紀錄。新站另確認從未開放人員或會員。只留非敏感還原報告摘要。未取得兩卷或還原結果不一致時停止。
3. 確認 staging、PR、手動驗證及建置無法取得正式機密。僅靠 `CALOUD_ENV=verify` 略過程式不足以完成隔離。沒有獨立注入和簽署管道時保持關閉。正式模式需 [HSM 與金鑰檢查](identity-services.md)。只有試辦可以使用獨立合成金鑰。
4. 兩名站外保管人分開持有 Ed25519 金鑰。合約證據、派送與機構驗收另用三組獨立公鑰 `CAFECA_CONTRACT_SIGNER`、`CAFECA_WORKER_SIGNER`、`CAFECA_ACCEPTANCE_SIGNER`。值是 JWK 的 `x`，不含 `d`。各端使用相同核准版本。先記錄身分、權限和公鑰比對結果，不以公鑰不同推定為不同自然人。

除另有說明外，使用 Node.js 24.22.1、鎖檔相依套件，從 `app/` 執行。站外工具拒絕 `CALOUD_ENV`。下列命令的路徑與環境參數由保管人準備，`umask 077`，機密及工作檔一律放在儲存庫外的私有目錄。`keygen` 僅供需要建立獨立測試金鑰時使用，既有金鑰不要重建。正式環境用經核准的外部簽章服務。

```sh
umask 077
npm run station -- keygen
npm run station -- profile "$STATION_FILE"
```

`STATION_FILE` 是以下結構的 JSON。替換所有範例值，環境必須與實際 `CALOUD_ENV` 一致。兩把公鑰有順序。`volume` 是可獨立查核的掛載代號。站台綁定後不能直接改欄位。

```json
{
  "v": 2,
  "project": "approved-project-id",
  "environment": "production",
  "purpose": "pilot",
  "origin": "https://example1.caloud.tw",
  "rpId": "example1.caloud.tw",
  "volume": "app-data-v2",
  "generation": 1,
  "custodians": ["PUBLIC_KEY_A", "PUBLIC_KEY_B"]
}
```

將輸出的 `CAFECA_STATION`、完整相符的 `PUBLIC_ORIGIN` 與 `CAFECA_PREPARE_STATION=1` 放在核准的環境。此時不設 `CAFECA_ADMIN_SETUP`、`CAFECA_ALLOW_NO_BOOTSTRAP` 或 `CAFECA_FEDERATION`。保留平台注入的 `CALOUD_ORIGIN` 和 `CALOUD_COMMIT`。服務用途 `service` 只接受固定的非 Caloud 臨時網域、production 及 `CAFECA_MODE=production`。試辦與永久站須分開註冊。

首次開站會在業務卷建立 `.cafeca-station`，在部署卷建立 `.cafeca-seed`、`.cafeca-control`。後兩者不對外提供。核對日誌 `STATION_REQUEST` 的環境、指紋及 `first` 或前次流水號。移除準備開關前，連同新紀錄製作並驗證還原副本，核對外部紀錄。已認領或有殘缺紀錄時禁止重跑準備。

## 核准方式

認領後由本人新增並驗證另一把 Passkey。新正式站可採個人憑證名冊。符合 [Caloud 單人試辦](caloud-pilot.md)條件者使用專用的 `pilot-release`。兩者都可由同一帳號完成站內提案及確認。站外保管、目錄安裝及鏈上治理的簽章不變。

開啟 `web-v1` 的管理員請直接使用[網站部署步驟](caloud-web-deployment.md#管理員操作)。兩批部署和設定全程留在開站頁。後文的人工交付、逐次簽核與派送命令只適用於舊模式。

## 認領與名冊

站外認領機在可信位置執行下列命令。`RESTORE` 為還原驗證報告的 SHA-256 小寫十六進位摘要。`ANCHOR` 是站台指紋。各保管人僅取得 `request.json`，各自驗證原始證據及簽署，不接觸認領碼。

```sh
npm run station -- claim "$ANCHOR" "$RESTORE" first
npm run --silent station -- sign claim "$REQUEST" "$OWN_KEY_FILE"
npm run --silent station -- combine claim "$REQUEST" "$STATION_FILE" "$SIG_A" "$SIG_B"
```

- 只將雙簽結果 `CAFECA_ADMIN_SETUP=v2.…` 交給指定站台。原碼 `one-time-code.txt` 由指定人員經受控管道取得，禁止貼到環境變數、網址、建置或紀錄。產生後最長 24 小時，首次有效載入後最長 15 分鐘，取較早期限。重啟不展延。
- 移除 `CAFECA_PREPARE_STATION`，帶入認領設定並重啟。指定人員在 `/admin` 核對來源，送出認領碼，再依序完成 Passkey 建立與重新登入。確認重啟後首次認領仍關閉。清除原碼及 `CAFECA_ADMIN_SETUP`。正式模式只在確認已有管理員後設定 `CAFECA_ALLOW_NO_BOOTSTRAP=1`。
- 未認領而需換發時，先移除舊摘要並重啟以撤銷。尚未認領的正式模式此時使用準備開關並保留兩卷，確認 `STATION_REQUEST` 回報原流水號。確認無舊保留寫入後，用該號替代 `first`。不要透過刪檔重開。
- 使用雙人流程時在 `/admin/staff` 邀請第二人。邀請碼 15 分鐘內於 `/admin/join` 使用一次。各人另為自己新增一把專用備援 Passkey，分開驗證。同步到多台裝置的同一把 Passkey 仍只算一把。角色、裝置與邀請異動需新簽章。首位只有 `admin`，不自動取得實名審核及資料調閱權。

核准名冊前，操作員與保管人核對 `/admin/activation` 的站台、信任摘要及管理人員指紋。保管人建立 [Release](../app/src/server/activation/approval.ts) 請求，同樣以 `sign release` 及 `combine release` 取得 `CAFECA_RELEASE`，重新載入同一核准版本。

| 欄位 | 來源 |
| --- | --- |
| `anchor`、`commit`、`trust` | 站台指紋、完整 40 碼提交、核准的公鑰與執行設定摘要 |
| `image`、`compose`、`runner`、`restore` | 站外核實的映像、解析後設定、Runner 身分證據及還原報告，各為 64 碼小寫 SHA-256，不含 `sha256:` |
| `isolation`、`operators` | `pilot` 用 `synthetic-only`，`service` 用 `production-only`。使用個人憑證名冊時可只列一個在職管理員指紋。舊一般名冊至少兩人 |
| `operatorKeys` | 正式站個人憑證名冊。鍵為每個管理員指紋，值為已驗證的 Passkey 識別摘要陣列，至少兩個，依字典順序排列。所有憑證及公鑰需互異 |
| `issued`、`expires` | Unix 毫秒整數。發布憑據最多 30 天。期滿前排程重新驗證 |

站外簽章涵蓋 UTF-8 `JSON.stringify(["CAFECA/activation/2", purpose, body])`，不可排序或更改欄位。簽章為無填充 base64url。兩把保管人金鑰按照站台清單順序排列。所有用途、欄位與期限見 [station.mts](../app/scripts/station.mts)。維運者須獨立查核真實證據，應用只驗證簽章、摘要及當前可觀測條件。

有 `operatorKeys` 的正式發布按個人名冊核准，提案人在五分鐘內以本人另一把已驗證的 Passkey 確認。沒有此欄位的舊一般名冊繼續由另一名管理員覆核，不因剩下一人就自動降低限制。變更版本、名冊、裝置、來源或簽署設定時，重新取得發布證據並核准受影響的清單。

## 建立私密目錄

正式站可使用已核准的個人名冊。舊雙人名冊由兩名管理員各自驗證備援。符合[單人資格](caloud-pilot.md#先安裝私密目錄)時僅保留原認領人與備援憑證。在會員、機構或其他業務資料寫入前完成。所有未用邀請須先結清。若不需要機構登入，保持停用，不要建立空目錄。

1. 在隔離維護環境準備同一站台資料和預計使用的獨立密鑰。設定 `CAFECA_MAINTENANCE_REVIEW=1`、`CAFECA_KEY_VERSION` 及[簽發與加密設定](identity-services.md#首次啟用)。執行 `npm run --silent station:evidence -- keys`，只交付版本摘要。禁止在執行中的網站或驗證容器做這一步。
2. 在開站頁選首次建立目錄，依核准方式確認相同摘要。停止網站、排程與所有寫入者。確認稽核已送達，完整還原後在相同布局的隔離副本執行 `npm run --silent station:evidence -- snapshot`。比對站外紀錄，確認 `anchor`、`snapshot`、`audit`、`count`、`operation`、`keys`。保留兩卷原件，別改 `store.json`。
3. 準備 `directory` 請求，使用 `anchor, operation, snapshot, audit, restore, keys, issued, expires, verified`。不含 `count`。`restore` 核對本次還原，`verified` 固定 `stopped-and-restored`，核准後一天內簽發，效期一小時內。以 `sign directory`、`combine directory` 取得 `CAFECA_INSTALL_DIRECTORY`。
4. 維持相同提交、設定、控制卷與業務卷，帶入安裝憑據、`CAFECA_FEDERATION=private`、核准版本和對應機密，單一程序重啟。在背景工作前核對快照、稽核和授權，保留原管理員及金鑰。確認目錄已載入、核准名冊所有管理員皆可登入且稽核完整，移除安裝憑據並驗證重啟。任何不符請維持停寫並核對操作 ID 和還原副本。

## 核對與套用合約

管理員在開站頁只核對並簽核。工單、錢包與工廠清單均透過[隔離交付端](caloud-deployment-wallet.md#維運端接線)發送。網站唯讀掛載 `/app/deployment-inbox`，不接收瀏覽器提供的工單內文、錢包或私鑰。簽章與摘要不符時先查部署版本、有效期與交付紀錄。

本節列出原人工維運流程。單人試辦只收[原計畫的交易雜湊](caloud-pilot.md#borg-工單續作及讀回)，由工具重建地址及角色。

託管站預設只查既有部署。以 `GET /api/rpc/health`、[唯讀觀察](../deploy/caloud/observe.mjs)及自有節點日誌，確認完整歷史和至少五分鐘連續同高核對。暫時落後、錯鏈、重新載入、後端金鑰重掃未完成都要等。不要調低條件或改用外部 RPC。

在專案隔離內網，以完整且相符的程式版本、站台與公開發布設定執行 `station:evidence`。指定 `CAFECA_WORKER_ANCHOR`、`CAFECA_BORG_NODE=1`，提供內網 `borg-node:8555` 和同一監督程序的新鮮唯讀佐證。不要複製帶有網站機密的環境。執行工具須用含原始碼和 TypeScript 工具的隔離工作目錄，網站的精簡執行映像沒有這些命令。

```sh
npm run --silent station:evidence -- contracts "$INPUT" > "$REQUEST"
npm run --silent station:evidence -- owner "$OWNER_INPUT" > "$OWNER_REQUEST"
```

- `contracts` 接受 `{revision, deployment, roles}`。`revision` 是目前儲存版本，首次為 0。`deployment` 依[欄位及群組](../app/src/lib/deployment.ts)提供完整公開清單，含起始高度與創世雜湊。依[鏈上政策](../app/src/server/activation/contract-policy.ts)核對 `deployer, members, threshold`，存證需 `anchor`，錢包需 `wallet`。成員 2 至 32 位，門檻至少二，部署者、成員、營運角色與合約地址不得重複。
- `wallet` 的 `kyc, card, guardian, relay, policySigner` 是各自受控的公開地址。`perTx, daily, deposit, stake` 用十進位 wei 字串，`delay` 用整數，三級 `tiers` 分別包含 `wei, ops`。核對治理者、殘權、實名等級與限制。只啟用存證不會開放錢包。
- 選用的 `owner` 另收 `{revision, factory, previous}`。首次 `previous` 為 `null`。核對 BORG 協定、工廠程式與推導結果。有主人紀錄時不得任意替換。
- 合約審核端驗證來源、角色、申請人、費用及編譯物，簽署指定 `contracts` 或 `owner`。以 `npm run --silent station -- proof "$PURPOSE" "$REQUEST" "$PUBLIC_KEY" "$SIGNATURE"` 生成公開 JSON。不得附加密鑰、環境設定、任意 RPC 或指令。
- 交付端將已驗章內容經標準輸入交給 `deployment-wallet.cjs publish contracts` 或 `publish factory`，分別交付錢包及主人合約工廠清單。網站每次預覽及簽核會重新驗章與查鏈。

開站頁選「匯入錢包與錨定合約」或「匯入主人合約工廠」，依名冊核對當前與目標。錢包與存證設定會建立新版本，等監督程序重載或由維運端受控重啟，重新整理瀏覽器，等金鑰事件重掃完成再執行讀回。後續上鏈操作仍查自有節點。版本不一致、治理或程式有異時停止，先查明差異，舊版本須重新審核才能再用。

## 確定需要新建時

[專用試辦鏈](caloud-deployment-wallet.md)可在新創世時由 CAFECA 自行建立部署錢包，先用同鏈出塊獎勵補足費用。試辦工單由 `planned wallet` 與 `planned owner` 產生。以下為一般雙人流程，交付端在第 1 步後執行 `deployment-wallet.cjs publish deployment`，第 2 步由網站讀取。試辦流程使用 `publish wallet` 和 `publish owner`。

**需要另外核准鏈上費用與角色。** 網站發布與按下提案都不會建立合約。先查既有部署。隔離程序按固定 ABI、建構子及編譯產物重算交易。確認區塊終局、資金、nonce 和授權人員都可在短效期限內完成才啟動。

1. 以 `{revision, plan, completed}` 建立請求。`plan` 依 [Program](../app/src/server/activation/program.ts) 指定 `kind`（`wallet`、`anchor`、`owner`）、`roles`、整數 `nonce`、每 gas 的 `maxFee` 和 `priority`、本金加手續費上限 `maximum`，金額均為十進位 wei 字串。`completed` 首次為空陣列。執行 `npm run --silent station:evidence -- deployment "$PLAN_FILE"`，合約證據端用 `deployment` 簽章及 `proof`。
2. 在開站頁選「建立部署工單」。兩人逐筆確認部署地址、設定、多簽、存款、質押與費用，核准後匯出 `order`。交易授權不會改動網站設定。自提案起最多五分鐘，逾期重新對帳。
3. 在已核准的隔離環境執行下列步驟。先由外部治理多簽對 `calls` 結果中的 `council.digest` 核對並簽署，輸入檔以摘要為鍵、按簽署地址數值遞增排序的簽章陣列為值。沒有多簽呼叫時提供空物件。`transactions` 產生未簽的 EIP-1559 欄位，原始資料及費率由外部指定部署者獨立複核、簽署，結果存為依序排列的序列化已簽交易陣列。

```sh
npm run --silent station:evidence -- calls "$ORDER"
npm run --silent station:evidence -- transactions "$ORDER" "$COUNCIL_SIGNATURES"
npm run --silent station:evidence -- dispatch "$ORDER" "$SIGNED" > "$REQUEST"
```

4. 派送者與兩位保管人必須另核對在站內的決議、稽核、剩餘費用、工單與精確交易雜湊，分別簽署 `dispatch`。以 `combine dispatch` 依派送者、保管人甲、保管人乙順序組合。工單本身不是離線授權。封包只有 `order`、`authorization` 及 `signed`，其中 `authorization` 為三簽結果，檔案限擁有者讀寫，禁止傳入網站或日誌。
5. 一次性執行端設 `CAFECA_DEPLOY_WORKER=1`，準備同站專屬、持久、權限 0700 的日誌目錄。先執行 `npm run deploy:worker -- check "$PACKET" "$LEDGER"`。這一步只做預檢。另有廣播授權才使用 `submit` 代替 `check`。每筆送出前持久保留，等待最終收據。舊簽章即使工單逾期仍屬敏感資料，限制存取並依核准程序處置。
6. 網路中斷、收據未知或逾期時停止，保留日誌。查 nonce、原雜湊、最終收據、實際程式碼與餘額。先核對所有已完成的連續前綴，在原計畫 `completed` 按順序填入其雜湊，再核准剩餘步驟。禁止刪日誌重送。全部完成後重走獨立的 `contracts` 或 `owner` 匯入與讀回程序。

## 雙機構驗收

本節為一般站台流程。單人試辦須依[兩個獨立驗收後端](caloud-pilot.md#兩個獨立驗收後端)操作。所有範圍均綁定已讀回的錢包證據，結果須含本輪代號、證據摘要和實際站內活動。

1. 在 `/admin/rp` 核對歸屬、精確 HTTPS 回呼、DNS 與 DPA。每家機構各自持有一次顯示的密鑰。選兩家不同主機的驗收後端，不可使用本站主機。先用最小 `openid`，第二階段才考慮實名、同人識別或收據。
2. 在隔離維護環境使用 `npm run --silent station:evidence -- testers "$TEST_KEYS"`。新站先由測試人員在該 RP ID 備妥三把獨立驗收 Passkey，將三組 `{qx,qy}` 公開座標以陣列放入 0600 的私有檔，座標為 32 位元組小寫 `0x` 十六進位。須有已確認的錢包版本。也能輸入三個事先核對的專用測試帳戶地址。工具只輸出站內 HMAC 標記。不得使用真實會員或後台 Passkey。
3. 由開站頁取得當前的版本、機構與範圍。驗收端建立 [Acceptance](../app/src/server/activation/private.ts)，使用 `sign pilot`、`proof pilot` 或等效的外部簽署端。開站頁選「啟動雙站測試」並依名冊核准。只允許指定帳戶，最長一天。網站 `/start` 在試辦期間只提供原有 Passkey 登入及指定測試身分登記。

| 欄位 | 核對內容 |
| --- | --- |
| `epoch, anchor, release, issuer, keys` | 目前授權序號（首次 0）、站台指紋、發布內容摘要、完整 HTTPS 來源、已安裝的私密目錄密鑰版本摘要 |
| `scope, parties, testers` | 精確的範圍字串，兩組 `{id,revision,origin,binding}`，三筆測試標記。異動或過期時重取 |
| `contracts, issued, expires` | L2 需已確認的合約證據摘要，其餘填 `null`。時間為 Unix 毫秒，最長 24 小時 |
| `target, pilot, report` | 試辦三欄皆填 `null`。逐家核准則填單一 client ID、試辦決議 ID、完整的 `{version,checks}` |

4. 兩家各有獨立後端，依[機構整合](integration.md#託管站的分級驗收)執行 `exerciseLogin`。每家使用 A、B、C、A，驗證同站穩定、跨站不同、同意與取消。需同人識別時，A 與 B 必須有合規的同人測試資格，C 為另一人。不得用原型或修改資料製造正式資格。
5. `outstanding` 是未驗清單。獨立驗收人員逐項補查[負向與營運情境](caloud-activation.md#驗收資料與判準)，包括撤權、錯誤回呼、密鑰輪替、HSM 故障與各層日誌。任何未驗或失敗都不能簽署。反覆測試改變了設定時，回到最終核准的版本再試辦。`private-a/2` 報告只收[該範圍的指定項目](../app/src/lib/acceptance.ts)，每項是實際成功件數。應用不會由件數自行判定測試真實性。
6. 在有效試辦期內，依最新 `epoch` 及原有試辦內容，每次簽一個 `private` 請求。使用 `proof private`，由兩人核准指定機構與精確範圍。驗收通過也不會把暫用站升為正式站。28222 上的 L2 保持試辦。變更授權後舊請求須重新發起，禁止降級重試或以地址當識別碼。

## 復原與停止

- **單一機構停用**　在 `/admin/rp` 停用受影響客戶端。無法界定外洩範圍時，從開站頁以新 Passkey 驗證暫停全站私密登入。只保留去識別的事件摘要。重新開放須重新核準。節點證據失效時檢查自有節點，不切換到外部寫入。
- **管理員失去全部裝置**　停止寫入並確認兩卷及稽核一致，核對原人員與最新已還原備份。使用 `snapshot` 產生目前摘要。保管人核對原管理員的 `staffId`，在站外以 `npm run station -- recovery "$ANCHOR" "$RESTORE" "$SNAPSHOT" "$STAFF_ID"` 產生 15 分鐘請求。兩人簽署及 `combine recovery`。載入 `CAFECA_ADMIN_RECOVERY` 會使所有後台工作階段及未結邀請失效。本人在 `/admin/join` 完成更換及試登入。移除設定，重新備援及簽核名冊。不可藉此建立第二個人員 ID。
- **錯卷、舊快照或中斷**　先停寫及隔離。不刪標記或手動清空資料。只有相同操作的已知前後摘要可由啟動程序接續。其他狀況由維運端核對外部紀錄，從一致的兩卷和金鑰備份還原，確認最新授權和稽核後才恢復。兩卷同時回復舊版需要站外日誌才能辨認。映像回滾不會復原已發出的交易。
- **驗證**　參照[本機合成測試](../experiments/README.md)及[公開預檢](caloud-activation.md#怎麼驗證這份設計)。鏈上測試使用拋棄式 Anvil。真實站台單列網站、節點、認領、合約與機構各自狀態。只有網域切換另獲批准時，才變更入口。
