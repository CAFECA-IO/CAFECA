# Caloud 單人試辦操作

這條路徑讓原認領人自行完成站內提案與確認，供三個指定測試身分、兩個驗收後端使用。Caloud 的 `production` 表示部署環境，長期用途由認領時的站台紀錄決定。發布程式不會簽署授權、安裝目錄、轉入 BOLT、部署合約或開放會員。請分別記錄網站、節點、核准、收據、讀回、兩站登入及逐項驗收結果。

專用鏈已有出塊領獎紀錄且使用 `web-v1` 時，請依[網站部署及設定合約](caloud-web-deployment.md)操作。正式站另可用 `operatorKeys` 以一名管理員開站，須有獨立的正式發布憑據。

| 檢查項目 | 單人試辦 | 舊一般名冊 |
| --- | --- | --- |
| 站台 | `purpose=pilot`、Caloud production 的單層 `https://<站名>.caloud.tw`、專案自有節點。專用試辦鏈 13303498 或共用測試鏈 28222 | 未採用個人憑證名冊的原有站台 |
| 發布證據 | 兩把站台保管鑰簽 `pilot-release`，限本版與 `synthetic-only`。[專用鏈](caloud-dedicated-borg.md)最多 7 天，共用鏈最多 30 天 | 兩把保管鑰簽 `release`，須至少兩位管理員，正式用途限定 `production-only` |
| 站內開站決議 | 唯一在職管理員為原認領人、僅 `admin` 角色。本人使用兩把不同且已核准的 Passkey | 不同管理員分別提案與覆核，每人都須完成備援驗證 |
| 鏈上作業 | 固定兩張工單、同一部署者、三人席位中兩把治理金鑰簽署、合計最多 0.023 測試網 BOLT | 遵循[原合約審核及廣播流程](caloud-operations.md#確定需要新建時) |
| 機構 | 限事前核准的回呼、模式 A、指定測試身分及逐級範圍，最長 24 小時 | 依[分級驗收](caloud-activation.md#私密登入驗收)逐站核准 |

單人權限僅涵蓋開站、指定機構的網域驗證及驗收。保管人復原、派送、鏈上治理、實名審查、資料調閱和其他管理權依原規則。兩把同步到同一裝置的 Passkey 或同機保管的多把鑰匙，只能驗證流程，無法證明有獨立人員分權。正式營運應重新建立正式用途的站台、獨立名冊、信任設定和還原紀錄。不得沿用試辦憑據、改用途或直接切網域。

```mermaid
sequenceDiagram
    actor A as 試辦管理員
    participant S as 開站後台
    participant K as 站外保管及核准端
    participant W as 隔離執行端
    participant N as 自有 BORG 節點
    participant R as 機構甲與乙
    A->>S: 認領後驗證備援 Passkey
    S-->>K: 名冊摘要及當版證據
    K->>S: 雙簽試辦發布憑據
    A->>S: 兩把 Passkey 核准目錄摘要
    K->>S: 停寫、還原後雙簽安裝
    S->>N: 核對部署錢包餘額與領款狀態
    opt 餘額不足，已授權領獎
        W->>N: 結算足額後領取指定驗證席獎勵一次
    end
    opt 確認無法靠獎勵補足且沒有未決領款
        S-->>A: 顯示本鏈差額付款 QR Code
        A->>N: 掃碼核對並轉帳
    end
    loop 錢包與存證，然後主人合約工廠
        K->>S: 透過交付端提供已驗章工單
        A->>S: 預覽後以兩把 Passkey 核准固定工單
        S-->>W: 匯出工單
        K->>W: 另核准費用、治理簽章、交易及派送
        W->>N: 逐筆核對，取得廣播授權才送出
        N-->>K: 終局收據及鏈上狀態
        K->>S: 匯入已簽署清單
        A->>S: 兩次核准並檢查載入版本與讀回
    end
    A->>S: 驗證兩站回呼，核准三個身分及測試範圍
    R->>S: 每站四次登入及一次取消
    R-->>K: 分別交付同一輪比對資料
    K->>S: 補查失敗案例，逐機構簽署結果
    A->>S: 逐站確認，維持僅驗收
```

## 準備單人名冊

Caloud production 的試辦站可採用[私密目錄隔離供應與復原](caloud-pilot-supply.md)。選用 `sealed-v1` 後請依該流程使用 `grant`、`provision`、`check`、`arm`。請勿把發布憑據、安裝票或三份材料另放入一般專案變數。

1. 保留已核實的兩卷、站台設定、稽核、認領及可還原備份。已認領者到 `/admin/staff` 為自己新增備援，完成試登入，再登入 `/admin/activation`。不新增假帳戶。先移除已用的認領或復原設定，確認沒有待復原或停寫狀態。
2. 由維運端獨立核對合約、派送、驗收三把不同的 Ed25519 公鑰，分別設定 `CAFECA_CONTRACT_SIGNER`、`CAFECA_WORKER_SIGNER`、`CAFECA_ACCEPTANCE_SIGNER`。不得與兩把站台保管鑰重用。不要把任何私鑰、原始簽署交易、機構密鑰放入網站或共用驗證變數。確認 `CAFECA_BORG_NODE=1`、`BORG_CHAIN_ID` 與所選鏈一致，`CAFECA_MODE` 與 `CAFECA_ENV` 均不可為 `production`。
3. 在「取得試辦授權」按「匯出名冊摘要」取得 `roster.json`，核對站台來源、專案、指紋、提交、信任摘要、唯一操作人及已驗證的憑證摘要。保管人另查映像、實際解析設定、Runner 身分和最近一次還原。應用只能核對簽章、摘要和執行時可見的條件，無法替管理員確認站外證據真實性。
4. 在站外備妥公開 `station.json`。自動建立錢包時提供已核對的 `allocation.json` 及含 `perTx, daily, deposit, stake, delay, tiers` 的 `limits.json`。依 [Program](../app/src/server/activation/program.ts) 和[角色規則](../app/src/server/activation/contract-policy.ts)核對兩批計畫。原流程仍可使用 `release` 和兩份 `{revision,plan,completed}` 草稿。
5. `evidence.json` 含 `image, compose, runner, restore, callbacks, scopes, expires`。`managed` 另需 `until`，以 Unix 毫秒指定自動領獎截止時間，須在簽發後、授權到期前。前四者是各項站外證據非全零的 64 碼小寫 SHA-256。`expires` 是專用鏈未來 7 天內或共用測試鏈未來 30 天內的 Unix 毫秒整數。尚無機構時用 `callbacks=[]` 關閉機構登記。機構就緒後需重新雙簽，指定兩個不同主機、不同於本站、無連接埠且路徑恰為 `/callback` 的完整 HTTPS 網址。`scopes` 先用 `["openid"]`，需要擴充才依序加入 `"openid l2"` 和 `"openid l2 pairwise_id"`，不開放收據。

以下命令在含原始碼和工具的 `app` 執行。離線組裝與簽署應在無 Caloud 執行環境、無部署私鑰的專用工作目錄，範例檔名改用儲存庫外的私有絕對路徑。保管人分別核對和簽署，只交換公開申請和簽章。保留原欄位順序。

```sh
umask 077
# 新鏈由 CAFECA 建立部署錢包，使用公開創世配置與限額
npm run --silent pilot -- managed station.json roster.json evidence.json allocation.json limits.json > request.json
npm run --silent pilot -- review station.json request.json
npm run --silent station -- sign pilot-release request.json "$MY_CUSTODIAN_FILE" station.json
npm run --silent station -- combine pilot-release request.json station.json "$SIG_A" "$SIG_B"
```

上例適用於[自動建立部署錢包的新鏈](caloud-deployment-wallet.md)。既有雙簽計畫與其他網路沿用站外工具的 `release` 模式與原角色。管理頁不需要上傳錢包、工單或匯入清單。

將組合後的發布憑據交付給核對過的站台。`sealed-v1` 使用 `grant` 載入等號後的完整內容，其他模式沿用 `CAFECA_RELEASE`。重新啟動後確認標題下顯示「一人用兩把 Passkey」，在「站台資料、部署計畫與稽核紀錄」核對提交、截止時間及兩張工單。每次先預覽，再以一把 Passkey 提案，五分鐘內用另一把確認同一份證據、理由及版本。站外角色或任一憑證變更、管理員增加、恢復帳號、換版、授權到期都要重驗。一般發布憑據不接受單一操作人，無法以環境開關降低門檻。

## 先安裝私密目錄

開放會員、機構或業務寫入前，`sealed-v1` 請執行[隔離安裝及還原驗證](caloud-pilot-supply.md#安裝順序)。其他模式請執行[目錄安裝的四個步驟](caloud-operations.md#建立私密目錄)。單人流程限原認領人的人員紀錄。先以兩把 Passkey 核准同一版本摘要，再停寫、還原試驗、核對當次快照、稽核與操作 ID，由兩位保管鑰持有人簽署 `directory`。只在隔離機密就緒後安裝。首次核准後超過一天或更換發布憑據，尚未安裝的單人決議只能以相同金鑰摘要重新提出。已安裝的目錄不可重建。保留兩卷及原人員紀錄，讀回後移除一次性安裝設定。

## BORG 工單、續作及讀回

本節的人工交付命令適用於舊模式。網站部署服務會自動準備與核對兩批工單、收據和設定。請勿同時執行兩種派送程序。

進入「開站檢查」後只看進度列下的目前任務。專用鏈的資金檢查在目錄安裝與連續同步完成後開始。CAFECA 從隔離的交付端取得已簽署的工單和清單，換裝置時也不用選檔。

| 目前畫面 | 管理員要做的事 |
| --- | --- |
| 正在核對部署錢包 | 等待核對，無法確認餘額或領獎結果時先不要轉帳。 |
| 正在累積或領取出塊獎勵 | 可以關閉頁面。系統會等候結算並核對入帳，不需要補款。 |
| 請管理員掃碼補足差額 | 只在無法靠獎勵補足時出現。核對專用鏈 13303498、地址和差額，使用支援該鏈的錢包掃碼一次。入帳後頁面會自動更新，請勿使用截圖或重複轉帳。 |
| 等待部署工單簽署 | 餘額足夠。等候簽署端交付，無須操作。 |
| 準備部署錢包與存證合約 | 按「核對部署內容」，核對鏈、付款帳戶、筆數與本次支出上限。明細內有完整摘要。 |
| 核對錢包與存證工單 | 確認理由後以第一把 Passkey 提案。內容不符就取消預覽。 |
| 用第二把 Passkey 確認 | 核對原提案及費用。最終核准後，已獲授權的派送端可立即送出交易。倒數只適用站內提案。 |
| 等待部署結果 | 等待核對鏈上收據與已簽署清單，收到後再核准匯入。工單到期仍須查明鏈上結果。 |
| 載入、重掃與啟用 | 等服務重啟並重新載入頁面。掃描完成後用 Passkey 核對並啟用。 |
| 主人合約工廠 | 依相同順序核對第二批 1 筆交易，再分開核准工廠清單。 |

已有合約時可從「其他操作」核對既有結果。網路中斷、回應不明或工具逾時時，先讀取進度並核對執行端紀錄。網站不會自動補送交易。首次提案後取消最後的確認對話框會保留待覆核提案，直到核准或到期。

從 `/admin/activation` 檢查同鏈、完整歷史及連續五分鐘同步，先確認有無相符部署。只接受核准計畫的鏈、創世雜湊、角色、工廠和 nonce。下表是此次費率草案的最高支出，`maxFee=30000000`、`priority=10000000`，單位為 wei/gas。以實際簽署前的重算值為準。

| 工單 | 筆數 | 本金 BOLT | 最高費用 BOLT | 本金與費用合計 BOLT |
| --- | ---: | ---: | ---: | ---: |
| 錢包及存證 | 29 | 0.02000000000 | 0.00195488400 | 0.02195488400 |
| 主人合約工廠 | 1 | 0 | 0.00010093605 | 0.00010093605 |
| 合計 | 30 | 0.02000000000 | 0.00205582005 | 0.02205582005 |

- Paymaster 存款及質押各 0.01。另核准單次領獎時預留最多 0.0000036 BOLT，餘下 0.00094057995 BOLT。未核准領獎時餘下 0.00094417995 BOLT。未分配金額不會自動支用。核對專用資金來源、部署地址、鏈上餘額及營運門檻，先取得交易授權。不將營運費、加值或補貼視為已核准。
- 依[工單步驟](caloud-operations.md#確定需要新建時)製作 `deployment` 證明、提案及匯出。`calls`、`transactions`、`dispatch`、派送者與保管雙簽、執行器 `check` 與 `submit` 各有不同用途。`check` 不廣播。治理多簽、部署者及執行端分開，網站沒有廣播能力。
- 執行器保留 `pilot-plan.json` 和 nonce 日誌。中斷後只承認已終局的連續前綴，依序填入 `completed` 後重新核准剩餘工單。任何雜湊、收據、程式或餘額無法確認就停下，禁止換部署者、刪除日誌或藉由換版重取額度。
- 匯入時用[內網核對工具](caloud-operations.md#核對與套用合約)。單人試辦的 `contracts` 輸入只含 `{revision,receipts}`，按計畫提供全部 29 筆交易雜湊。工具重建地址，以第一筆收據高度為起始高度，核對交易內容、費用、角色和程式。合約核准端簽署，後台匯入後等候重啟、金鑰重掃、重新載入瀏覽器及讀回。
- 錢包完成讀回後，主人合約工廠接續下一個 nonce。`owner` 輸入 `{revision,previous,receipts}`，使用當前錢包版本、一筆雜湊和上次工廠，首次 `previous=null`。分開匯入與驗證。重新發布若需覆核，使用原收據，不重新廣播。

## 兩個獨立驗收後端

1. 先確認兩家機構的責任歸屬、HTTPS、DNS、證據編號和測試資料處置方式。`/admin/rp` 只接受已簽兩個回呼，使用第一把 Passkey 取得 TXT 挑戰，在同一版以另一把確認。每家只交付給自己的後端一次顯示的密鑰。首次登記會固定這組回呼，停用或更新後舊授權失效。
2. 在開站頁建立專用的 A、B、C 三把可探索 Passkey。`participants.json` 只含三組公鑰座標，移至私有目錄並設 0600。於與當版一致、完成還原核對的隔離維護環境，設定 `CAFECA_MAINTENANCE_REVIEW=1`，執行下列第一行。不得使用正式會員、管理員憑證、直接輸入的地址或寄送完整檔案給機構。
3. 下載 `trial.json`，離線執行第二行，由驗收角色核對並簽署 `pilot`，用 `station -- proof` 產生站內提案檔。從「啟動雙站測試」提案並確認。測試群組一經核准即固定。每個身分到 `/start` 選用原測試 Passkey，首次使用時確認登記。

```sh
npm run --silent station:evidence -- testers participants.json > tags.json
npm run --silent pilot -- trial trial.json tags.json > trial-request.json
npm run --silent station -- sign pilot trial-request.json "$ACCEPTANCE_KEY_FILE"
npm run --silent station -- proof pilot trial-request.json "$ACCEPTANCE_PUBLIC" "$TRIAL_SIG" > trial-proof.json
```

兩個後端各部署一份[範例](../app/examples/private-pilot/server.mts)，只支援 `openid`。每個後端有自己的執行帳號、獨立密鑰、私有目錄與 HTTPS 反向代理。範例每個程序只處理一輪和一個瀏覽器，限隔離測試人員使用。反向代理保留原 Host、Origin、瀏覽器 Cookie 與請求長度，僅允許指定測試者，關閉含查詢參數、票據、Cookie、請求本文和回應標頭的存取日誌與追蹤。代理至同機 `127.0.0.1:10003`，可用 `PORT` 指定非特權連接埠。不得暴露應用內網端口。

每站 `CAFECA_RP_FILE` 使用儲存庫外的絕對實體路徑，目錄 0700、檔案 0600、由執行者擁有，無連結。JSON 只放該站的 `clientId, secret, issuer, redirect, run`。`issuer` 是本站完整 HTTPS 來源，`redirect` 必須等於該機構來源加上 `/callback`。`run` 使用開站頁的本輪代號，兩家相同。不要把站台管理員憑證、使用者資料或別家機構的密鑰帶到後端。

```sh
CAFECA_RP_ISSUER="$ISSUER" CAFECA_RP_ORIGIN="$RP_ORIGIN" CAFECA_RP_FILE="$CONFIG" npm run demo:pilot
```

從各機構首頁依引導分別登入 A、B、C、A，最後用 A 取消。每一步驗證回呼、工作階段及原始請求。兩站應各兌換四次、涵蓋三人、取消一次。各自的 `result.station-packet.json` 只含本輪比對摘要和來源證據。請透過可信管道確認來源，分別存為 `station-a.json`、`station-b.json`，權限 0600。不得交換原始 `sub`、`pairwise_id`、帳戶地址或權杖。一次性輸出不覆寫，重跑要重新核對本輪及設定。進階範圍須自行以 [exerciseInstitution](../app/sdk/acceptance.ts) 串接相同的後端流程，另備合法的合成實名情境。

## 逐站驗收及停止

在後台重新檢查實際活動，兩站均達門檻才可下載第一家的 `result.json`。站外驗收人員核對每家來源與回呼後，在離線環境執行下列步驟。

```sh
npm run --silent pilot -- merge result.json station-a.json station-b.json > sdk.json
npm run --silent pilot -- sdk sdk.json
npm run --silent pilot -- result result.json tags.json sdk.json checks.json > result-request.json
npm run --silent station -- sign private result-request.json "$ACCEPTANCE_KEY_FILE"
npm run --silent station -- proof private result-request.json "$ACCEPTANCE_PUBLIC" "$RESULT_SIG" > result-proof.json
```

- `merge` 比對同一輪、同一簽章金鑰代號、兩站六個不同的 `sub` 摘要及各站重登一致性。`openid` 共 32 項，SDK 核實其中 10 項。其餘 22 項列在 `outstanding`。包含重放、錯誤來源、撤權、換鑰、簽章端故障及日誌。請參閱[完整清單](../app/src/lib/acceptance.ts)與[驗收判準](caloud-activation.md#驗收資料與判準)。`openid l2` 共 38 項，追加 `pairwise_id` 後共 42 項。前一級兩站均有效才可擴大範圍。
- `checks.json` 只含 `run, scope, sdkDigest, evidence`。使用 `sdk` 輸出的摘要。`evidence` 的鍵恰好是缺少的案例，每個值包含 `passed` 正整數、`failed` 為 0、`digest` 為該案例證據的唯一非全零 SHA-256 小寫十六進位摘要。缺漏、失敗、跨輪或未複核的證據都不得簽署。站內匿名件數、站外 SDK 檔案及外部人員簽章各自只能證明部分事實。不可用合成測試結果替代實際營運查核。
- 在「核准單一機構與範圍」核准第一家，重新匯出第二家的 `result.json`，以新的序號和目標重新產生並簽署請求。同一輪可使用相同的兩份機構結果。已通過的試辦仍限原群組、原範圍、原期限，不能作為正式實名資格。
- 失去裝置、簽署人、憑據、同步或合約證據時停止擴權。若有風險，從開站頁執行「緊急停發」，或只在機構頁停用受影響的客戶端。保存去識別紀錄及派送日誌。依[復原與停止](caloud-operations.md#復原與停止)核對兩卷與授權，不能用舊映像回滾鏈上交易。

## 本機驗證

依[隔離測試說明](../experiments/README.md)準備 Node.js、Anvil 及拋棄式瀏覽器。使用合成站台、專用暫存目錄、開發測試鏈及虛擬驗證器，不能連至真實站台、掛載正式資料或注入正式金鑰。

```sh
(cd app && npm test && npm run test:pilot-chain)
(cd experiments/identity-browser && npm run test:pilot && npm run test:activation && npm run test:acceptance)
```

完成獨立建置後，`npm run test:pilot-supply` 會測試合成名冊、金鑰交接、唯讀檢查、雙簽安裝、重啟及復原，詳細條件見[本機合成驗證](caloud-pilot-supply.md#本機合成驗證)。

`test:pilot-chain` 檢查兩張工單、交易、收據、讀回、兩個機構處理器及逐站驗收。測試內使用合成的節點監督紀錄、DNS 驗證及補查證據。瀏覽器檢查單人與雙人開站的差異。真實 DNS、機構獨立性、硬體金鑰、BORG 終局性、保管與站外證據仍須向實際部署取證。
