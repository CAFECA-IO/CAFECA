<img src="app/public/brand/cafeca.svg" alt="CAFECA" width="208" height="56">

# CAFECA 個人數位身分證

**持有人選擇出示什麼，查驗人自己決定信任誰。** 例如活動入場只需證明年滿 18 歲，毋須出示生日、姓名、照片或錢包地址。任何人都能用相容工具當面查驗，無須 CAFECA 帳號、機構登記或平台逐次核准。

### 第一次當面查驗

1. **各自準備。** 雙方先在各自的裝置保存離線工具，關閉網路後重開確認可用。持有人向獨立簽發者取得證明，查驗人另行核對簽發者指紋、可證明的項目和最新整批狀態。想先練習，可由持有人選「出示證明」→「用範例練習」。
2. **選一項。** 在首頁分別選「出示證明」和「查驗他人」，選相同項目。登入和帳戶鎖定畫面也可直接選「免登入查驗他人」。查驗人掃連線碼，持有人掃請求碼。核對雙方相同的 8 碼後，持有人在本機解鎖，查看接收方、用途和實際內容，再決定是否確認出示一次。
3. **自己驗章。** 查驗人掃加密回應，在自己的裝置確認簽發、當次持有、效期及狀態時間。只信自己裝置的查驗結果。姓名證明會揭露全名，仍須另行核對眼前本人。

**CAFECA 停止服務時**，已保存的工具可用有效資料繼續運作，不必連上網站或 BORG。證明每份使用一次，效期最長 7 天。整批狀態最長有效 24 小時，過期須另向簽發者或可信鏡像取得更新。無法更新時只顯示無法確認。其他人也能自行簽發、散發靜態工具或使用[獨立查驗器](app/examples/offline-verifier/reader.mjs)。詳見[取得單檔版、簽發、撤銷與驗收](docs/offline-presentation.md)。

登入 CAFECA 後，可另以本人或企業身分簽署文件，與個人或企業 AI 代理對話。建立身分、實名、代表權和動用資產各有獨立的核准條件。首頁提供四種身分情境示例和 BOLT 預算試算。

**目前為開發原型。** 文件服務須另設保管與簽發金鑰。企業委任須有正式實名和可查詢任期的新版成員合約。獨立服務預算合約只有本機測試，首頁試算不會連接錢包、送出交易或開啟自動扣款。

