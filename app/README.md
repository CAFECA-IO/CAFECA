# CAFECA 個人數位身分證（Next.js 16）

首頁「出示證明」與「查驗他人」連到獨立的[當面查驗工具](../docs/offline-presentation.md)，不需站台帳號、合約或登入設定。`npm run build:presentation` 會在 `public/present/` 產生可獨立提供的靜態工具和單檔 `portable.html`。`npm run dev` 和 `npm run build` 都會先執行這項建置。修改 `src/presentation/` 時請重建，瀏覽器使用的舊快取會在關閉原分頁後更新。

登入、確認登入與解鎖按鈕沿用[臉部與指紋融合的圖示](src/components/login-icon.tsx)。頁首、卡片、出示與查驗按鈕使用新版 [CAFECA 標誌](src/components/cafeca-logo.tsx)。修改品牌向量後執行 `npm run brand:icons` 產生網頁圖示、Apple 圖示與[完整字標](public/brand/cafeca.svg)，然後重新建置離線工具。

以 Passkey 登入，使用個人與企業文件簽署、私人文字、一般聊天和代理服務。網站掛失和鏈上權限分開查驗。BOLT 代理服務預算尚未開啟真實交易。

[本機設定、權限、證據包與瀏覽器驗收](../docs/identity-implementation.md) · [平台策略](../docs/digital-identity-strategy.md) · [機構串接](../docs/integration.md) · [系統換鑰與治理](../docs/identity-services.md)

升級後舊的會員登入會失效。需要設定正確的 `PUBLIC_ORIGIN`。文件服務另外使用 `CAFECA_DOCUMENT_STORAGE_KEY` 及 `CAFECA_DOCUMENT_SIGNING_KEY`，不可與其他環境或用途共用。

企業核准、委任及代理管理要求新版 `MemberValidator.membership`。更新 ABI 不會改變已部署的合約。查不到角色任期或正式資格時拒絕授權。先在 `contracts/` 執行 `forge test --offline`，再於此目錄依序執行 `npm run test:registry-chain` 和 `npm run test:identity-chain`。測試只連接臨時 Anvil。

**[使用網站部署及配置合約](../docs/caloud-web-deployment.md)**　開站授權完成後，一名管理員以兩把不同的 Passkey 就能核准兩批合約及設定。Runner 逐筆查收據，網站重載後再由管理員核對啟用。站外 Mac 可離線，不用傳檔。

