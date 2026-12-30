# Caloud 試辦站的私密目錄供應與復原

`sealed-v1` 是已認領試辦站的選用模式。只有 Caloud 的 `production`、`purpose=pilot`、原管理員與已驗證備援 Passkey、專案自有 BORG 測試節點及 `openid` 可以使用。正式用途 `purpose=service` 使用[正式站名冊及目錄程序](caloud-operations.md#建立私密目錄)和正式金鑰要求。預設 Compose 未啟用此模式。

已安裝目錄並完成兩批合約設定的 `web-v1` 專用鏈試辦站，可另行核准[網站自動發布](caloud-website.md)。政策生效後，日常程式更新沿用原封裝，無須走下方的換版重封程序。首次安裝、換鑰、復原及新增交易權限仍須分別核准。

## 金鑰與資料放在哪裡

|位置|保留項目|操作限制|
|---|---|---|
|站外保管端|原登入簽發、身分保管庫、紀錄三份材料，及各自獨立的保管人簽署權|提供給離線工具的資料只走私有管道。不得放入命令列、專案變數、一般環境檔、工單、聊天或日誌。|
|Caloud 試辦環境|由平台為此環境產生的 32 位英數包裝金鑰|只有 app 映射，與 SESSION、CRON、節點和派送程序分開。管理平台、Runner 及 Docker 管理者仍在信任範圍。|
|原控制卷 `/app/deployments`|`.cafeca-pilot-supply`，包含公開的雙簽發布憑據、三份材料的密文及待執行的安裝票|固定位置、程序本人持有、0600、單一實體檔。與控制種子、站台紀錄一起備份。|
|原業務卷 `/app/data`|原管理員、憑證、權限、站台設定、決議、加密目錄和稽核|沿用已核對的實際卷名與世代，兩卷一起還原。首次安裝才寫入目錄。|
|網站程序|啟動時核對後才提供三份材料，僅在記憶體中使用|監督程序保留包裝金鑰供重啟網站。網站完成啟動檢查後清除該環境變數，不把三份明文寫到環境變數。|

[Caloud 使用手冊](https://caloud.tw/guide)及[變數實作](https://github.com/CAFECA-IO/Caloud/blob/63b80197f4852d108ac60082e7d3c356b2cf9ca2/crates/caloud-api/src/service/vars.rs#L450-L540)說明不同環境的變數來源。staging 可繼承 production 的一般變數，部分驗證也會讀取。`CALOUD_GEN_*` 依環境產生，驗證用值每次另建。[Runner 的注入規則](https://github.com/CAFECA-IO/Caloud/blob/63b80197f4852d108ac60082e7d3c356b2cf9ca2/crates/caloud-runner/src/envs.rs#L104-L127)允許 Compose 指定接收服務。操作前須確認實際平台版本與已解析設定符合這些條件。

只把[選用片段](../deploy/caloud/pilot-supply.compose.yml)的兩個映射合併到**該試辦專案原有的 app**，保留既有的卷、掛載與其他服務。切勿用片段覆蓋整份專案設定，或將包裝金鑰改成一般專案變數。不得讓建置、驗證、其他站台或實際派送程序取得 production 的值。若共用範本也套用於 staging，須隔離兩站的設定及卷，staging 不接受這項試辦授權。

## 升級網站部署模式

專用鏈已領獎、尚未部署合約的站台可以[保留原鏈升級](caloud-web-deployment.md#維運人員的一次性開站準備)。`roster` 與 `web-devices` 分別取得待簽名冊與裝置摘要。新授權綁定原領獎雜湊、創世、管理員、裝置及計畫，並更新信任摘要。只在原資料和控制卷核對一致時重封既有登入材料。不得重簽領獎交易、清空原紀錄或重建目錄。

## 已部署合約的同鏈換版

在 `web-v1` 的專用試辦站，使用 `deploy/caloud/dedicated/render.mjs` 的 `web-renewal` 模式。輸入上一份已確認的完整 Compose、原節點配置及啟動器摘要，指定現用的 `previousCommit`、`previousSupply`、`previousGenesis` 與新版本 `revision`。逐項比對原服務、資料卷、三把核准公鑰與網域，只更新程式版本及前版比對值。

1. 換版前核對原站備份、名冊、領獎收據及兩批合約的完成紀錄。有待核准提案、執行中工單或狀態不符時先停止。
2. 換版後、重封前，只有已驗過的前版目錄可回報 `awaiting-chain-review`。此時 `enabled` 必須是 `false`，登入、寫入、派送都維持關閉。六個 `/present/` 靜態檔可供下載及離線查驗。健康檢查通過只代表容器可供維運查核。
3. 從原 Runner 核對新映像、解析後設定、創世、名冊、資料卷及鏈上合約。保管人簽發新版發布授權，保留原計畫及領獎雜湊。使用 `grant` 重封原目錄，執行 `check` 後重啟並核對登入公鑰與節點。舊發布的交易委派及雙站驗收不能帶到新版。需新發布核准的業務維持關閉，禁止重送舊交易。

## 安裝順序

1. **先核實站台。** 保留原兩卷和可還原備份。核對 `CAFECA_STATION`、來源、提交、兩卷、既有 SESSION 與 CRON、三把核准公鑰及 `BORG_CHAIN_ID=28222`。清除已用的認領設定。使用預設 local 後端。不得混用舊容器內的 `CAFECA_RELEASE`、`CAFECA_INSTALL_DIRECTORY`、`CAFECA_KEY_VERSION`、`CAFECA_FEDERATION`、原始三份材料、調閱或部署私鑰。若有未結復原，先完成管理員復原。
2. **核准發布。** 維運人員獨立比對實際映像、解析後的 Compose、Runner、站台、還原及名冊。更換部署版本要重新取證。依[試辦發布流程](caloud-pilot.md#準備單人名冊)取得兩位保管人的 `pilot-release`。無機構時維持空回呼。以 `grant` 載入並重啟 app。核實後台呈現正確的單人名冊、到期時間和工單。此時登入目錄尚未啟用。
3. **管理員核對版本。** 在站外使用 `digest` 取得三份材料的版本摘要。管理員本人在 `/admin/activation` 分別使用兩把 Passkey 提案和確認同一摘要。網站不接收明文。在核准後 24 小時內完成停寫程序。
4. **隔離交接。** 安排維護時段，停止寫入及排程，在可信 Runner 使用已核實的同版 app、原本的環境隔離和卷。建議維護容器禁止連網，業務卷唯讀，只允許寫入控制卷的供應檔。執行 `provision` 及站外 `seal`，確認 `SEALED`。以 `check` 核對原始快照和稽核，目錄仍未安裝。
5. **實際驗證最新停寫備份。** 加密備份兩卷，包含控制檔、供應檔與所有隱藏標記。將最新封存交給授權復原人，在隔離環境使用站外復原鑰獨立解開，逐檔比對內容、權限和擁有者。重掛還原副本為唯讀，使用同一份可信設定執行 `check`。比對 `anchor`、`snapshot`、`audit`、`count`、`operation`、`keys`、`previous` 與原件及站外紀錄。必須另存本輪封存摘要與還原回執。較早的隔離演練或 `MATERIAL_CHECKED` 都無法單獨證明這次備份可用。
6. **允許一次安裝。** 兩位保管人核對最新停寫及還原證據，依[安裝票格式](caloud-operations.md#建立私密目錄)各自簽署 `directory`，效期最長一小時。`restore` 必須綁定本次還原。用 `arm` 存入票據，核對 `TICKET_STAGED` 及 `check` 的 `armed=true`。操作安裝票無須把包裝金鑰交給核准者。不要把安裝票另放到一般變數。
7. **啟動與讀回。** 保持單一寫入者，重啟已核實的 app。啟動時再驗雙簽、站台、決議、版本、快照、稽核和票據。既有安裝鎖保護首次寫入。確認目錄、原人員、稽核及讀回後才移除供應檔內的票據。再次執行 `check`，應為 `installed=true`、`armed=false`。核對登入 JWKS、原管理員試登入和重建結果，再恢復排程。把新快照另行備份。

目錄載入只代表簽發材料可用。合約核准、實際廣播、兩個 HTTPS 回呼、三個合成身分及兩家機構的逐項驗收仍依[試辦流程](caloud-pilot.md#兩個獨立驗收後端)分別核對。未獲授權不得建立機構、移轉資產或切換網域。

## 維護工具

容器工作目錄為 `/app`，以網站程序身分執行 `node scripts/pilot-supply.cjs 動作`。站外可使用同版原始碼的 `npm run --silent pilot:supply -- 動作`。每個輸入均為一行 JSON，UTF-8。程式只接受動作名稱，沒有 HTTP 入口。只可在可信的本機程序間傳遞資料，停用終端記錄及除錯輸出。

|動作|輸入欄位|核對結果|
|---|---|---|
|`status`|無|讀取公開狀態和 `previous`。`PUBLIC_CHECKED` 只表示公開發布憑據有效，尚未測試解密。|
|`roster`|無，隔離維護環境設定 `CAFECA_MAINTENANCE_REVIEW=1`|使用兩個唯讀卷，按管理頁同一條件重新產生名冊申請。無須原授權或包裝金鑰。|
|`grant`|`previous, release`|首次只存公開發布憑據。更新要求較晚簽發的有效雙簽，重新綁定密文並撤下先前的安裝票。|
|`digest`|`version, materials`|僅站外。輸出 `version, keys`，供後台核准。|
|`provision`、`recover`|`previous, release, version, keys`，再輸入一次性密文|前者限已核准、尚未安裝的原站台，後者限已安裝的原目錄。輸出 `SEALED` 後仍須 `check`。|
|`seal`|`challenge, fingerprint, expected, materials`|僅站外。回傳單行加密封包，不得存入日誌或聊天。|
|`check`|無|比對密文、原金鑰摘要、目錄或初始化副本、已簽發的授權記錄和稽核。唯讀，不清票。|
|`arm`|`previous, ticket`|檢查並暫存雙簽票。必須另以相同環境完成啟動。|
|`testers`|三組 `qx, qy` 公鑰組成的 JSON 陣列，維護旗標同 `roster`|確認合約讀回、核准和目錄，輸出測試群組摘要。不可使用真人或管理員憑證。|

- `previous` 是本次核對過的供應檔 SHA-256。確認尚無檔案時才用 JSON 的 `null`。每次成功更新都會傳回新的摘要，請同步留存於可信站外紀錄。遇到不符時先查明原因。
- `release` 與 `ticket` 分別取 `station -- combine` 輸出等號後的完整 base64url 字串，不含變數名稱。`status` 和 `check` 回傳的 `release` 則是發布內容摘要。不要把摘要當成完整雙簽。
- `materials` 僅含 `LOGIN_SIGNING_KEY`、`CAFECA_IDENTITY_VAULT_KEY`、`CAFECA_RECORD_SECRET`。各為不同的非零 64 位小寫十六進位字串。`version` 使用原先公開核對的版本名稱。`digest` 與 `seal` 只從管道或 socket 接受明文，拒收終端、一般檔案及部署環境。由站外保管程式直接送入，不要手動製作明文檔或用 shell 引數傳入。
- `provision` 或 `recover` 先回傳 `PS1.` 開頭的挑戰及完整指紋。請由可信 Runner 終端另行核對指紋。站外 `expected` 由獨立證據組成，含 `action`、`anchor`、`release`（發布內容摘要）、`keys`、`version`。不得僅複製挑戰裡的欄位充當核對。一次性 X25519 接收鑰有效 8 分鐘，第一個封包即消耗請求。交接使用 JWE ECDH-ES 和 A256GCM。控制卷密文另以 HKDF-SHA256 及 AES-256-GCM 綁定站台、雙簽與版本。

## 重建、失效及復原

|狀態|處置|
|---|---|
|重建相同已核實的環境|沿用兩卷與相同包裝金鑰。確認實際執行證據未變，重啟後重讀原目錄。既有身分代號不重新分配。|
|授權失效、映像、名冊或設定更換|停止放行。可用 `roster` 重新產生申請。核實站外證據後取得更新的雙簽，執行 `grant`，再次檢查並啟動。未安裝的舊決議須以同一摘要重新核准。重新核實合約及機構授權，保留歷史交易收據。|
|包裝金鑰遺失或供應檔受損，原目錄仍完整|保留原件，核對兩卷及站外快照。在還原副本以新專用包裝金鑰、目前有效的發布、原三份材料及原版本執行 `recover`。須能解開已存在的目錄。以 `check` 核對後再重啟。比對原 JWKS、管理員、權限、同站代號穩定及跨站不同。舊備份仍須單獨保管。|
|有暫存檔、安裝鎖、卷不符、未完成的安裝或原三份材料遺失|維持停寫並保存原件。比對操作 ID 和最新可還原的完整兩卷。不可刪鎖、手改 JSON、換成空卷或再次初始化。確定已成功寫入的同一筆安裝票可由啟動程序核對後清除。|
|管理員裝置復原中|先完成原認領管理員的復原和備援 Passkey。期間不開啟目錄。另行核准新名冊後再恢復。|

程式能核對已簽內容、可見環境、卷和材料，無法自行證明實際 Runner、映像或外部備份真實性。若兩卷與供應檔一起回退，必須由站外紀錄發現。包裝金鑰與三份原材料需分開控管。此試辦模式無法代替正式 HSM、多方保管或獨立資安驗收。

## 本機合成驗證

以 Node.js 24 在無站台資料的獨立工作目錄執行。安裝依賴後從儲存庫根目錄開始。

```sh
node --test deploy/caloud/pilot-supply.test.mjs
cd app
npm test
CAFECA_STANDALONE=1 npm run build
npm run test:pilot-supply
```

第一項只用 Docker Compose 的 `config` 檢查映射。最後一項需要本機回環連線，會使用臨時卷、隔離的 CLI、實際網站程序及合成憑據，停用背景工作與 BORG 網路。上述測試不接入 Caloud，也不構成線上驗收。
