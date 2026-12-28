# 私密登入、系統換鑰與實名治理

適用於新建的 CAFECA 站台。身分證持有人和管理員保留原帳戶、裝置公鑰及角色。服務金鑰按用途輪替。舊站的資料和鏈上權力另見[封存紀錄](archive/legacy-migration.md)。

## 信任與揭露

| 用途 | 由誰判斷 | 機構可取得 |
| --- | --- | --- |
| 私密登入 A | CAFECA 核對站台來源、請求、原 Passkey、裝置、帳戶及同意 | 只在此來源使用的 `sub`，另依核准範圍取得資格、同人代號或收據 |
| 實名查核 | CAFECA 以自有 BORG 節點的已確認高度，核對已安裝模組、復原狀態、正式簽發、證據及效期 | `l2: true`。資料不一致、節點過舊、錯鏈或查無資格時中止 |
| 隱藏帳戶的獨立證明 B | [實驗](../experiments/README.md)的錢包與驗證端，採合成帳戶及兩份本機鏈狀態 | 僅實驗輸出。正式註冊及登入拒絕 B，沒有自動降級 |

CAFECA 能辨識使用者及機構。網站可從其他途徑取得電子郵件、IP、瀏覽器特徵、公開轉帳或簽署證據。分站代號只限制登入資料造成的關聯。機構串接、同意及撤權見[後端指南](integration.md)。

## 首次啟用

