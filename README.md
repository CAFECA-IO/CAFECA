# CAFECA 個人數位身分證

使用者以 Passkey 登入 CAFECA，選擇以本人或企業身分簽署文件，與個人或企業 AI 代理對話。建立身分、查驗實名、取得代表權和動用資產各有獨立的核准條件。首頁提供三種身分情境示例和 BOLT 預算試算。

**目前為開發原型。** 文件服務須另設保管與簽發金鑰。企業委任須有正式實名和可查詢任期的新版成員合約。獨立服務預算合約只有本機測試，首頁試算不會連接錢包、送出交易或開啟自動扣款。

| 我要做什麼 | 入口 | 核准與限制 |
| --- | --- | --- |
| 登入、新增裝置、掛失 | `/start`、`/link`、`/security` | 新裝置先驗證新 Passkey，已登入裝置核對六位碼並核准。可個別結束登入。從另一把有效 Passkey 掛失時，本站也會拒絕該憑證的同步副本。鏈上撤權須另查交易結果 |
| 取得代表權、委任同事 | `/company`、`/admin/entity` | 商工登記與代表權分開查核。按人、文件類別、金額與期限委任。任一方可撤回。離職再任須取得新委任 |
| 以本人或公司名義簽約 | `/documents` | UTF-8 純文字及最多三份文字附件。企業件由受任人簽署、代表人覆核，最後由相對人確認。完成後可離線驗章及另查現有代表權。簽約不會付款 |
| 私人文字 | `/private` | 先接受聯絡邀請，再核對雙方裝置的安全碼。每人限一個瀏覽器。平台保存密文及傳送資訊 |
| 一般聊天、企業 AI | `/chat`、`/settings/agents` | DropHere 處理一般聊天與檔案。平台及代理服務方可讀取傳給 AI 的文字。撤權後無法透過本站重新讀取先前授權的用戶訊息 |
| 登記或停用企業 AI | `/company/agents`、`/oauth/authorize` | 代表人以 Passkey 核准設定與 MCP 連線。改用途須重新取得用戶同意，換密鑰後舊權杖失效 |
| 管理自己的 BORG 代理 | `/settings/borg` | 主人合約可向自己的代理撥入 BOLT 或依協定收回。逐筆核准。待確認時查詢原交易。既有撥款未限制服務用途 |
| 了解 AI 自動支出 | `/#budget` | 固定服務與收款人，限制總額、單筆、連續 24 小時金額及次數。已在本機驗證[多簽換鑰與退款](docs/identity-implementation.md#服務金鑰與預算分離)，尚未串接真實服務 |

[實作、驗章與驗收方式](docs/identity-implementation.md) · [平台策略](docs/digital-identity-strategy.md) · [代理預算規則](docs/agent-spending-policy.md) · [風險與上線條件](docs/digital-identity-review.md)

> 升級此版本後，原本不含裝置與工作階段識別的登入需以 Passkey 重新登入。既有站台移交仍暫停，狀態見[換鑰與私密登入](docs/identity-migration.md)。

## 專案目錄

| 目錄 | 內容 |
| --- | --- |
| [`contracts/`](contracts) | Solidity 合約（Foundry）：帳戶、工廠、Keyring／Recovery／Channel 模組、Paymaster、登記合約與 [BOLT 代理服務預算](contracts/src/borg/AgentServiceBudget.sol) |
| [`app/`](app) | Next.js 16 原型：個人身分、代表權、文件、通訊、票券、安全與恢復 |
| [`docs/`](docs) | 文件：[第三方串接指南](docs/integration.md)（授權、用戶資訊、KYC 資料）、[API 說明](docs/README.md) |

快速開始請見各目錄的 README。從 GitHub 匯入 [Caloud 部署](docs/caloud.md) 時，使用儲存庫根目錄，對外服務選 `app`，連接埠填 `10002`。

既有站台可在「設定 → 環境遷移」核對接收端和演練。請先看 [cafeca.io 移交至 production](docs/production-migration.md)與[維運指令及驗收表](docs/production-migration-runbook.md)。

開發與送審請參考[註解與 PR 規範](CONTRIBUTING.md)。

## 其他能力與相關文件

| 功能 | 說明 | 文件 |
| --- | --- | --- |
| 數位身分 | 裝置 Passkey 登入，依帳戶已啟用的方式恢復 | [身分延續計畫](docs/identity-continuity-plan.md) |
| 實名驗證 | 身分證＋臉部影像，後台 OCR 與人工複核，IdentityRegistry v2 寫入 L2 | 本文第 9 節 |
| Sign in with CAFECA | 私密模式按機構核發專屬代號。公開地址版另見本文下方 | 本文第 1–10 節、[串接指南](docs/integration.md) |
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
| 正式的實名簽章者 | 已排入。目前 L2 皆為原型簽章（`PROTOTYPE`） | 門檻校準、kycSigner 放進 HSM 後換成 `PRODUCTION` |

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

| 項目 | 目前（BorgChain 測試網） | 舊（Boltchain 測試網，已停用） |
| --- | --- | --- |
| chain ID | **28222** | 8018 |
| 專案 JSON-RPC | `http://borg-node:8555`（內網） | `https://boltchain.cafeca.io` |
| 區塊鏈瀏覽器 | `https://borg-explorer.caloud.tw` | `https://boltchain.cafeca.io` |
| 原生幣 | BOLT（18 位小數） | BOLT |
| 第三方驗證用的唯讀 RPC | `https://cafeca.io/api/rpc` | — |

目前的鏈、RPC 與合約位址一律以 `https://cafeca.io/.well-known/cafeca-configuration` 公布的內容為準。

### 帳戶地址與機構識別碼

建議新機構採用[私密登入](docs/identity-migration.md)，完成登記後以簽發者、機構和專屬的 `sub` 識別本機帳戶。一般登入不回傳錢包地址。公開鏈交易、具名簽署、聯絡邀請及簽署證據可能另外揭露帳戶或公鑰，應分別取得同意。

公開地址版的 `account` 取決於根金鑰和實際部署。請驗證鏈、工廠、帳戶實作與權限。換鏈後能否沿用地址須逐一核對，禁止因地址看似相同就自動合併身分。


## 系統原理

![CAFECA 系統原理：使用者以裝置 Passkey、CAFECA 卡與平台備援金鑰控制鏈上身分帳戶；CAFECA 錢包代送交易並簽發實名證明；第三方網站以公開 RPC 自行驗證](docs/images/architecture.svg)

- **裝置與復原**　Passkey 由使用者的驗證器管理，部分裝置支援同步。鏈上權限與恢復依已啟用的合約及金鑰設定而定。
- **CAFECA 錢包代送交易、簽發實名證明**：Bundler 把使用者簽好的操作送上鏈、Paymaster 依實名等級贊助 gas；KYC 後台在自己的伺服器驗證證件與臉部影像，通過後在 IdentityRegistry 寫入實名證明。
- **第三方驗證**　私密登入須驗證簽發者及機構範圍。公開地址版可透過 RPC 查驗簽章和實名狀態，會向對方揭露可跨站關聯的地址。

### 身分生命週期

![CAFECA 身分生命週期：建立身分、實名驗證、啟用備援金鑰、綁定 CAFECA 卡、遺失裝置恢復](docs/images/lifecycle.svg)

---

## Sign in with CAFECA：第三方網站登入串接

> 以下第 1 至 10 節記錄公開地址版協定，只適用於明確開放該版本的站點。新機構請優先使用[私密模式與後端 SDK](docs/identity-migration.md)。私密模式不支援用公開地址流程作為失敗時的替代方案。

### 原理

![Sign in with CAFECA 運作流程：網站後端發 nonce，使用者在 CAFECA 錢包確認網域並以 Passkey 簽署，網站後端以公開 RPC 驗證後建立自己的 session](docs/images/signin-flow.svg)

1. 你的後端產生一次性 `nonce`，前端把「登入請求」交給 CAFECA 錢包（彈出視窗、整頁導向或 QR code）。
2. 錢包顯示你的**網域**，使用者確認後以 Passkey 簽署一則 EIP-712 `SignIn` 訊息。訊息內含你的網域、nonce、有效時間與使用者同意提供的資料。
3. 錢包只把結果送回同一個網域：popup 用 `postMessage` 並指定 targetOrigin，另外兩種方式則要求 `redirectUri`／`responseUri` 必須與網域同源。
4. 你的後端用公開 RPC 呼叫使用者身分合約的 `isValidSignature`（ERC-1271）。回傳 `0x1626ba7e` 就代表這個人確實控制該 CAFECA 身分。

公開地址版會揭露 `account`。這個欄位與機構專屬的 `sub` 不可互換，不能用來合併其他站點的帳號。

仿冒網站拿到的簽章綁定的是仿冒網站自己的網域，拿到你的網站用會驗證失敗。

### 1. 前端（彈出視窗）

```html
<script src="https://<CAFECA 錢包網域>/sdk/cafeca-connect.js"></script>
<button id="login">以 CAFECA 登入</button>
<script>
  const cafeca = CafecaConnect.create({ wallet: "https://<CAFECA 錢包網域>" });

  document.getElementById("login").onclick = async () => {
    // signIn 必須在點擊事件中呼叫，否則彈出視窗會被瀏覽器擋下；nonce 可以傳入非同步函式
    const response = await cafeca.signIn({
      nonce: () => fetch("/api/cafeca/nonce", { method: "POST" }).then((r) => r.json()).then((j) => j.nonce),
      statement: "登入 Example Shop",          // 選填，顯示給使用者看，最多 200 字
      claims: ["kyc_level", "handle"],          // 選填，使用者可以逐項取消；姓名等實名資料見第 9 節
    });
    // 把 response 原封不動交給後端驗證（前端拿到的結果不可信任）
    await fetch("/api/cafeca/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(response) });
  };
</script>
```

`signIn` 失敗時會拋出 `CafecaError`，`code` 為以下其中之一：

- `access_denied`：使用者拒絕
- `closed`：使用者關閉視窗
- `popup_blocked`：瀏覽器擋下彈出視窗
- `timeout`：逾時
- `invalid_nonce`：nonce 格式錯誤

### 2. 後端驗證（Node.js）

複製 [`app/sdk/cafeca-verify.ts`](app/sdk/cafeca-verify.ts) 和 [`app/src/lib/signin.ts`](app/src/lib/signin.ts)，只需要 `viem` 這個依賴。

```ts
import { createCafecaVerifier, newNonce } from "./cafeca-verify";

const cafeca = createCafecaVerifier({ wallet: "https://<CAFECA 錢包網域>" });
const DOMAIN = "https://shop.example"; // 你的網站 origin，要與瀏覽器網址列完全相同

app.post("/api/cafeca/nonce", (req, res) => {
  const nonce = newNonce();
  req.session.cafecaNonce = { nonce, exp: Date.now() + 5 * 60_000 }; // 綁定目前的瀏覽器 session
  res.json({ nonce });
});

app.post("/api/cafeca/login", async (req, res) => {
  const saved = req.session.cafecaNonce;
  delete req.session.cafecaNonce; // 不論成功與否都作廢：一個 nonce 只能用一次
  if (!saved || saved.exp < Date.now()) return res.status(400).json({ error: "nonce 已過期" });
  try {
    const user = await cafeca.verify(req.body, { domain: DOMAIN, nonce: saved.nonce });
    // Info: (20261224 - Luphia) user.account 是本次驗證的公開地址，須搭配該網路的部署設定
    // user.claims.kyc_level：鏈上有效實名等級（0 未實名、2 已通過證件＋臉部驗證；撤銷、暫停、過期都是 0）
    // user.claims.kyc：IdentityRegistry v2 的完整狀態（主體類型、狀態、簽章者等級…，見第 9 節）
    // user.claims.handle：CAFECA 代稱（由錢包查詢確認；handleVerified=false 時只能拿來顯示）
    // user.claims.legal_name／doc_type／nationality／pairwise_id：要求時才有，來自 KYC Credential（第 9 節），已驗證簽章
    // user.recoveryPending：身分正在恢復中，建議暫停敏感操作
    req.session.userId = user.account;
    res.json(user);
  } catch (e) {
    res.status(401).json({ error: (e as Error).message });
  }
});
```

`createCafecaVerifier` 第一次呼叫時會讀取 `https://<錢包網域>/.well-known/cafeca-configuration`，取得 chainId、RPC 與合約位址；之後每小時更新一次，登入回應的 chainId 與快取不同時也會立即重新讀取，所以 CAFECA 換鏈時不需要修改或重新啟動你的服務。

- 如果不想依賴這個設定檔，可以用 `config` 參數把設定寫死在程式裡；但這樣 CAFECA 換鏈後你必須自行更新設定，否則登入驗證會失敗。
- `rpcUrl` 可以改用你自己的節點。
- 設定 `resolveHandle: false`，就不會向錢包查詢代稱。

### 3. 其他回傳方式

| 方式 | 適用情境 | 呼叫 |
| --- | --- | --- |
| `popup` | 桌機、一般瀏覽器（預設） | `cafeca.signIn({...})` |
| `redirect` | 行動裝置、擋彈出視窗的環境（in-app browser） | `cafeca.redirect({ nonce, redirectUri })`。回到 `redirectUri` 頁面後呼叫 `CafecaConnect.handleRedirect()`，回傳 `{ response }`、`{ error }` 或 `null` |
| `post` | 跨裝置：電腦顯示 QR code，用手機上的 CAFECA 掃描 | `await cafeca.authLink({ nonce, mode: "post", responseUri: "/api/cafeca/callback" })`，把連結做成 QR code |

- **`redirect`**：結果放在網址的 `#cafeca=`（fragment 不會送到任何伺服器），`handleRedirect()` 讀取後會清除網址列。
- **`post`**：手機上的錢包以 `POST text/plain`（`no-cors`、不帶 cookie）把回應送到 `responseUri`。你的後端驗證後，把結果掛在該 nonce 上；電腦頁面再以 nonce 輪詢自己的後端，確認 nonce 屬於這個瀏覽器的 session 後才完成登入。

### 4. 協定細節（非 Node 環境自行實作）

**登入請求**：以 base64url(JSON) 放在 `https://<錢包網域>/dl/auth?v=1&req=<…>`。原生 App 可改用 `cafeca://auth?v=1&req=<…>`。

| 欄位 | 必填 | 說明 |
| --- | --- | --- |
| `v` | ✓ | `1` |
| `domain` | ✓ | 你的網站 origin（`https://…`，本機開發可用 `http://localhost`） |
| `uri` | ✓ | 發起登入的頁面，必須與 `domain` 同源 |
| `nonce` | ✓ | 8–128 字元的 `[A-Za-z0-9_-]` |
| `issuedAt` / `expiresAt` | ✓ | Unix 秒；有效時間最長 600 秒 |
| `mode` | ✓ | `popup` / `redirect` / `post` |
| `redirectUri` | redirect | 與 `domain` 同源 |
| `responseUri` | post | 與 `domain` 同源 |
| `statement` |  | 最多 200 字 |
| `claims` |  | `kyc_level`、`handle`、`legal_name`、`doc_type`、`nationality`、`pairwise_id`、`entity_ubn`、`entity_name`（後六項見第 9 節） |
| `state` |  | 原樣帶回 |
| `channel` |  | `{ "pub": "<P-256 公鑰 base64url>", "ttl": 秒 }`：要求開啟簽章通道（見第 8 節），`ttl` 最長 30 天 |

錢包遇到任何不合規的欄位都會拒絕簽署。

**登入回應**：

```json
{
  "v": 1, "type": "cafeca:auth",
  "account": "0x…公開地址",
  "chainId": 28222,
  "message": { "domain": "…", "uri": "…", "nonce": "…", "issuedAt": 0, "expiresAt": 0, "statement": "…", "claims": "handle,kyc_level", "channel": "" },
  "signature": "0x…",
  "claims": { "handle": "…" },
  "state": "…",
  "channel": { "id": "…", "walletPub": "…", "expiresAt": 0 },
  "credential": { "message": { "account": "0x…", "audience": "…", "nonce": "…", "…": "…" }, "signature": "0x…" }
}
```

`message.claims` 是使用者實際同意提供的項目，排序後以逗號分隔。

`message.channel` 是 `<通道 id>.<網站公鑰>.<錢包公鑰>.<到期 Unix 秒>`，使用者沒有開啟簽章通道時為空字串；通道因此和這次登入由同一個簽章背書。

拒絕時的回應為 `{ "v": 1, "type": "cafeca:auth", "error": "access_denied", "nonce": "…", "state": "…" }`。

**簽署內容（EIP-712）**：

```
domain  = { name: "CAFECA Sign-In", version: "1", chainId, verifyingContract: account }
SignIn  = (string domain, string uri, string nonce, uint256 issuedAt, uint256 expiresAt, string statement, string claims, string channel)
```

**驗證步驟**：

1. 確認 `message.domain` 與你的 origin **完全相同**，`message.nonce` 是你發出且未使用過的，`chainId` 等於設定檔目前公布的 `chain.id`（從設定檔讀取，不要寫死），現在時間早於 `expiresAt`。
2. 計算 `hash = hashTypedData(domain, SignIn, message)`。
3. 以 `eth_call` 呼叫 `account.isValidSignature(hash, signature)`，結果必須等於 `0x1626ba7e`。
4. 若 `claims` 含 `kyc_level`：呼叫 `identityRegistry.statusOf(account)`（IdentityRegistry v2，見第 9 節），以 `effectiveLevel` 為等級；正式實名還要求 `signerClass == PRODUCTION`。舊部署沒有 v2 時才讀 `attestation.levelOf(account)`。
5. 若含 `handle`：呼叫 `GET https://<錢包網域>/api/profile?q=<account>` 取得代稱。代稱存在 CAFECA 伺服器，不上鏈；回應裡自稱的 `claims.handle` 不可信任。代稱第一次設定後固定，但使用者付費後可以變更（舊代稱保留、不會轉給別人），所以帳戶主鍵請用 `account`，不要用代稱。
6. 可選：呼叫 `recovery.isPending(account)`，檢查身分是否正在恢復中。
7. 若 `message.channel` 不是空字串：確認其中的網站公鑰是你自己產生的（`verify(…, { channelPub })`），到期時間不超過登入時間加 30 天。
8. 若 `claims` 含 `legal_name`、`doc_type`、`nationality`、`pairwise_id` 其中之一：依第 9 節驗證 `credential`。使用者同意但錢包沒有資料時，回應裡不會有對應欄位。

合約位址與目前的 chain ID、RPC 見 `/.well-known/cafeca-configuration` 的 `contracts` 與 `chain`。

### 5. CAFECA 簽章編碼規格

CAFECA 身分是智能合約帳戶，簽章由使用者的 FIDO2 金鑰（Passkey 或實體卡）以 **WebAuthn ES256（P-256）** 產生，再包成帳戶合約看得懂的格式。

**建議一律呼叫 `account.isValidSignature(hash, signature)` 驗證，不要自行解析。** 原因有兩個：

- 金鑰會新增、移除、輪替，只有合約知道目前哪些有效。
- 身分會從第一代 KeyringValidator 換到 ERC-7739 的第二代（見 5.6 節），簽章格式不同，但 `isValidSignature` 的呼叫方式不變。

以下規格給需要除錯、稽核，或在沒有 EVM 函式庫的環境實作的人。

#### 5.1 各情境簽署的 hash

| 情境 | 被簽的 32-byte `hash` | 簽章格式 |
| --- | --- | --- |
| 登入 | `hashTypedData`（`CAFECA Sign-In`，見第 4 節） | ERC-1271 |
| 簽章通道 `signMessage` | `hashMessage(message)`（EIP-191：`"\x19Ethereum Signed Message:\n" + len + message` 再 keccak256，len 為 UTF-8 位元組數的十進位字串） | ERC-1271 |
| 簽章通道 `signTypedData` | `hashTypedData(typedData)`（EIP-712） | ERC-1271 |
| 鏈上操作（UserOperation） | EntryPoint v0.8 的 `userOpHash` | `UserOp.signature` |

#### 5.2 ERC-1271 簽章版面

```
signature      = validator (20 bytes) ‖ abi.encode(SignatureData)

SignatureData  = (bytes32 keyId, WebAuthnSig sig)
WebAuthnSig    = (bytes   authenticatorData,
                  string  clientDataJSON,
                  uint256 challengeIndex,
                  uint256 typeIndex,
                  bytes32 r,
                  bytes32 s)
```

帳戶合約取前 20 bytes 當作 validator 位址，確認是已安裝的模組後，把其餘 bytes 交給該模組的 `isValidSignatureWithSender`。

| 欄位 | 說明 |
| --- | --- |
| `validator` | 裝置 Passkey 與實體卡的簽章一律是 **KeyringValidator**，位址見 `/.well-known/cafeca-configuration` 的 `contracts.keyring` |
| `keyId` | `keccak256(abi.encode(qx, qy))`，即 P-256 公鑰座標的雜湊；公鑰可用 `keyring.getKey(account, keyId)` 查詢 |
| `authenticatorData` | 瀏覽器回傳的原始 bytes：`rpIdHash (32) ‖ flags (1) ‖ signCount (4) ‖ [擴充]`。flags 必須有 UP（0x01）與 UV（0x04），不可有 AT（0x40） |
| `clientDataJSON` | 瀏覽器回傳的原始 UTF-8 JSON 字串，**不可重新排版或重新序列化** |
| `challengeIndex` | `"challenge":"` 在 `clientDataJSON` 中的起始 byte 位置 |
| `typeIndex` | `"type":"webauthn.get"` 在 `clientDataJSON` 中的起始 byte 位置 |
| `r`, `s` | P-256 簽章，**`s` 必須 ≤ n/2**（low-s，防止簽章延展），錢包會自動正規化 |

實際的 abi.encode 版面（位移從第 21 個 byte 起算；登入簽章總長約 600 bytes）：

```
0x000  0x20                      → SignatureData 起點
0x020  keyId
0x040  0x40                      → sig 相對 SignatureData 的位移（sig 起點 0x060）
0x060  0xc0                      → authenticatorData 位移（起點 0x120）
0x080  0x120                     → clientDataJSON 位移（起點 0x180）
0x0a0  challengeIndex            例：0x17（23）
0x0c0  typeIndex                 例：0x01
0x0e0  r
0x100  s
0x120  authenticatorData 長度     例：0x25（37）
0x140  authenticatorData（補齊 32 的倍數）
0x180  clientDataJSON 長度        例：0x86（134）
0x1a0  clientDataJSON（補齊 32 的倍數）
```

#### 5.3 KeyringValidator 的驗證規則

1. `keyId` 必須是這個帳戶目前有效的金鑰（裝置金鑰 DAILY 或實體卡 MASTER 皆可）。
2. `authenticatorData` 前 32 bytes 必須等於該金鑰登記時的 `rpIdHash`，也就是 `sha256(CAFECA 錢包的 RP ID)`，RP ID 為錢包網域的主機名稱。
3. flags 必須有 UP 與 UV（使用者在場並通過指紋／PIN），不可有 AT。
4. `clientDataJSON` 在 `typeIndex` 處必須是 `"type":"webauthn.get"`。
5. `clientDataJSON` 在 `challengeIndex` 處必須是 `"challenge":"<base64url(hash)>"`，其中 base64url 不補 `=`，編碼的是 32-byte hash 的原始 bytes。
6. `s ≤ n/2`。
7. 以 `sha256(authenticatorData ‖ sha256(clientDataJSON))` 為訊息，用金鑰的 `(qx, qy)` 做 P-256 驗證。鏈上優先使用 EIP-7951 precompile（0x100），沒有時退回 Solidity 實作。

驗證時綁定的是 `rpIdHash`，合約不檢查 `clientDataJSON` 裡的 `origin`。

交易額度（單筆與每日上限）只能由 CAFECA 管理者調整（KeyringValidator v2 的 `setLimitsFor`，發出 `LimitsSetByAdmin` 事件），使用者的裝置金鑰與實體卡都不能修改；透過簽章通道送出的 `sendCalls` 也一樣。

#### 5.4 其他簽章格式

| 對象 | 格式 |
| --- | --- |
| UserOperation（KeyringValidator） | `UserOp.signature = abi.encode(SignatureData)`，**沒有** 20-byte 前綴。validator 由 `nonce` 的最高 160 bits 指定（`nonce = validator << 96 ‖ 序號`），挑戰值是 `userOpHash` |
| 實體卡（MASTER）的 UserOp | 同上，另外 flags 不可有 BE（0x08，可同步的金鑰不能當卡片）。操作需要卡片確認時，`authenticatorData` 必須是 77 bytes：37 bytes 之後接卡片擴充 CBOR `{ "ctxd": bstr(32) }`（`A1 64 63747864 58 20` ‖ 32 bytes），flags 帶 ED（0x80）。`ctxd = sha256(abi.encode(TxSummary[]))` 是卡片螢幕顯示內容的雜湊，必須等於鏈上 `previewAssessment` 算出的值（所見即所簽，規格 §9.2） |
| AI 子錢包／支出通道帳戶（ChannelValidator） | ERC-1271：`validator (20) ‖ r (32) ‖ s (32) ‖ v (1)`，由通道操作者以 secp256k1 直接對 `hash` 簽署（不加 EIP-191 前綴）；通道撤銷後失效 |
| 平台備援金鑰（RecoveryValidator） | 不能產生一般簽章，`isValidSignature` 一律回傳無效 |

#### 5.5 解析範例（viem）

以下是第一代（`contracts.keyring`）的格式；第二代見 5.6 節。

```ts
import { decodeAbiParameters, slice, type Hex } from "viem";

const SIGNATURE_DATA = [{
  type: "tuple",
  components: [
    { name: "keyId", type: "bytes32" },
    { name: "sig", type: "tuple", components: [
      { name: "authenticatorData", type: "bytes" },
      { name: "clientDataJSON", type: "string" },
      { name: "challengeIndex", type: "uint256" },
      { name: "typeIndex", type: "uint256" },
      { name: "r", type: "bytes32" },
      { name: "s", type: "bytes32" },
    ] },
  ],
}] as const;

export function decodeCafecaSignature(signature: Hex) {
  const validator = slice(signature, 0, 20);
  const [data] = decodeAbiParameters(SIGNATURE_DATA, slice(signature, 20));
  return { validator, keyId: data.keyId, ...data.sig };
}
```

錢包端的編碼實作見 [`app/src/lib/userop.ts`](app/src/lib/userop.ts)（`encode1271`、`encodeKeyringSignature`）與 [`app/src/lib/webauthn.ts`](app/src/lib/webauthn.ts)。合約端的驗證見 [`contracts/src/lib/WebAuthnLib.sol`](contracts/src/lib/WebAuthnLib.sol) 與 `KeyringValidator.isValidSignatureWithSender`。

#### 5.6 第二代（ERC-7739）

新身分與升級後的身分使用 `KeyringValidator2`。金鑰不直接簽 `hash`，而是簽綁定帳戶本身的 EIP-712 結構，同一把金鑰簽的東西不能挪到其他帳戶。

```
signature = keyring2 (20 bytes) ‖ abi.encode(Sig7739)
Sig7739   = (bytes32 keyId, WebAuthnSig sig, bytes32 appDomainSeparator, bytes32 contents, string contentsDescription)
```

- `appDomainSeparator = 0`：PersonalSign。金鑰簽 `keccak256("\x19\x01" ‖ 帳戶 domainSeparator ‖ keccak256(abi.encode(keccak256("PersonalSign(bytes prefixed)"), hash)))`。
- 其他：TypedDataSign（巢狀 EIP-712）。`hash` 必須等於 `keccak256("\x19\x01" ‖ appDomainSeparator ‖ contents)`。
- 帳戶 domain：`name = "CafecaAccount"`、`version = "1"`、`chainId`、`verifyingContract = 帳戶`。
- 裝置金鑰不能簽名稱以 `Permit` 開頭的結構（ERC-2612、Permit2），只有實體卡可以。

詳細規則、部署與升級方式見 `docs/erc7739-deploy.md`。

### 6. 網站資訊（選填）

在 `https://<你的網域>/.well-known/cafeca-site.json` 放上以下內容，並加上 `Access-Control-Allow-Origin: *`：

```json
{ "name": "Example Shop", "icon": "/icon.png" }
```

- 錢包會把名稱標示為「網站自稱」，**畫面永遠以網域為主**。
- 圖示只接受你網域上的檔案。
- 沒有這個檔案也可以正常登入。

### 7. 安全注意事項

- **一定要在後端驗證**：SDK 不驗證簽章，前端拿到的回應可以被竄改。
- **nonce 必須綁定瀏覽器 session、只能使用一次，並在驗證前就作廢**，以防重送攻擊。
- 保存本地隨機使用者 ID，另存通過查驗的帳戶綁定與網路資訊。代稱可變更，不能證明身分。
- **網域比對必須完全相同**（含 scheme 與 port），不要用 `endsWith` 或只比對主機名稱。
- **跨裝置 QR 有被轉送的風險**：攻擊者可能把你網站的登入 QR 放到自己的頁面上，誘騙使用者掃描（QRLjacking）。
  - 錢包會提醒使用者確認「是自己剛打開的頁面」。
  - 敏感網站建議 QR 有效時間設短（例如 2 分鐘），在電腦畫面同時顯示登入裝置與位置，或者只提供 popup／redirect。
- **AI 子錢包**是獨立地址，也能產生有效簽章。如果只接受本人登入，可以要求 `kyc_level ≥ 2`（AI 子錢包不會有實名等級）。
- **登入簽章不能拿去做其他事**：登入畫面只會簽署錢包自己組出的 `SignIn` 結構。網站要簽其他內容必須走簽章通道，而通道會拒絕 `CAFECA Sign-In`、UserOperation 與以 CAFECA 合約為對象的結構，Permit 等授權也會顯示紅色警示。
- **合約層的 ERC-7739 防重放封裝**：第二代 KeyringValidator 已完成，部署後新身分直接使用，既有身分在「安全」頁升級（`docs/erc7739-deploy.md`）。升級前的身分仍靠錢包端限制保證「登入簽章無法挪用到其他用途」。
- **登入後的 session 由你的網站自行管理。** CAFECA 不發 access token，也無法替使用者撤銷你網站的 session；使用者在 CAFECA 的「安全 → 以 CAFECA 登入的網站」只看得到本機紀錄。

### 8. 簽章通道：登入後請使用者簽署

登入時加上 `channel: true`，使用者同意後，網站之後可以透過通道請使用者：

- 簽署文字訊息（`signMessage`）
- 簽署 EIP-712 結構（`signTypedData`）

通道**不是授權**：每一筆都會在 CAFECA 錢包顯示你提供的說明，以及錢包自己解析的實際內容，由使用者確認後才簽署。網站無法在使用者不知情的情況下簽出任何東西。

```js
// 登入時要求開啟通道
const response = await cafeca.signIn({ nonce: getNonce, channel: true }); // 或 { ttl: 7 * 86400 }
await fetch("/api/cafeca/login", { method: "POST", body: JSON.stringify(response) });
const ch = await cafeca.channel(response);      // 使用者沒有同意開啟時為 null
localStorage.setItem("cafeca.channel", ch.id);   // 之後以 cafeca.restoreChannel(id) 取回

// 每一筆都必須附上說明（description），沒有說明的請求錢包會直接拒絕
const { signature } = await ch.signMessage("我同意會員條款 v3", { title: "同意會員條款", detail: "不會產生任何費用" });

const { signature: sig2 } = await ch.signTypedData(orderTypedData, { title: "確認訂單 A1024", detail: "耶加雪菲 200g" }, {
  transport: "relay", onPending: ({ link }) => showQr(link), // 跨裝置：送到使用者手機上的 CAFECA
});
```

| 項目 | 說明 |
| --- | --- |
| `description` | **必填**：`title`（≤ 60 字）＋ `detail`（≤ 500 字，選填）。錢包標示為「網站說明」，並在下方列出錢包自己解析的實際內容供使用者核對，所以請寫得和實際內容一致 |
| `transport` | `popup`（預設，同一台裝置，必須在點擊事件中呼叫）或 `relay`（CAFECA 中繼信箱，使用者在手機開啟 CAFECA 時會看到提示；`onPending` 會拿到可做成 QR 的連結） |
| 回傳 | `signMessage`／`signTypedData` → `{ signature }`。CAFECA 不提供付款與轉帳，`sendCalls`（代送鏈上交易）已停用，錢包會以 `invalid_request` 拒絕 |
| 錯誤 `code` | `rejected`（使用者拒絕）、`invalid_request`（缺少說明、內容不合規或被防護封鎖）、`channel_closed`（使用者已關閉或過期）、`closed`、`timeout`、`popup_blocked` |

後端驗證通道簽章：

```ts
const ok = await cafeca.verifyMessage({ account: session.userId, message, signature });
const ok2 = await cafeca.verifyTypedData({ account: session.userId, typedData, signature });
```

EIP-712 的數值請使用 `number` 或十進位字串，不要傳 `bigint`（要經過 JSON）。

**錢包端防護**（網站無法關閉）：

- 拒絕 EIP-712 網域為 `CAFECA Sign-In`、`ERC4337`，或 `verifyingContract` 為使用者帳戶、EntryPoint、CAFECA 系統合約的訊息，避免借通道偽造登入或帳戶操作。
- 不接受 `sendCalls`：CAFECA 不再替網站送出鏈上交易。
- 簽署內容若是授權（Permit、approve）會顯示紅色警示。
- 每個請求 id 只處理一次，有效時間最長 10 分鐘；中繼信箱每個通道最多 5 筆待處理。

**加密與中繼**：請求與回應都以 ECDH(網站金鑰, 錢包金鑰) → HKDF-SHA256 → AES-256-GCM 加密。

- 網站端私鑰由 SDK 以不可匯出的 `CryptoKey` 存在 IndexedDB。
- 中繼（`/api/channel`）只看得到密文、通道 id 與時間。
- 使用者可以在 CAFECA「安全 → 以 CAFECA 登入的網站」關閉通道，之後的請求會收到 `channel_closed`。

需要**不經使用者逐筆確認**的 AI 服務支出時，請先閱讀[代理預算規則](docs/agent-spending-policy.md)。通用支出通道無法單獨限制服務與計量。新的獨立服務預算合約僅完成本機測試，尚未開放實際扣款。

### 9. 實名等級、撤銷與事件（IdentityRegistry v2）

依賴方（例如交易所）要把 CAFECA 的實名結果用在自己的業務上時，一律讀 **IdentityRegistry v2**。位址見 `/.well-known/cafeca-configuration` 的 `contracts.identityRegistry`。

> **目前所有 L2 都是原型簽章。** 簽章者等級為 `PROTOTYPE`。自建的後台驗證（OCR、活體重檢、語音、人臉比對）已經接上，目前一律經人工複核才核准；門檻以真實樣本校準、正式 kycSigner 放進 HSM 之後，才會換成 `PRODUCTION` 簽章者並移除原型簽章者，原型期的 L2 屆時一律降為 0，需要重新驗證。

**等級語意**

| 等級 | 意義 |
| --- | --- |
| L0 | 未實名；或證明已過期、已撤銷、已暫停、簽章者已失效 |
| L1 | 手機驗證。**不是實名**，依賴方不應視為已確認身分 |
| L2 | 自然人：身分證正反面＋6 動作活體影像，後台比對本人（原型期見上方說明） |

- 效期一年，過期自動視為 L0。
- `subjectType`：0 自然人、1 法人。**自然人的 L2 不等於法人**，法人證明由商工登記驗證後另行簽發（見下方「法人帳戶」）。

**讀取**

```ts
const s = await cafeca.identityStatus(account); // app/sdk/cafeca-verify.ts
// { subjectType: "person", level: 2, effectiveLevel: 2, status: "active", expiry, jurisdiction: "TW",
//   nonce: "1", signer: "0x…", signerClass: "prototype" }
const isVerifiedPerson = s?.subjectType === "person" && s.effectiveLevel === 2 && s.signerClass === "production";
```

合約介面：`statusOf(account)`、`levelOf(account)`（有效等級，含原型）、`productionLevelOf(account)`（只計入正式簽章者）、`nonceOf(account)`。

**事件格式**（固定；依賴方可以鏡像進自己的帳本，查核時直接以鏈上 log 重播）

```
Attested(address indexed account, uint8 subjectType, uint8 level, uint48 expiry, bytes32 claimsRoot, bytes2 jurisdiction, address signer, uint64 nonce)
Suspended(address indexed account, uint8 reason, address by, uint64 nonce)
Revoked(address indexed account, uint8 reason, address by, uint64 nonce)
SignerSet(address indexed signer, uint8 signerClass)   // 0 NONE、1 PROTOTYPE、2 PRODUCTION
```

- 每個帳戶的 `nonce` 從 1 起遞增，`Attested`／`Suspended`／`Revoked` 共用同一個序列。依賴方只要保留最大 nonce 的那筆事件，就是目前狀態。
- 新的 `Attested` 會覆蓋之前的暫停或撤銷（例如使用者重新驗證通過）。
- 簽章者被移除（`SignerSet(..., 0)`）時，該簽章者簽發的證明全部失效，不會個別發出 `Revoked`；鏡像時請一併處理 `SignerSet`。

**原因碼**：1 使用者要求、2 證據異常、3 法人解散／撤銷／停業、4 法人代表人異動待重驗、5 身分恢復後待重驗、6 簽章者退役、255 其他。

**身分恢復之後**

- 以平台備援金鑰恢復時，使用者已在新裝置重新即時拍證件＋錄活體影像，後台確認是同一人。恢復執行後，CAFECA 以這次重新驗證**重新簽發**證明（nonce 遞增，發出新的 `Attested`）。
- 找不到有效的重新驗證時，證明會被**暫停**（`Suspended`，原因碼 5），直到使用者重新驗證。
- 依賴方也可以直接監聽 `RecoveryValidator.RecoveryExecuted(address indexed account, bytes32 newKeyId)`，自行決定是否暫停帳戶。

#### 可驗證的實名資料（KYC Credential）

需要姓名、證件類型、國籍，或需要辨識「是不是同一個人」的網站，在登入請求的 `claims` 加上：

| claim | 內容 | 說明 |
| --- | --- | --- |
| `legal_name` | 證件上的姓名 | 後台 OCR 擷取、經自動或人工核准；使用者無法自行填寫 |
| `doc_type` | `national_id`／`resident_permit`／`passport` | 目前支援國民身分證與居留證 |
| `nationality` | ISO 3166-1 alpha-2，例 `TW` | 國民身分證為 `TW`；居留證暫不提供 |
| `entity_ubn`、`entity_name` | 統一編號、商工登記的公司名稱 | 只在「以公司身分」登入時提供（見下方「法人帳戶」） |
| `pairwise_id` | `bytes32` 同一人識別碼 | `HMAC(K_pairwise, kycIdHash ‖ audience)`：同一個人在你的網站永遠相同（換帳戶、恢復後也相同），不同網站之間無法串連，也推不回證號 |

```js
cafeca.signIn({ nonce, claims: ["kyc_level", "legal_name", "pairwise_id"] });
// 後端 cafeca.verify(...) 之後：
// user.claims.legal_name    "陳大文"（使用者沒有開啟時為 null）
// user.claims.pairwise_id   "0x…"（一人多帳戶偵測、黑名單比對用這個，不要用 account）
// user.claims.credential    { signer, signerClass, attestationNonce, issuedAt }（存查用）
```

- 同意畫面會顯示每一項實際要給出去的內容，**預設全部關閉**，使用者逐項開啟。生日、證號、住址一律不提供。
- 錢包以 KYC 簽章者（與 v2 attestation 同一把）簽出 credential，只放使用者開啟的項目。

**Credential 格式（EIP-712）**

```
domain        = { name: "CAFECA KYC Credential", version: "1", chainId, verifyingContract: identityRegistry }
KycCredential = (address account, string audience, string nonce, uint64 attestationNonce, uint256 issuedAt, uint256 expiresAt,
                 string legalName, string docType, string nationality, bytes32 pairwiseId, string entityUbn, string entityName, string disclosed)
```

`disclosed` 是這份 credential 揭露的 claims（排序、逗號分隔）；沒有揭露的欄位為空字串，`pairwiseId` 為 0。簽章是一般的 65 bytes secp256k1 簽章（不是 ERC-1271）。

**驗證步驟**（`cafeca.verify` 已內建；其他語言自行實作）：

1. `account`＝登入帳戶，`audience`＝你的 origin，`nonce`＝這次登入的 nonce；現在時間在 `issuedAt`～`expiresAt` 之間（最長 10 分鐘）。
2. `disclosed` 的每一項都必須在 `message.claims` 裡（使用者以 Passkey 簽署的同意範圍）。
3. `recoverTypedDataAddress(...)` 得到的地址＝`identityRegistry.statusOf(account).signer`，而且該簽章者等級不是 `NONE`。
4. `statusOf(account)` 為 `ACTIVE`、`effectiveLevel ≥ 2`，而且 `nonce`＝`attestationNonce`。證明之後被暫停、撤銷或重新簽發，舊的 credential 就不再有效。
5. 正式實名要求 `signerClass == PRODUCTION`（目前都是 `PROTOTYPE`）。

credential 不上鏈，驗證也不經過 CAFECA 伺服器。它只證明「登入當下」的內容；要持續追蹤狀態，請鏡像第 9 節的事件。

#### 法人帳戶（以公司身分登入）

使用者可以在錢包建立公司帳戶，以統一編號通過商工登記驗證後，選擇「以公司身分」登入你的網站。對網站來說：

- `user.account` 是**公司帳戶的地址**（與代表人或經辦的個人帳戶不同），這項資訊不能代替個別文件的代表權。
- `user.claims.kyc.subjectType === "entity"`，`effectiveLevel === 2` 表示公司已通過驗證而且狀態有效。
- 要求 `entity_ubn`、`entity_name` 時，資料在 KYC Credential 裡（驗證方式同上）。
- 登入簽章仍是 ERC-1271：公司帳戶的 validator 是 `MemberValidator`，由一位成員以自己的 Passkey 代簽；`cafeca.verify` 不需要任何修改。

**驗證與監控**

- 經濟部商工登記公示資料依統編查詢，公司狀況必須是「核准設立」。
- 即使同名也須提出代表權證據。一般流程附授權文件，另一途徑可使用正式工商憑證。
- 兩種途徑均進入人工複核。審核人查驗登記、證據與獨立回查編號，以管理員 Passkey 核准期限、每份文件上限及是否能管理 AI 代理。簽發結果未確認時不能啟用委任。
- 一個統編只能綁一個公司帳戶。
- 每天重新查詢：公司狀況改變 → `Revoked`（原因碼 3）；代表人或登記事項變更 → `Suspended`（原因碼 4），重新驗證後恢復。

**成員與稽核**

文件委任與以下鏈上角色各自驗權。企業管理者、成員、受任人和財務核准者的權限不互通。

- 成員是其他 CAFECA 身分，每位都必須是有效 L2。管理者可以新增、移除成員；經辦只能轉帳與授權代幣。
- 每一筆公司交易都發出 `MemberValidator.MemberAuthorized(entity, member, userOpHash)`，查得到是哪一位成員簽的。
- 成員簽的是 `keccak256(abi.encode(keccak256("CAFECA_ENTITY_V1"), chainId, memberValidator, entity, hash))`，所以成員個人的簽章不能當成公司簽章，反過來也不行。
- 公司被暫停或撤銷後不能轉出資金；額度只能由 CAFECA 調整。

目前只支援公司登記；商業登記（行號）、有限合夥與財團／社團法人之後加入。

**舊版 AttestationRegistry（v1）**：只保留給 CAFECA 內部的綁卡門檻使用。v1 沒有 nonce、不能撤銷，而且**舊簽章可以被任何人重送**（撤銷後重送就會恢復成 L2），依賴方不應再讀 v1。

### 10. 範例網站

```bash
cd app
npm run dev            # CAFECA 錢包：http://localhost:10002
npm run demo:signin    # 範例第三方網站「咖啡豆小舖」：http://localhost:10003
```

範例（[`app/examples/signin-demo/server.ts`](app/examples/signin-demo/server.ts)）示範了彈出視窗、整頁導向與跨裝置 QR code 三種登入方式、nonce 管理與 `cafeca-site.json`，以及登入後透過簽章通道簽署會員條款與 EIP-712 訂單（彈出視窗與中繼兩種傳遞方式）。

可用的環境變數：

- `CAFECA_WALLET`：錢包網址
- `RPC_URL`：驗證用的 RPC
- `PORT`：範例網站的連接埠

錢包端的 `/.well-known/cafeca-configuration`：

- 對外網址：`PUBLIC_ORIGIN`（例：`https://cafeca.io`）。沒有設定時依反向代理的 `X-Forwarded-Host`／`X-Forwarded-Proto` 推算；部署在代理後方請務必設定，否則可能公布成 `http://localhost:10002`。
- Caloud 自有節點模式固定公布錢包的唯讀 RPC 代理，其他模式可用 `PUBLIC_RPC_URL` 覆寫預設的 `<PUBLIC_ORIGIN>/api/rpc`（只允許 `eth_call`、`eth_getLogs` 等讀取方法，開放 CORS）。`https://borg-explorer.caloud.tw` 是區塊鏈瀏覽器，不是 RPC。