| 我要做什麼 | 入口 | 核准與限制 |
| --- | --- | --- |
| 當面出示 | `/present/index.html#show` | 只支援年滿 18 歲或經核實姓名。未解鎖及確認前不交付。只用合成資料測試 |
| 查驗他人 | `/present/index.html#verify` | 免登入。事先採信簽發來源，當面驗章。未採信、過期或已撤銷都不放行 |
| 分享聯絡方式 | `/chat#share-contact` | 主動顯示含代稱或帳戶地址的聯絡碼。聯絡碼無法證明身分 |
| 登入、新增裝置、掛失 | `/start`、`/link`、`/security` | 新裝置先驗證新 Passkey，已登入裝置核對六位碼並核准。可個別結束登入。從另一把有效 Passkey 掛失時，本站也會拒絕該憑證的同步副本。鏈上撤權須另查交易結果 |
| 體驗[直式身分卡](docs/physical-card.md) | `/start`、`/card` | 點卡面試按右側指紋確認和左側取消。登入、文件簽署及單次付款範例不讀取指紋、不簽署。另行綁定的瀏覽器模擬卡能以主金鑰簽署，實體硬體尚未發行 |
| 登入合作機構 | `/authorize`、`/security` | 使用機構專屬代號，不交付錢包地址。可另同意提供實名資格、同人代號或調閱收據，並以 Passkey 撤回 |
| 取得代表權、委任同事 | `/company`、`/admin/entity` | 商工登記與代表權分開查核。按人、文件類別、金額與期限委任。任一方可撤回。離職再任須取得新委任 |
| 以本人或公司名義簽約 | `/documents` | UTF-8 純文字及最多三份文字附件。企業件由受任人簽署、代表人覆核，最後由相對人確認。完成後可離線驗章及另查現有代表權。簽約不會付款 |
| 私人文字 | `/private` | 先接受聯絡邀請，再核對雙方裝置的安全碼。每人限一個瀏覽器。平台保存密文及傳送資訊 |
| 一般聊天、企業 AI | `/chat`、`/settings/agents` | DropHere 處理一般聊天與檔案。平台及代理服務方可讀取傳給 AI 的文字。撤權後無法透過本站重新讀取先前授權的用戶訊息 |
| 登記或停用企業 AI | `/company/agents`、`/oauth/authorize` | 代表人以 Passkey 核准設定與 MCP 連線。改用途須重新取得用戶同意，換密鑰後舊權杖失效 |
| 管理自己的 BORG 代理 | `/settings/borg` | 主人合約可向自己的代理撥入 BOLT 或依協定收回。逐筆核准。待確認時查詢原交易。既有撥款未限制服務用途 |
| 了解 AI 自動支出 | `/#budget` | 固定服務與收款人，限制總額、單筆、連續 24 小時金額及次數。已在本機驗證[多簽換鑰與退款](docs/identity-implementation.md#服務金鑰與預算分離)，尚未串接真實服務 |

[實作、驗章與驗收方式](docs/identity-implementation.md) · [平台策略](docs/digital-identity-strategy.md) · [代理預算規則](docs/agent-spending-policy.md) · [風險與上線條件](docs/digital-identity-review.md)

> 下列管理員、合約和機構設定只適用於託管服務。當面出示和獨立查驗可單獨使用。機構登入預設關閉。新站先完成[同站換鑰與實名治理設定](docs/identity-services.md)。每次輪替工作階段金鑰後，會員和管理員使用原 Passkey 重新登入。

## 專案目錄

| 目錄 | 內容 |
| --- | --- |
| [`contracts/`](contracts) | Solidity 合約（Foundry）：帳戶、工廠、Keyring／Recovery／Channel 模組、Paymaster、登記合約與 [BOLT 代理服務預算](contracts/src/borg/AgentServiceBudget.sol) |
| [`app/`](app) | Next.js 16 原型：個人身分、代表權、文件、通訊、票券、安全與恢復 |
| [`docs/`](docs) | 文件：[第三方串接指南](docs/integration.md)（授權、用戶資訊、KYC 資料）、[API 說明](docs/README.md) |

快速開始請見各目錄的 README。從 GitHub 匯入 [Caloud 部署](docs/caloud.md) 時，使用儲存庫根目錄，對外服務選 `app`，連接埠填 `10002`。

Caloud 管理員先依[認領流程](docs/caloud-operations.md)建立並驗證兩把不同的 Passkey。啟用[網站部署](docs/caloud-web-deployment.md)後，一位管理員就能從 `/admin/activation` 依序核准錢包與存證、確認設定、啟用錢包，再部署並設定主人合約工廠。網站顯示目前要做的一步與交易進度。日常操作不需終端機、上傳錢包或讓保管金鑰的 Mac 保持連線。

站外人員在開站時一次核准限定計畫。網站不能讀取部署私鑰。新正式站使用個人憑證名冊，已發布的舊雙人名冊須重新授權才會改用新規則。[Caloud 單人試辦](docs/caloud-pilot.md)另限原認領人、BORG 測試鏈、指定機構及合成身分。節點需保有完整歷史，連續五分鐘與參考站同高相符。[公開預檢](deploy/caloud/observe.mjs)分別報告版本、節點與各項功能。

舊站配對、資料移交與重播工具已[獨立封存](docs/archive/legacy-migration.md)。主線不提供跨站遷移。零知識證明僅在 [experiments](experiments/README.md) 使用合成資料驗證。

開發與送審請參考[註解與 PR 規範](CONTRIBUTING.md)。

## 其他能力與相關文件

| 功能 | 說明 | 文件 |
| --- | --- | --- |
| 數位身分 | 裝置 Passkey 登入，依帳戶已啟用的方式恢復 | [身分授權與復原](docs/identity-implementation.md) |
| 實名驗證 | 實名簽發寫入治理合約建立的唯一資格登錄，日常換鑰保留原始資格證據 | [治理與撤權](docs/identity-services.md#實名治理) |
| Sign in with CAFECA | 管理員在 `/admin/rp` 驗證機構網域並設定精確回呼網址 | [串接指南](docs/integration.md) |
| 聊天與通話 | 經 DropHere 的文字、位置、檔案與視訊通話；先邀請、對方同意後才能聊天；任一方可刪除聊天室（2027-01-01 起含對方的內容） | 服務條款第五條 |
| 智能代理 | 有代理管理權的公司代表所登記的 AI Agent，以 MCP（OAuth 2.1）在用戶同意後傳送通知；通知顯示在聊天的「智能代理」區 | `/agent-docs`、服務條款第六條之一 |
| 區塊鏈智能代理 | CAFECA 擔任 Borg drone 的主人身分發行者：主人合約（ERC-1271）、配對（輸入主人地址或掃 QR）、對話與撥 BOLT | [drone 收件匣與配對](docs/borg-drone-inbox.md)、ADR-15 |
| 系統通知 | 小鈴鐺只放 CAFECA 的系統通知（帳號、代稱、實名驗證、區塊鏈智能代理的加入請求） | — |
| 管理後台 | `/admin`：KYC、法人、資料調閱、帳號、代稱、智能代理、區塊鏈智能代理、網站設定、BorgChain 合約地址、稽核 | [後台設計規範](docs/admin-design.md)、[合約地址設定與復原](docs/caloud.md#管理後台設定合約地址) |

## 開發狀態與待開發功能

> 2026-12-24 更新。2027-01 版服務條款與隱私權告知（`app/content/terms/2027-01/`）已審閱通過，將於 2027-01-01 生效；生效前的公告已在 App 顯示。

### 等待外部或需要決定

| 項目 | 狀態 | 需要 |
| --- | --- | --- |
| 區塊鏈智能代理的實機測試 | CAFECA 端（收件匣、配對、第 1／2 版憑證、主人合約多裝置）以本機鏈與 Borg 測試向量驗證過 | 以真的 `droned pair` 與 BorgChain 跑兩種配對方式；Borg 的協定升級（`claimOwner`、第 2 版憑證） |
| 區塊鏈智能代理的金鑰 | 發行者與代送錢包金鑰加密保存在資料庫（非正式模式） | BOLT 有實際價值前改用 HSM、開啟正式模式，發行者地址請 Borg 平臺重新認可 |
| 正式實名簽發 | 新合約在部署時固定簽發等級。原型不能透過換鑰升級 | 校準審核流程，準備獨立 HSM、正式簽發者及多簽治理，驗收失陷撤權 |

BORG 代理功能由站台設定開關。企業代理對話可用 `AGENT_CHAT=0` 關閉，使用者仍須授予對話權限。

### CAFECA 待開發

- **區塊鏈智能代理**：配對頁在 App 內開啟的深連結（需要原生 App 的 universal link）。
- **合約**：ERC-7739 防重放封裝已完成（合約、錢包、伺服器、升級流程、測試），**尚未部署**；部署方法見 `docs/erc7739-deploy.md`，建議先稽核 `KeyringValidator2.sol`。
- 在 `app/` 執行 `npm run typecheck`、`npm run lint`、`npm test`，在 `contracts/` 執行 `forge test --offline`。測試使用合成資料或隔離的暫存目錄。正式放行還須實機、故障復原、權限與合約驗收。

### 近期完成（2026-12）

- 管理後台設計規範、確認對話框、統一 toast、網站設定（測試網緞帶）。
- 系統通知與聊天分流：小鈴鐺只放系統通知，智能代理的通知改在聊天的獨立一區。
- 所有載入改用 skeleton 與載入動畫；沒有資料時顯示靜態插圖（`docs/design-system.md` 7.16）。
- 刪除聊天室（C3）、聊天邀請與聯絡人（C2）、區塊鏈智能代理配對（C1，Borg 配對規格第 2 版）。
- 修正主人身分憑證摘要的編碼錯誤（之前簽出的第 1 版憑證無法在鏈上登記）。
- 2027-01 版條款生效前公告：App 頂端提示、一次性系統通知，條款與隱私權頁可預覽新版（`?v=2027-01`）。
- 智能代理雙向對話：智能代理以 MCP `send_message`／`list_messages` 傳訊，會員在聊天的智能代理對話中回覆。
- 主人合約多裝置：設定 › 區塊鏈智能代理可把帳號中其他裝置的 Passkey 加入或移除（至少保留一台）。
- 會員端改用共用的確認對話框，不再使用 `window.confirm`／`window.prompt`。

## 區塊鏈與網路

Caloud 部署會各自啟動 [BorgChain 跟隨節點](docs/caloud.md#borgchain-自有節點)。錢包、合約驗證和存證使用專案內網。可在管理後台「設定 → 合約地址」或 `/api/rpc/health` 檢查同步狀態。

**[CAFECA 專用試辦鏈](docs/caloud-dedicated-borg.md)** 使用獨立的 Borg 創世、四席 PoS 和鏈號 `0xCAFECA`（13303498）。網站只連內網 `borg-reader:8555`，在站內查詢交易與地址。測試 BOLT 由創世配置，與下表的公用測試網隔離。兩位保管鑰共同確認新鏈和發布，管理員以兩把 Passkey 分批核准工單及設定。既有站台未啟用這個設定時沿用下表。

| 項目 | 預設（BorgChain 測試網） | 舊（Boltchain 測試網，已停用） |
| --- | --- | --- |
| chain ID | **28222** | 8018 |
| 專案 JSON-RPC | `http://borg-node:8555`（內網） | `https://boltchain.cafeca.io` |
| 區塊鏈瀏覽器 | `https://borg-explorer.caloud.tw` | `https://boltchain.cafeca.io` |
| 原生幣 | BOLT（18 位小數） | BOLT |
| 第三方驗證用的唯讀 RPC | `https://cafeca.io/api/rpc` | — |

鏈、節點與合約地址以該環境的管理後台和經查驗的部署檔為準。機構登入探索文件只公布啟用狀態與登入端點。

### 帳戶地址與機構識別碼

選用[託管式私密登入](docs/integration.md)的機構以簽發者、客戶端和專屬 `sub` 識別帳戶。需要同站多帳戶辨識時另行取得 `pairwise_id`。機構無須取得錢包地址，也無須自行查鏈。當面出示不產生登入或回訪代號。公開交易、具名簽署及簽署證據仍可能另外揭露地址或公鑰。

同一帳戶在不同機構使用獨立代號。同站資料換鑰保留既有對照、Passkey 和管理角色。換鏈或改網域不屬於這項操作。


## 系統原理

![CAFECA 系統原理：使用者以裝置 Passkey、CAFECA 卡與平台備援金鑰控制鏈上身分帳戶；CAFECA 錢包代送交易並簽發實名證明；第三方網站以公開 RPC 自行驗證](docs/images/architecture.svg)

- **裝置與復原**　Passkey 由使用者的驗證器管理，部分裝置支援同步。鏈上權限與恢復依已啟用的合約及金鑰設定而定。
- **CAFECA 錢包代送交易、簽發實名證明**：Bundler 把使用者簽好的操作送上鏈、Paymaster 依實名等級贊助 gas；KYC 後台在自己的伺服器驗證證件與臉部影像，通過後在 IdentityRegistry 寫入實名證明。
- **第三方驗證**　使用者核准後，CAFECA 對機構簽發短效證明。正式 L2 會在自有節點的已確認高度重查，錯鏈、失效或證據不符時中止。

### 身分生命週期

![CAFECA 身分生命週期：建立身分、實名驗證、啟用備援金鑰、綁定 CAFECA 卡、遺失裝置恢復](docs/images/lifecycle.svg)

---

## Sign in with CAFECA

由機構後端使用 [TypeScript SDK](app/sdk/cafeca-private.ts) 發起登入。瀏覽器只連結到 `/authorize` 和已登記的固定回呼。後端用 PKCE 兌換一次性授權碼，核對 ES256 簽章、機構、挑戰和效期。只需登入時請求 `openid` 即可。

- [機構串接指南](docs/integration.md)涵蓋登記、代號範圍、實名複查、資料調閱及撤權。
- [系統換鑰與實名治理](docs/identity-services.md)說明離線演練、封包還原、KYC 簽發者切換、多簽接管及歷史資格失信處理。
- 公開地址入站、舊簽章通道及其瀏覽器 SDK 只供明確啟用的 localhost 示範。錢包與合約開發者可參考[錢包簽章格式](docs/wallet-signatures.md)。
- [本機驗證](experiments/README.md)包含獨立的瀏覽器、BORG 及證明實驗。當前只有私密登入 A 提供機構串接。