**Caloud 新站**　先完成站台綁定及[管理員名冊](caloud-operations.md#核准方式)核准。採個人名冊時，只需一位管理員驗證兩把不同的 Passkey，再由站外保管人驗證還原，透過[受限初始化](caloud-operations.md#建立私密目錄)保留人員和稽核。請遵守下列金鑰隔離原則。下方 `init-private` 和直接安裝指令僅適用於非託管的空白本機實驗站。禁止對已受站台控制紀錄保護的資料手動換檔。

1. 確定長期的 `PUBLIC_ORIGIN` 與 Passkey RP ID。正式使用 HTTPS，固定原站來源。每個環境使用獨立金鑰與資料卷。單站只可有一個寫入程序。
2. 設定 `CAFECA_FEDERATION=private`。準備獨立的 `SESSION_SECRET`、`CAFECA_RECORD_SECRET` 和 `CAFECA_IDENTITY_VAULT_KEY`。前兩項建議各用至少 32 隨機位元組的十六進位字串，最後一項固定為非零的 32 位元組十六進位字串，無 `0x`。不得把同一秘密改名或換編碼重用。
3. 正式環境用 `CAFECA_MODE=production`、`KEY_BACKEND=pkcs11`，配置 HSM 模組、Token、PIN 與專用的 `PKCS11_LOGIN_LABEL`。登入及調閱使用分開的 P-256 物件，KYC 簽發使用 secp256k1。私鑰須不可匯出。獨立驗收 HSM 權限、備援、故障切換和稽核。開發才使用 `LOGIN_SIGNING_KEY` 等本機金鑰。停用舊 `KYC_PAIRWISE_KEY`、`NEXT_KYC_PAIRWISE_KEY`、`PKCS11_PAIRWISE_LABEL` 與 `PKCS11_NEXT_PAIRWISE_LABEL`。
4. 只在全空本機實驗站由維護程序注入設定。CLI 不會自行載入 `.env.local`。在儲存庫和資料卷外建立使用者獨佔的工作目錄。

```sh
cd app
umask 077
work="$(mktemp -d)"
npm run identity:rotate -- init-private "$work"
```

確認輸出 `store.initialized.json` 模式為 `0600`。僅在新站停止服務、尚無業務資料時，將它安裝為 `data/store.json`。啟動後查 `/.well-known/cafeca-configuration` 的 `enabled`、`issuer`、`cafeca_modes_supported` 及 `/api/federation/jwks`。未啟用時只回報停用。目錄毀損、金鑰不合或站台變更時停止，應復原匹配的副本。不可重新初始化既有資料。

### 身分對照

加密目錄保存帳戶與機構來源的隨機登入代號、自然人與來源的隨機同人代號、客戶端密鑰摘要及收據。來源含協定、主機和非預設連接埠。同一人可有多個帳戶。BORG 主人憑證另用 `borg-owner` 範圍。每次換鑰保留這些代號，僅以新索引鍵重算證件索引。未開啟目錄時無法提供上述 BORG 憑證。使用者的私人通訊密鑰由裝置管理。

## 同站資料換鑰

先在副本演練。正式維護要停止所有寫入、排程和簽發，核對尚未完成的鏈上作業，備份完整資料、合約設定、稽核與對應密鑰版本。維護標記只防止新請求，無法中止已送交易。原站與副本的完整性要另外核對。以下沿用 `app` 工作目錄，`copy` 指向新的 `0700` 目錄，其中有凍結後的 `store.json` 私有副本。

| 階段 | 指令 | 輸入與結果 |
| --- | --- | --- |
| 盤點 | `npm run identity:rotate -- inventory "$copy"` | 只列加總與阻擋原因，包括證件索引、來源、文件及連結 |
| 演練 | `npm run identity:rotate -- verify "$copy"` | 由標準輸入接收佐證，以暫時金鑰驗證。無輸出封包 |
| 產生 | `npm run identity:rotate -- rotate "$copy"` | 使用原設定與獨立新金鑰，寫出 `identity.rotated`。綁定來源、完整快照和目標密鑰 |
| 重開 | `npm run identity:rotate -- materialize "$copy"` | 換成新設定，以同一個原始快照和封包寫出 `store.rotated.json`。拒絕覆蓋既有檔案 |

- `verify` 與 `rotate` 的標準輸入為一個 JSON 物件。`documents` 陣列對每個現存證件索引提供一份原始佐證，`origins` 陣列列出所有已登記 HTTPS 來源，包括停用中的機構及調閱網域。空目錄示例為 `{"documents":[],"origins":[]}`。請由受控程序直接提供，勿貼到命令列、聊天或日誌。只有摘要時無法重算新索引。缺漏、重複或未知來源會中止。
- `NEXT_IDENTITY_VAULT_KEY`、`NEXT_RECORD_SECRET`、`NEXT_SESSION_SECRET` 分別對應前述三個用途。啟用文件時另需 `CAFECA_DOCUMENT_STORAGE_KEY` 及 `NEXT_DOCUMENT_STORAGE_KEY`，各為 32 隨機位元組的無填充 base64url。重開時以新值取代原用途變數並移除預備值。文件會重新加密及解封，比對原文、簽章及可讀取者。保留每一版文件簽發公鑰，供驗證歷史完成包。
- 檢查新舊目錄、帳戶及管理員數量、原 Passkey、同人代號、現有文件、公私訊息及外部連結。兩家測試機構須各自延續原代號，彼此不得相同。短期登入、未兌換代碼、挑戰、員工邀請及待處理配對失效。保留掛失、重播防護、歷史證據與有效的調閱授權。
- 未處理的交易、舊代理、儲存在資料檔中的 BORG 金鑰、舊站參照、不完整的身分佐證或未知欄位均阻擋。不得從原始資料刪除欄位以通過查核。
- 驗收後在停寫狀態下成套套用檔案與金鑰並重啟。重新開放前可一併復原原資料與對應設定。已受理新寫入或已變更鏈上權限後，先停寫、對帳及安排新的治理交易。切回程式版本不會撤銷鏈上交易。禁止重新啟用已失陷的舊密鑰。

### HSM 查核

用 `npm run hsm -- status` 自我測試已配置的簽發及調閱金鑰。沒有物件標籤、同名權杖、同名物件或無法確認匯出屬性時須先停止。準備預備 KYC 金鑰時，只有查詢成功且標籤未被使用才能建立新物件。公私鑰缺一、曲線不符、裝置離線或權限不足均應先由保管人員處理。[模擬設備測試](../app/src/server/keys-pkcs11.test.ts)只核對上述查詢和建立條件。正式執行前仍需實體設備簽驗及獨立權限審查。

### 其他系統金鑰

使用獨立隨機的 `CAFECA_ROTATION_CHECK_KEY`（32 位元組十六進位），以相同私有工作目錄分別在原設定執行 `keys-source`、新設定執行 `keys-target`，最後執行 `keys-compare`。指令格式均為 `npm run identity:rotate -- <操作> "$copy"`。限 30 分鐘內比對一次性密封標記，操作後依保管政策清除暫時金鑰與封包。結果只涵蓋[已列出的用途](../app/src/server/rotation/service-key-check.ts)。`changed` 不能證明獨立生成、正式授權或舊權撤銷。

| 用途 | 另行驗收 |
| --- | --- |
| 登入簽章 | 使用 `PKCS11_NEXT_LOGIN_LABEL` 或開發用 `NEXT_LOGIN_SIGNING_KEY` 預告公鑰。只有 `cafeca_active_kid` 可簽發。先讓既有短效權杖到期，再提升新金鑰、移除預備值並驗證舊簽章被拒 |
| 機構與調閱 | 登入密鑰經 DNS 重驗後立即更換。調閱 API 密鑰、公鑰及 `PKCS11_DISCLOSURE_LABEL` 獨立輪替與驗章 |
| BORG、代付、存證與營運 | 須另查 BORG 的發行者認可、主人合約、代送額度、合約可換權限、待確認交易及餘額。已有主人紀錄時保留舊 salt 的對應。比對不會轉帳或改變外部授權 |
| 平台備援與文件 | 逐戶查驗已安裝的備援金鑰。治理根輪替不會更新各戶既有委任。文件簽發換用新 Ed25519 密鑰時須保留可信歷史公鑰 |

## 實名治理

[RotatingAttestationRegistry](../contracts/src/registry/RotatingAttestationRegistry.sol) 建立唯一的 [IdentityRegistry](../contracts/src/registry/IdentityRegistry.sol)。`attestation` 是上層治理地址，`identityRegistry` 是其第一個 CREATE 產生的子合約。兩代 Keyring 與 Recovery 讀取上層角色，個人及企業實名寫入子合約。代付、企業成員與查詢共用同一份資格。匯入時須核對地址推導、雙向引用、模組來源、創世區塊和已確認高度。

| 操作 | 權限效果 | 對原有資格的影響 |
| --- | --- | --- |
| `rotate(role, expected, next)` | 核對原角色，一筆交易切換 KYC、發卡或復原根之一。零地址停發，歷任地址不可重用 | 正常 KYC 換鑰保留每筆原簽發者、序號、證據及原效期。舊鑰不能新增或變更資格 |
| `nominate` → `accept` | 提名接收方並綁定三個全新地址及期限。接收方核對提案序號後一次接管 | 不改使用者帳戶、Passkey 或歷史記錄。原治理失去上層操作權 |
| `cancel`、換鑰或 `distrust` | 撤銷待受領提案。到期提案也須先取消才可重新提名 | 舊提案不能在重提後使用 |
| `suspend`、`revoke` | 依帳戶和下一個序號停權或撤銷 | 影響指定帳戶，過期、停權與撤銷不會因換鑰恢復 |
| `distrust(signer)` | 金鑰失陷時取消該 KYC 簽發者的歷史信任，現任同時停發 | 影響該簽發者仍在使用的個人及企業資格，需重審。不可當作一般輪替 |

### 新站部署與多簽

Caloud 使用[隔離工單及清單簽核](caloud-operations.md#確定需要新建時)，禁止將部署者金鑰放進網站。以下舊 CLI 步驟僅供獨立開發環境對照，不能作為託管站啟用方式。執行部署及提案可能動用資產，必須另行授權。KYC 正式簽發者需 `PRODUCTION`，發卡、復原、代付、治理與部署權限須分離。原型資格不能透過輪替升等。

1. 可用 `npm run multisig -- deploy --owners <地址清單> --threshold <門檻>` 在全新環境建立多簽。既有多簽下另建接收方須用 `--candidate`。建議正式簽署使用獨立裝置及已審查的簽署流程。
2. 完整部署使用 `npm run deploy`，另依需要執行 `npm run deploy -- --erc7739`。先準備正確的 CREATE3 工廠。正式部署 `--create3-factory` 需預先備妥 `.env.create3` 及專用帳戶手續費。存證 `--cafeca-anchor` 另指定 `ANCHOR_OPERATOR_ADDRESS`，正式模式不自動轉入營運費用。新身分套件採 `CAFECA_IDENTITY_V3` 部署標籤。首次完整部署會設定代付額度及送出存款與質押交易，請先審查 `PAYMASTER_DEPOSIT` 及 `PAYMASTER_STAKE`。固定地址已有代付合約時停止完整部署，先核對已完成的交易與部署檔。後台 `/admin/contracts` 查驗後才可套用。`--identity` 已停止，禁止藉重新部署更換既有錢包。
3. 日常 KYC 換鑰先設定獨立的 `PKCS11_NEXT_KYC_SIGNER_LABEL`，執行 `npm run cutover -- prepare`、`plan`、`execute`。只有本機測試鏈可搭配 `--skip-gate` 由測試治理者直接送交易。正式環境的 `execute` 提供多簽提案指令並以狀態 2 暫停。核准及執行後重跑查驗 `applied`，再提升新標籤、撤下預備設定並重啟。正常操作只用同級正式簽發者。
4. 整組治理接管用 `npm run multisig -- handover --receiver <新多簽> --kyc <新地址> --card <新地址> --guardian <新地址>`。首輪由現任多簽提名，CLI 預設期限一天，合約上限七天。第二輪用相同參數建立接收方提案。兩屆成員在接管時須分開。多簽接管後不得交回單一地址。若多簽成員變更導致角色重疊或門檻降至兩人以下，治理合約會拒絕該多簽操作，須先在多簽端恢復合規設定。
5. 成員獨立核對鏈、合約、呼叫資料、金額及序號。`sign <檔案> --multisig <本輪多簽>` 由各成員在自己的環境執行。`execute <檔案> --multisig <本輪多簽>` 由代送者執行。完成後以 `status --multisig <新多簽>` 確認治理與三種角色，更新部署參照，驗證舊角色無法操作。稽核與額度另由 `operations --audit` 或 `operations --limits` 明確處理。
6. [合約測試](../contracts/test/RotatingAttestationRegistry.t.sol)、[本機部署與接管](../app/scripts/registry-chain.mjs)及[瀏覽器驗證](../experiments/README.md)僅使用合成資料。正式環境仍需獨立合約審查、HSM 驗收、權限盤點、恢復演練與真實節點確認。