Caloud 預設使用 [BorgChain 跟隨節點](../docs/caloud.md#borgchain-自有節點)連接測試網 28222。專用試辦鏈使用 13303498，各自有獨立的創世及資料卷。

- **網路**：`CAFECA_NETWORK`（預設 `borgchain`；`local`＝本機 Anvil；舊的 `boltchain-testnet` 只保留給既有開發資料，存證不遷移），定義在 `deployments/networks.json`。
- **環境與合約**：`CAFECA_ENV`＝`development`（預設）、`staging`、`production`，**每個環境部署自己的合約、使用自己的金鑰**：
  - 本機開發用 `.env.local`。託管站只使用環境專屬的機密注入。保管人、部署者與治理簽署人保持在網站外。
  - `deployments/<network>.<env>.json` 限本機工具。Caloud 管理員在「開站檢查」核對目前這一步的部署內容或結果。BORG 主人合約工廠獨立核准。參見[網站部署](../docs/caloud-web-deployment.md)與[開站操作手冊](../docs/caloud-operations.md)。
  - **部署結果不進 git**。在 `/admin/contracts` 查現況，到 `/admin/activation` 匯入已簽署清單，依發布名冊核准後重載，再比對瀏覽器、節點與事件重掃進度。託管站不載入 `CAFECA_DEPLOYMENT` 覆寫。
- **身分查驗**　登入、條款與調閱同意使用鏈下 Passkey 目錄。機構需要 L2 時必須再以自有節點核對已確認區塊、實名資格及復原狀態。
- **存證**　上鏈佇列見 `src/server/anchor/`。託管站分開配置 `ANCHOR_PRIVATE_KEY` 與 `OPERATOR_PRIVATE_KEY`。延遲時先檢查自有節點、角色及合約讀回。
- **Caloud** 從儲存庫根目錄匯入，使用 [Compose](../.caloud/compose.yml) 和[驗證設定](../.caloud/verify.yml)。環境變數、資料保存與既有 App 映像流程見[部署指南](../docs/caloud.md)。
- **測試**：`npm test`（WebAuthn 鏈下驗證、header 與合約一致）；合約 `cd ../contracts && forge test --match-contract CafecaAnchor`。

[CAFECA 部署錢包](../docs/caloud-deployment-wallet.md)由獨立工作程序自動建立及保管。專用試辦鏈使用 BORG 出塊獎勵，餘額不足且確認無法取得獎勵時，管理頁才會顯示差額 QR Code。管理員只核對費用及使用 Passkey 核准，不上傳錢包、工單或部署結果。

[Caloud 單人試辦](../docs/caloud-pilot.md)從 `/admin/activation` 檢查原認領人的備援憑證、名冊與有效期。使用 `npm run pilot` 在站外組裝試辦憑據、檢視兩張工單的總額及合併兩個機構的驗收證據。每個機構在獨立的 HTTPS 反向代理後執行 [openid 範例](examples/private-pilot/server.mts)。正式用途以個人憑證名冊綁定每位管理員和備援憑證。網站程序不持有部署私鑰。

## 啟動

需要 **Node.js 24.22.1**（repo 根目錄的 `.nvmrc`／`.node-version`；用 nvm 時在 repo 內執行 `nvm install && nvm use`）。

```bash
ONNXRUNTIME_NODE_INSTALL=skip npm install  # 使用套件內附 CPU 後端，並下載 MediaPipe 與 KYC 模型

# Info: (20261224 - Luphia) 以合成資料和回環節點驗證，不會建立實站金鑰
(cd ../contracts && forge test --offline)
npm run test:registry-chain
npm run test:identity-chain
npm run dev
```

**新站使用單一實名登錄。** 先準備 `PUBLIC_ORIGIN`、`SESSION_SECRET` 和該環境的設定。第一次部署錢包、啟用機構登入及正式 KYC 前，依[新站部署與多簽](../docs/identity-services.md#新站部署與多簽)準備獨立角色與密鑰。接管過程不會批次重簽使用者資格。

- 身分恢復執行後，由 `POST /api/identity/sync` 重新簽發或暫停 v2 證明。恢復頁面會自動觸發；正式環境請再加排程（例如每 5 分鐘 `curl -X POST https://<網域>/api/identity/sync`）。
- 開發用本機示範須同時指定 `CAFECA_MODE=development`、`CAFECA_FEDERATION=demo`、`PUBLIC_ORIGIN=http://localhost:10002`，且不得有 Caloud 環境或私密身分目錄。只有這個模式才使用 `npm run demo:signin` 與公開地址版 SDK。
- 預設不啟用第三方登入。託管站依序[保留管理人員建立私密目錄](../docs/caloud-operations.md#建立私密目錄)、在 `/admin/rp` 驗證機構、試辦和逐項簽核。未通過時不提供公開地址登入。
- 重新部署網站不需重建錢包。任何正式合約部署均須另行審查並授權。`--identity` 及舊工廠重播流程已[封存](../docs/archive/legacy-migration.md)。

Passkey 需要安全環境：本機請用 `http://localhost:10002`，其他網域須為 https。

## 自管主機部署

### 自管主機只更新應用程式

限已採用新站資料與治理合約的環境。以 `pm2 describe cafeca` 核對工作目錄，保留 `.env.local`、`deployments/`、`data/`、模型及靜態檔案。曾使用配對、舊資料卷或停寫標記的主機請先查閱[封存界線](../docs/archive/legacy-migration.md)，不要直接套用。

```sh
git pull --ff-only && CAFECA_STANDALONE=0 npm run build && pm2 restart cafeca
pm2 status cafeca
curl --fail --silent --show-error --retry 5 --retry-connrefused http://127.0.0.1:10002/.well-known/cafeca-configuration
```

預設連接埠是 10002。若反向代理指向其他埠，請在 PM2 的服務環境提供對應的 `PORT`。若程序顯示 stopped 且上次建置仍完整，先單獨執行 `pm2 restart cafeca`。如果隨即停止，從 PM2 的管理日誌核對退出碼與訊號，並檢查服務本身的首個錯誤。避免將任何機密、金鑰或完整環境貼到對話。

只有 Docker 建置設定 `CAFECA_STANDALONE=1`。映像會把 `server.js`、靜態檔及必要依賴放在 `/app`，搭配持久卷啟動。直接從主機執行 `.next/standalone/server.js` 會改變相對路徑的基準，可能看不到原站資料。

### 完整部署

完整指令會補齊相依套件及排程，部分選項會送出鏈上交易。執行前先核對環境、合約部署檔及各項授權。

```bash
PUBLIC_ORIGIN=https://cafeca.io npm run deploy:server
```

依序完成：

0. 確認 Node.js 為 `.nvmrc` 指定的 24.22.1（有 nvm 時自動安裝並切換，否則停止）
1. 安裝 `ffmpeg`（apt／dnf／yum／apk／brew，需要 sudo）
2. `git pull --ff-only`
3. `npm install`（含 MediaPipe 與 KYC 模型，約 140 MB，需能連 huggingface.co）
4. 寫入 `PUBLIC_ORIGIN` 和 `CAFECA_ENV`。正式環境須預先設定 HSM、管理員註冊方式及 `CRON_SECRET`
5. 核對新版 `attestation` 與 `identityRegistry`，缺少部署或地址不相符時停止
6. `npm run build`（合約地址在服務啟動時載入）
7. 重新啟動：有 pm2 用 `pm2 restart cafeca`（沒有就 `pm2 start npm --name cafeca -- start`），或 `SYSTEMD_UNIT=<服務名>` 改用 systemctl
8. crontab 每 5 分鐘呼叫 `POST /api/identity/sync`
9. 檢查 `/.well-known/cafeca-configuration` 與設定的機構登入模式一致

選項：`SKIP_PULL=1`、`SKIP_CRON=1`、`PM2_NAME=<名稱>`、`SYSTEMD_UNIT=<服務>`、`PORT=<npm start 的埠，預設 10002>`。

第一次部署請依[新站設定](../docs/identity-services.md)準備部署者、正式角色、公鑰及應用環境。部署檔和服務金鑰分開保管。

**健康檢查與自動修復**：在 repo 根目錄執行 `shell/auto_redeploy.sh`。系統正常就不處理；異常時依序嘗試修復：

| 檢查 | 自動修復 |
| --- | --- |
| 錢包服務回應、登入模式符合設定、`/start`／`/id`／`/admin` 可開啟 | 重新啟動 → 重新建置後啟動 → `npm ci`、建置後啟動（建置不存在或比程式碼舊時直接重新建置） |
| 事件索引 5 分鐘沒有進度且落後超過 `INDEX_MAX_LAG` 區塊 | 重新啟動 → 索引資料移到 `data/index.broken-<時間>` 重新同步 |
| 排程（身分同步、法人監控、每日維護） | 重新寫入 crontab |
| KYC 模型 | `npm run fetch-models` |
| 磁碟使用率超過 `DISK_MAX_PCT` | 清除 `.next/cache` |
| 對外網址 | 反向代理（nginx／caddy／apache）沒有執行時啟動它 |
| 鏈 RPC、ffmpeg、paymaster 押金與營運錢包餘額 | 不自動處理，只發出警示 |

- `shell/auto_redeploy.sh --check` 只檢查不修復；`--install-cron` 每 5 分鐘自動執行，`--uninstall-cron` 移除。
- 設定 `ALERT_WEBHOOK`（Slack／Google Chat／Discord 相容）就會在修復或需要人工處理時通知；同一則持續異常 1 小時內只通知一次、餘額偏低 6 小時一次。
- 一小時內自動修復超過 `MAX_REPAIRS_PER_HOUR`（預設 3）次就停止修復，只發警示，避免反覆重啟。
- 不會 `git pull`、部署或變更合約、移動資金、修改金鑰；要套用新程式仍用 `npm run deploy:server`。
- 紀錄在 `app/data/auto-redeploy/`。其他選項（`PORT`、`PM2_NAME`、`SYSTEMD_UNIT`、門檻值）見腳本開頭說明。

## 功能對照

| 頁面 | 功能 | 規格章節 |
| --- | --- | --- |
| `/` | Landing page：數位身分證是什麼、為什麼需要、怎麼使用、三種金鑰與備援金鑰被盜的緩解、FAQ | — |
| `/start` | 用已登記的 Passkey 登入，或建立新身分。錢包部署與登入分開 | §3、§4.4 |
| `/link` | 新裝置建立並驗證 Passkey。十分鐘內在已登入裝置核對六位碼並核准。持卡身分須完成鏈上核准 | [配對與掛失](../docs/identity-implementation.md) |
| `/kyc` | 實名驗證：身分證件照片＋引導式臉部影像（轉頭、眨眼、念隨機數字）→ 送出後顯示送出的證件與審核進度（不顯示臉部影片）（審核中不能重送，退件才能重拍）→ L2 證明 → 安裝平台備援金鑰 | §3.4、§5.3 |
| `/card` | 完成 KYC 後付費購買實體卡（TWDC 付款給發卡方）→ 綁定、掛失補發、Visa 通道、POS 刷卡模擬 | §4.5、§6.4、§9 |
| `/company/agents` | 現任代表逐次核准登記、變更、換密鑰與刪除。其他公司管理者可緊急停用 | [代理管理](../docs/identity-implementation.md#企業-ai-代理) |
| `/settings/agents` | 檢視及撤回企業代理連結，封鎖或檢舉代理 | [權限範圍](../docs/identity-implementation.md) |
| `/settings/borg` | 主人合約、裝置、配對、撥款與收回 BOLT。與服務預算分開 | [預算規則](../docs/agent-spending-policy.md) |
| `/documents` | 個人、公司純文字合約與附件，逐版確認及下載證據 | [文件簽署](../docs/identity-implementation.md) |
| `/private` | 同意聯絡、登記通訊裝置、核對安全碼及傳送加密文字 | [私人文字](../docs/identity-implementation.md) |
| `/chat` | 聊天室（DropHere CAFECA Room，兩人一間）：文字、位置、視訊通話（LiveKit）、檔案分享與閱覽／下載（最大 2 GB）；第一次使用以 Passkey 授權 drophere.io；顯示對方的 @代稱；進入聊天室時隱藏下方選單 | §7 |
| `/security` | 掛失、遠端登出、授權及資料調閱紀錄、裝置金鑰（同級、可互相移除）、實體卡與平台備援金鑰（不可移除）、連結其他裝置、額度（唯讀）、恢復狀態與取消、登出 | §4、§5 |
| `/company` | 企業驗證、管理成員、建立或撤回文件委任 | §16.4 |
| `/admin/entity` | 商工登記、申請人與權源複核，管理員以 Passkey 確認期限、額度及代理權限 | §16.4 |
| `/admin` | 管理後台首頁：以人員 Passkey 登入，依角色列出功能；`/admin/staff` 人員管理（邀請、角色、Passkey、停用），`/admin/join` 受邀者加入 | §16.6 P3 |
| `/admin/rp` | 登記網站登入來源、確認 DNS、續期和停用。調閱 API、DPA、法遵聯絡及調閱加密公鑰另行管理 |
| `/admin/disclosures` | 資料調閱雙人覆核：法律依據、客戶關係證明、當事人同意、資料預覽；第一位核准欄位、第二位（不同人）放行或退件 | §16.6 P2 |
| `/admin/audit` | 稽核紀錄（hash-chained）：查詢與整條鏈驗證，竄改或刪除任一筆都會指出位置 | §16.6 P2 |
| `/admin/limits` | 交易額度管理（只給管理者）：查詢帳戶額度與今日已用、調升或調降（原因碼＋備註必填）、鏈上調整紀錄 | §4.3 |
| `/authorize` | 檢視機構來源與請求範圍，用原 Passkey 確認或拒絕，固定導回核准的網址 |
| `/security` | 以 Passkey 撤回待兌換的機構授權、複查權與調閱收據 |
| `/recover` | 找到身分 → 新裝置建立金鑰 → 實體卡立即新增，或以證件＋臉部影像讓平台備援金鑰發起恢復（48h／有卡 7 天） | §5 |

## 架構

```
瀏覽器
 ├─ Passkey（WebAuthn，裝置金鑰：每台裝置同級）
 ├─ 卡片模擬器（WebCrypto 不可匯出 P-256，實體卡金鑰，CTXD 螢幕確認）
 ├─ 私人文字使用瀏覽器本機的 ECDH 和簽章金鑰，與一般聊天分開
 └─ /api/rpc（唯讀 RPC 代理）

Next.js Route Handlers（伺服器）
 ├─ /api/bundler     組 UserOp、paymaster 簽章、handleOps 送出
 ├─ /api/auth        Passkey 登入、伺服器工作階段與 cookie
 ├─ /api/identity/challenge   限動作與內容的一次性核准
 ├─ /api/identity/protection  裝置掛失和遠端登出
 ├─ /api/entity/mandates     企業委任
 ├─ /api/documents   文件版本、簽署及證據包
 ├─ /api/private     裝置登記、雙向核對及密文傳遞
 ├─ /api/signin      /.well-known/cafeca-configuration（第三方登入探索文件）
 ├─ /api/identity    恢復後的實名證明同步（IdentityRegistry v2 重新簽發或暫停）
 ├─ /api/federation  私密登入 PAR、授權、驗章公鑰、一次性兌換與即時查核
 ├─ /api/issuer      發卡方簽署卡片證明
 ├─ /api/kyc         模擬 KYC 單位（證件＋臉部影像、活體挑戰）
 ├─ /api/recovery    平台備援金鑰（模擬 HSM）：重新驗證本人後簽署恢復
 ├─ /api/card        實體卡訂單（核對鏈上付款）

 ├─ /api/agent       AI 代理（規則式，金鑰代表 TEE）
 ├─ /api/merchant    x402 商家
 └─ /api/rooms       聊天室（轉送 DropHere 聊天與通話；檔案以 S3 預先簽章網址直傳）

Boltchain 測試網：EntryPoint v0.8 ＋ CAFECA 合約（../contracts）
```

## 測試網替代方案（上線前必須換掉）

| 項目 | 測試網做法 | 正式版 |
| --- | --- | --- |
| 身分建立防濫用 | 每 IP 每日 10 個身分（`MAX_IDENTITIES_PER_IP_PER_DAY`） | 裝置認證（App Attest／Play Integrity）＋Redis |
| CAFECA 卡 | `/start` 與 `/card` 提供[直式卡片體驗](../docs/physical-card.md)。在 `/card` 另行綁定的模擬卡可呼叫瀏覽器金鑰簽署，不驗指紋 | 卡內核對請求與指紋，電子紙顯示操作，獨立取消鍵終止尚未簽署的請求 |
| KYC 擷取 | 證件即時拍攝（引導框偵測、自動拍攝、裝置端浮水印）＋6 動作活體（MediaPipe 臉部特徵點）；上傳只有浮水印版 | 同左，並加原生 App 裝置認證 |
| KYC 後台 | 自建驗證已接上（OCR、活體重檢、語音、人臉比對、證號重複）；自動通過預設關閉，全部轉人工複核 `/admin/kyc` | 以真實樣本校準門檻後開啟 `KYC_AUTO_APPROVE=1`；補翻拍／深偽分類器、ISO 30107-3 送測、領補換查詢 |
| 平台備援金鑰 | 由 `GUARDIAN_SEED`＋帳戶地址衍生 | 每帳戶於 HSM 內產生、不可匯出，簽署需雙人覆核 |
| 平台根金鑰 | `.env.local` 的 `GUARDIAN_ROOT_KEY` | 離線冷儲存（多簽） |
| 重新 KYC 恢復 | 新裝置重新即時拍證件＋6 動作活體；統一編號 HMAC 相同且人臉相似度 ≥ 0.45 才發起恢復，否則轉人工 | 同左，並加原生 App 裝置認證 |
| KYC／Visa | 模擬 | 持照 KYC 單位、發卡處理商 |
| AI 代理金鑰 | 伺服器 `data/store.json` | TDX enclave |
| 私人文字 | 兩台已核對的瀏覽器以 JWE 加密及 JWS 簽章。一般聊天及企業 AI 另有處理方式 | 多裝置、換鑰和前向保密仍待設計與驗收 |
| 資料儲存 | `data/store.json` | 資料庫 |
| Bundler | 內建（不套用 ERC-7562 限制） | 獨立 bundler 或原生 AA |

## 開發

```bash
npm run typecheck
npx eslint src
npm run build
```

合約 ABI 在 `src/lib/contracts/abis.ts`，部署用 bytecode 在 `scripts/artifacts/`，都由 `../contracts` 編譯產生。 只同步實名登錄時使用 `npm run sync-abis -- --registry`，保留其餘部署產物。

## KYC 後台驗證（規格 §14.3、§14.6）

證件與臉部影像只在自己的伺服器上以 onnxruntime-node 推論，不送往任何第三方；只處理浮水印版影像。

| 模組 | 做法 | 模型（Apache-2.0，由 `npm run fetch-models` 下載到 `models/kyc`，約 140 MB） |
| --- | --- | --- |
| 證件 OCR | 文字偵測＋辨識 → 依標籤列取姓名、出生日期、性別、發證日期、住址（「出生／年月日」上下兩行的標籤依版面位置判斷）；統一編號以檢查碼驗證，容許常見誤讀（O/0、I/1、S/5、B/8），讀不到時把右下角放大兩倍重讀 | PP-OCRv5 mobile（繁簡中文） |
| 欄位合理性 | 檢查碼、性別與統一編號第二碼、日期範圍 | — |
| 活體重檢 | 影片每秒 8 格：YuNet 找臉 → 478 點特徵 → 與裝置端相同公式的頭部轉向、眼睛與嘴巴開合；逐一核對 6 個動作在裝置回報的時間窗內真的出現 | YuNet、MediaPipe 臉部 478 點（與裝置端同一份權重的 ONNX 版） |
| 念數字 | 只取念數字那段音訊，Whisper 辨識後比對 4 位數字（中文、大寫數字、英文都可）。只錯一碼時，若其餘活體動作、單一人臉與人臉比對都通過即接受（`KYC_SPEECH_PARTIAL_OK=0` 可關閉） | Whisper base（int8） |
| 人臉比對 | 影片最正面的一格 vs 證件照，SFace 餘弦相似度 | YuNet、SFace |
| 證號重複 | 統一編號 HMAC 是否已綁定其他 CAFECA 身分 | — |

**決策**

- 明確不是同一人（相似度 < 0.15）或影片中幾乎沒有臉 → 退件，使用者可重拍。
- 全部通過且相似度 ≥ `KYC_AUTO_FACE`（預設 0.45），並且 `KYC_AUTO_APPROVE=1` → 自動通過。
- 其他一律轉人工複核。**`KYC_AUTO_APPROVE` 預設關閉**：門檻用真實（經同意的）樣本校準前，所有案件都由人審，複核紀錄與分數就是校準資料。

**人工複核後台 `/admin/kyc`**：需要「KYC 與法人複核」角色（見下方「管理後台人員」）。可以看到浮水印版證件、臉部影片、每項檢查、擷取欄位、分數與 OCR 原始文字（統一編號已遮罩），然後核准或退件。**核准開戶案件時要對照證件確認姓名、出生日期與統一編號**：OCR 讀錯的直接改，讀不到統一編號的必須輸入（只存 HMAC，與其他身分重複時不能核准）。已核准的案件可在「更正欄位」修正，必須填寫原因。每次登入、檢視檔案與決策都寫入稽核紀錄 `data/audit/audit.jsonl`（見下方「稽核紀錄」；P2 以前的舊紀錄留在 `data/kyc/review-log.jsonl`）。核准開戶案件＝寫入 L2；核准恢復案件＝以平台備援金鑰發起恢復。

**第三方查驗**　採用[私密登入](../docs/integration.md)。預設只發給網站專屬的 `sub`，查驗 L2、同人辨識與資料調閱收據各自需要同意。

**交易額度只能由管理者調整**：KeyringValidator v2 的 `setLimits` 與排程修改額度一律拒絕（實體卡也不行），只有 `limitAdmin` 能呼叫 `setLimitsFor(account, token, perTx, daily, reason)`，每次調整發出 `LimitsSetByAdmin`。測試網 `limitAdmin`＝部署者（營運錢包），正式環境請以 `transferLimitAdmin`／`acceptLimitAdmin` 移交給多簽。管理後台 `/admin/limits` 需要「交易額度」角色，每次查詢與調整都寫入稽核紀錄。

> 請以實際部署檔及鏈上額度管理者為準。舊版測試網的額度設計與新版不同。更新服務金鑰或交接治理不應重新部署使用者錢包。舊合約的不可變權限另見[封存說明](../docs/archive/legacy-migration.md)。

**法人帳戶（規格 §16.4）**：`MemberValidator`（成員代簽、額度只能由管理者調整）＋`EntityAccountFactory`。已部署的環境執行 `npm run deploy -- --entity` 增量部署，不影響既有身分（`deploy:server` 會自動執行）。商工登記以 `data.gcis.nat.gov.tw` 查詢（測試可用 `GCIS_COMPANY_URL` 指向模擬服務），每日監控由排程呼叫 `POST /api/entity/sync`；`/api/entity/sync?force=1` 需管理後台登入，立即重查全部法人。

**鏈上事件索引（規格 §16.6 P0-d）**：伺服器持續同步 TWDC 轉帳、金鑰增減、實名證明狀態、恢復、額度調整與法人帳戶事件（`src/server/indexer.ts`，存在 `data/index/`，可隨時刪除重建）。錢包紀錄、聊天中的轉帳、「以此裝置的 Passkey 登入」反查身分與管理後台都改讀索引，瀏覽器不再從部署區塊掃描整條鏈（Boltchain RPC 的 `eth_getLogs` 每次最多 10,000 個區塊）。每次同步把所有合約合併成一個查詢、每段 ≤ 10,000 區塊，並重掃最後 5 個區塊去重；部署位址改變時自動重建。API：`GET /api/index/transfers?address=&limit=&before=`、`GET /api/index/key-accounts?keyId=`、`GET /api/index/status`（`deploy:server` 會檢查同步落後）。

**工商憑證及代表權審核**

工商憑證和書面文件都是待複核的證據。審核員須另行核對權源、範圍及期限，使用 Passkey 確認。`/company` 的「以工商憑證綁定」透過使用者電腦上的 HiPKI 跨平台網頁元件（`http://localhost:61161`，`src/lib/hipki.ts`）以 IC 卡簽署 PKCS#7；伺服器 `src/server/moeaca.ts` 驗證簽章、憑證鏈（內建 GRCA／GRCA G3 根與 MOEACA 第二、三代中繼，`src/server/moeaca-anchors.ts`）、效期、金鑰用途、憑證政策 `2.16.886.101.0.3.3` 與分區 CRL，取出統一編號與正卡／附卡。憑證欄位已以 MOEACA 公開下載的真實憑證核對；元件的 postMessage 參數與錯誤碼依公開範例實作，**尚待以實體卡片與讀卡機確認**。可用 `npm run moeaca:inspect -- <憑證.cer>` 檢查一張實體卡的憑證，或 `--sig <PKCS#7> --tbs <內容>` 檢查元件產生的簽章。`MOEACA_TEST_ANCHORS` 只供自動化測試使用測試 PKI，正式環境不得設定。

**管理後台人員（規格 §16.6 P3-A3）**：`/admin` 每位人員一個帳號、以自己的 Passkey 登入（與錢包的 Passkey 分開），稽核紀錄的操作人是「姓名（人員 id）」。

- 託管站依[註冊流程](../docs/caloud.md#註冊首位管理員)設定雙簽的 `CAFECA_ADMIN_SETUP` 第二版。在 `/admin` 預檢、建立並試登入後台專用 Passkey，首次註冊便會關閉。固定 `KYC_REVIEW_TOKEN` 只供非託管本機開發。
- 在 `/admin/staff` 重新驗證後產生 15 分鐘一次性邀請碼。本人可建立自己的備援裝置，不能為其他人加入新金鑰。完全失去裝置時由站外雙人核准[復原](../docs/caloud-operations.md#復原與停止)，原人員 ID 保留。
- 角色：`admin`（人員與依賴方管理）、`kyc`（KYC 與法人複核）、`disclosure`（資料調閱核准）、`limits`（交易額度）、`audit`（稽核紀錄唯讀）。管理者不會自動擁有其他角色；資料調閱需要兩位不同的人員具備 `disclosure`。
- 伺服器端驗證 WebAuthn：challenge（5 分鐘、一次性）、來源網址（正式模式只接受 `PUBLIC_ORIGIN`）、rpId、使用者驗證旗標與 ES256 簽章。停用與角色調整立即生效。

**正式模式**　`CAFECA_MODE=production` 搭配 `KEY_BACKEND=pkcs11`。上線前執行 `npm run gate`，另驗證私密目錄、登入與調閱簽章及節點來源。`KEY_BACKEND_NEXT` 無法代替目前的 HSM 設定。

**HSM 與服務金鑰**　KYC、登入與調閱簽發使用各自的金鑰。[金鑰介面](src/server/keys.ts)支援以下 PKCS#11 設定。

| 變數 | 說明 |
| --- | --- |
| `PKCS11_MODULE` | HSM 廠商的 PKCS#11 函式庫路徑（測試用 SoftHSM：`/usr/lib/softhsm/libsofthsm2.so`） |
| `PKCS11_TOKEN_LABEL`、`PKCS11_PIN` | token（partition）名稱與使用者 PIN |
| `PKCS11_KYC_SIGNER_LABEL`、`PKCS11_NEXT_KYC_SIGNER_LABEL`、`PKCS11_DISCLOSURE_LABEL` | 正式實名、預備實名及獨立調閱簽章的標籤 |
| `PKCS11_LOGIN_LABEL`、`PKCS11_NEXT_LOGIN_LABEL` | 私密登入使用的 P-256 簽章者及預告公鑰，與調閱簽章分開管理 |

使用 `npm run hsm -- status` 核對已配置的簽發和調閱物件。查不到唯一權杖、物件重複或金鑰對不完整時，請依 [HSM 查核](../docs/identity-services.md#hsm-查核)停止並排查。實際驗收須涵蓋廠商模組、不可匯出、備援、存取權及稽核。

### 同站換鑰與治理

- `npm run identity:rotate -- inventory <離線目錄>` 盤點原始同站副本。依[操作步驟](../docs/identity-services.md#同站資料換鑰)進行 `verify`、`rotate`、`materialize`。作業不會修改現用資料或切換網域。
- `npm run cutover -- prepare`、`plan`、`execute` 只處理 KYC 簽發者。多簽核准後複查 `applied`。不改用戶資格的序號或效期。
- 整組治理採 `multisig -- handover` 提名與受領，同時更換 KYC、發卡和復原根地址。存證、額度及外部權限分開核對。正式操作請詳讀[實名治理](../docs/identity-services.md#實名治理)。

### 資料調閱

機構須先完成登記、DPA、HTTPS 來源驗證及加密公鑰設定。用戶同意提供 `receipt` 後才可申請。兩位不同的審核者核准後，機構可在放行後七天內取得加密資料包。用途、欄位與參考客戶端見[調閱 API](../docs/api/public.md#apirpdisclosures)。撤回收據後不得重新取得資料包。

**時限、同意期限與資料處理約定（P3-B3／B4）**：依賴方登記時必須填寫雙方簽署的 DPA 版本與日期，未登記的依賴方 API 回 403（`POST /api/admin/rp { id, dpaVersion, dpaSignedAt }` 可補登）。每件申請有回應期限 `dueAt`：洗錢防制與同意類（同意後起算）預設 5 個工作天；司法機關可帶 `respondBy`（文書所載期限），沒帶則 5 個工作天。同意請求 7 天未回覆即失效（視為不同意）。逾期案件在 `/admin/disclosures` 標示。

**保存期限（P3-B5）**：未通過的案件、以及被較新核准案件取代的舊案件，180 天後清除證件影像、臉部影片與人臉特徵（保留案件紀錄與檔案雜湊，清除寫入稽核紀錄）；目前依據的核准案件、調閱與稽核紀錄不自動刪除。每日排程 `POST /api/maintenance`（帶 `x-cafeca-cron: $CRON_SECRET`，`deploy:server` 會產生密鑰並建立 crontab）同時處理同意逾期。`/admin/policy` 顯示目前的數值與即將清除的案件。

**條款同意版本（P3-B2）**：服務條款與隱私權告知放在 `content/terms/<版本>/{terms,privacy}.md`，`TERMS_VERSION` 指定目前版本（預設正式版 `2026-12`），`/terms`、`/privacy` 顯示目前版本與內容雜湊。登入後未同意目前版本（版本號或內容雜湊不同都算）時，App 內頁只顯示條款；使用者以 Passkey 簽署「版本＋內容雜湊＋帳戶」（ERC-1271 驗證），簽章存證並寫入稽核紀錄，「安全」頁列出同意紀錄。實名驗證送件要求已同意目前版本（未同意回 428）。定稿後新增一個版本資料夾並改 `TERMS_VERSION`，所有人都會被要求重新同意。

> 以上天數都是**給法律顧問審閱的草案預設值**（`src/server/policy.ts`），可用 `DISCLOSURE_SLA_AML_DAYS`、`DISCLOSURE_SLA_AUTHORITY_DAYS`、`DISCLOSURE_CONSENT_DAYS`、`DISCLOSURE_PACKAGE_DAYS`、`RETENTION_REJECTED_CASE_DAYS`、`RETENTION_SUPERSEDED_CASE_DAYS` 調整；法遵定案後設 `POLICY_APPROVED=1` 與 `POLICY_VERSION`。工作天尚未計入國定假日；帳戶關閉後的保存年限、服務條款同意版本的紀錄，待條款定稿後實作。

`DISCLOSURE_SIGNING_KEY` 由 `npm run deploy`／`deploy:server` 自動產生；更換後依賴方要重新抓 `disclosure.jwks`。法人帳戶目前不接受 `consent` 類申請。

> **上線前須由法遵確認**：依賴方服務條款與資料處理約定（DPA）、各類法律依據的審核標準（文件真偽查核、必要欄位最小化）、暫緩通知的條件、資料包與稽核紀錄的保存期限，以及個資法第 8／9 條告知與第 20 條目的外利用的處理方式。目前的流程與欄位是技術原型。

**稽核紀錄**：複核後台登入、檢視證件、KYC 決策、法人驗證、額度調整、依賴方登記與資料調閱每個步驟都寫入 `data/audit/audit.jsonl`。每筆含 `seq`、`prev`（上一筆 hash）與 `hash = SHA-256(prev ‖ 正規化 JSON)`，`/admin/audit` 每次開啟都重新驗證整條鏈。每日排程會把（筆數, 最新 hash）寫進 `AuditAnchor` 合約（P3-A6，`npm run deploy -- --anchor` 增量部署，`deploy:server` 會自動執行）：hash 鏈只能證明沒有被改一筆，鏈上錨點連整份重寫（重新計算所有 hash）都驗得出來。`/admin/audit` 每次開啟都用鏈上的 `Anchored` 事件核對，hash 鏈斷裂時拒絕上鏈；管理者可按「立即上鏈」。

**伺服器需求**

- 系統要有 `ffmpeg`（或以 `FFMPEG_PATH` 指定），用來解碼臉部影片與音訊。
- 一件案件在 2 核 CPU 上約 15–30 秒，依序在背景處理；`KYC_THREADS` 可調整推論執行緒數。
- 缺少模型或 ffmpeg 時，案件會標示原因並轉人工，不會自動通過。

**開發與測試**

- `NEXT_PUBLIC_KYC_SIMULATE=1`：前端活體步驟改為按鈕模擬完成動作（沒有真人臉部的 E2E 環境）。
- `KYC_PROTOTYPE_AUTO_APPROVE=1`：後台略過模型、全部放行。**兩者都只限開發，正式環境不得開啟。**
- 證件、臉部影像與動作序列存放在 `data/kyc/<身分地址>/<案件>/`（只有浮水印版）；`case.json` 另存 128 維人臉特徵，供恢復時比對本人。
