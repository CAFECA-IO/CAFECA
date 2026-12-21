# 從 cafeca.io 遷移至 Caloud production

實作說明 · 2026-12-21 · [維運指令與驗收表](production-migration-runbook.md)

**建議保留 `https://cafeca.io`，把服務與資料移到 CAFECA 專案的 production。** 使用者以原 Passkey 重新登入，看到原有身分、代稱、實名狀態、錢包與票券。管理員沿用原帳號和權限。第三方沿用原 issuer、client 與回呼網址，短期憑證失效後重新授權。這些是驗收目標，尚未執行遷移。

本次維持 BorgChain 測試網 `28222`、原部署和原帳戶，production 繼續使用專案自有節點。排除換主網、重部署合約、移轉資產、重新證明所有身分，以及合併兩套已有業務資料的環境。若要換鏈，另依[身分延續計畫](identity-continuity-plan.md)評估。

**部署位置與 KYC 資格分開處理。** 保留原核准來源及證據，不把原型放行的案件提升成正式實名。若來源仍使用原型簽章者或目標需要換 HSM 金鑰，先評估受影響的帳戶與第三方，另案處理正式資格、換鑰和通知。既有 [KYC 簽章者切換](../app/README.md)的 `npm run cutover -- execute` 會變更鏈上權限、重新簽發及更換 pairwise 金鑰，不能在本流程自動執行。尚未符合正式模式的條件時，只能進行隔離演練。

**production 自有節點已完成歷史重播，原站尚未移交。** 2026-12-21 在獨立卷驗收到第 108,839 塊，`historyBase=0`。兩站早期 12 筆原始日誌、8 筆收據、2 筆可索引事件，以及 21 個合約和 26 項相依關係均通過核對。仍需另行確認來源主機、資料、密鑰、正式模式、維護時段及網域控制權。

## 1. 補齊歷史前的基準

以下為 2026-12-21 上午（臺北時間）在原快照卷上的唯讀查核，供重播後比對。每次演練與切換都要重新採樣，不能拿本表當作放行證明。

| 項目 | 來源 [cafeca.io](https://cafeca.io) | [Caloud production](https://a1txikal.caloud.tw) | 影響 |
|---|---|---|---|
| 網站與登入 | issuer 為 `https://cafeca.io` | `683b1c0` 正常，issuer 仍為平台網址 | 上線前設回正式 origin 並以同一主機名驗收 |
| 合約 | 探索文件列 6 個，首頁部署資料可解析出 21 個現行地址，`startBlock=235` | 探索文件的 `contracts` 為 `null` | 從來源主機取有效版本、歷史及額外設定，核對後匯入 |
| 節點 | RPC 可讀，`/api/rpc/health` 回 404 | `source=project`、`ready`、`historyBase=100800` | 目標從第 100,801 塊才可查事件 |
| 身分與資料 | 匿名回應無法證明管理員人數或資料總量 | 匿名管理員狀態顯示 `setup=missing` | 先做受權的本機盤點。沒有首位註冊設定或合約，均無法證明資料卷是空的 |
| 主機 | 未確認實際來源主機、版本、掛載點、網域管理者與 CDN | Caloud 專案 `b391289b-6432-4527-b8e5-4e437c230de9`，`app:10002` | 先釐清控制權與移交方式，不能只靠公開網址擷取資料 |

兩端 `eth_chainId` 均為 `28222`，創世區塊相同。固定第 `108202` 塊比較，區塊雜湊與狀態根一致，21 個現行地址的 `eth_getCode` 皆非空且程式碼雜湊相同。另在第 `108398` 塊用 `eth_call` 讀取[合約檢查](../app/src/server/contract-checks.ts)列出的相依地址，兩端各 26 項全數與來源部署相符。這支持沿用合約，尚未證明角色、完整歷史或來源私有設定正確。

| 比對值 | 兩端觀測結果 |
|---|---|
| 創世區塊雜湊 | `0x57cf525af680a42954a35840de02baafba1521e5a4136a17f1f857108d22bc6c` |
| 第 108,202 塊雜湊 | `0x1b52e64babc0b68d469c63dbed0c123f242cd1a53519bf67ed152c93cdd31a5b` |
| 同塊狀態根 | `0x0d5172de7b421086260e15766ebdde1f745d7828b83ea6fed1ea162e4ca296c2` |
| 第 108,398 塊雜湊 | `0x16e91aee37b098cce003556cc004a8a638e4ee48754186c72475c8156f7330f0` |
| 同塊狀態根 | `0x204c6cae24ba3c195034040951630443b69914c0b0d1b99eb67eef0cc6ac3769` |

**驗證要分兩種高度。** 再次回查第 108,202 塊的 `eth_call` 時，兩端已回 `-32000 state ... is pruned`。每輪合約檢查都要重新選取兩站仍可讀的近期共同確認高度，在同一高度比對程式碼與相依地址。若已超出狀態保留範圍就整輪重查。歷史事件和收據仍須從真實部署起點驗證。

目標對第 235 塊的 `eth_getLogs` 回 `-32001`。依[合約檢查](../app/src/server/contract-checks.ts)，`startBlock ≤ historyBase` 會使檢查回 422。這是依程式判斷，未送出實際匯入。**第 235 至 100,800 塊共 100,566 個區塊需要補驗**，不代表有等量遺失事件。[週期 0](https://borg-explorer.caloud.tw/api/epoch/0) 至 [週期 6](https://borg-explorer.caloud.tw/api/epoch/6) 均有完整範圍索引，[第 235 塊](https://borg-explorer.caloud.tw/api/block/235) 也有區塊本體可用的標記。仍需驗證全部本體、收據及事件。空陣列或節點健康燈號都不足以放行。

**缺口內有錢包會使用的事件。** 依[索引器](../app/src/server/indexer.ts)的七個合約地址分 11 段查詢來源，取得 12 筆日誌，逐筆與 8 個區塊、8 筆交易的收據核對相符。其中 2 筆符合現行索引規則，分別是第 7,790、8,868 塊的 `KeyAdded`。目標查這兩塊均回 `-32001`。這些事件會影響以金鑰查找帳戶時的歷史比對，不能據此推算會員人數。詳見[重播驗收基準](production-migration-runbook.md#歷史重播基準)。

## 2. 管理員如何操作

先到 [cafeca.io 管理後台](https://cafeca.io/admin)以原站管理員登入，從「設定」選擇「環境遷移」。若原站尚無此選項，先核對權限與部署版本。兩站都需部署相容版本，接收端無須註冊管理員。稽核人員可以查閱摘要。頁面不接收機密、檔案或任意目標網址。

| 步驟 | 操作及驗收 |
|---|---|
| 核對 | 查站別、作業識別碼、配對期限、寫入端、部署起點與資料件數。production 未移交前不需先註冊管理員 |
| 預檢 | 使用既有管理員 Passkey，再次確認操作與原因。比較有效合約版本、程式碼、長期密鑰及獨立 session。目標檢查自有節點、空卷及容量 |
| 演練 | 來源保持可用。還原至隔離目錄，重建索引、驗證收據、附件、稽核與存證。報告保留清單摘要、容量、核對高度與計數 |
| 停寫 | 確認備份及維護授權，在對話框輸入 `cafeca.io` 與原因，再次使用 Passkey。演練須在六小時內完成且設定相符，目標須通過正式模式檢查 |
| 最終移交 | 維運人員在原程序結束、外部工作已排空後以獨立簽署的 `seal` 啟動最終快照。接收端依新清單還原，兩端保持停寫 |
| 驗收與啟用 | 經受控路由開啟 `https://cafeca.io/admin/migration/check`。分別使用已移交的管理員與會員 Passkey，均須在 30 分鐘內通過。只記錄角色及時間，沒有發出 session。依序簽署 `route`、`release`、切流後的 `activate` |
| 結案 | 確認新備份可還原並完成對帳，再簽署 `finish`。如需停寫使用 `halt`，保留兩側最新狀態 |

## 3. 節點履歷與限制

保留原來的 `borg-data`、`borg-bootstrap`。production 跟隨節點在新卷 `borg-history` 使用自己的節點金鑰，從創世重播。第一次驗收前先預取七個完整週期和尾段，之後由 P2P 持續追塊。節點不含出塊金鑰。原站的 RPC 只供驗收時對照，production 的業務讀寫仍由專案自有節點處理。

- `cd app && npm run migration:history` 讀取公開部署資料和兩站的唯讀 RPC。核對鏈別、創世、歷史基準、週期界線及共同高度。七個事件來源的地址和原缺口兩組摘要採用[固定基準](production-migration-runbook.md#歷史重播基準)。
- 本功能限定 BorgChain 測試網 `28222`、部署起點 `235` 與現有事件合約。更換部署或網路前須重新審查。節點僅有舊快照、未連線或新舊站不同步時，禁止開放寫入。
- 保留 `https://a1txikal.caloud.tw/api/rpc/peer` 可直接到達 app，供測試網回查握手。沒有待驗證連線時回 404。域名切換時須實測冷啟動和重連。不要將整個平台網址轉到新網域。
- `--archive` 所提供的區塊、日誌和收據與舊高度的合約狀態是不同資料。合約查核選取近期已確認高度，狀態被裁剪就重新取樣，禁止跳過。

## 4. 控制與資料流程

```mermaid
sequenceDiagram
  participant A as 來源管理員
  participant S as cafeca.io 來源
  participant T as Caloud production
  participant B as 自有 BORG 節點
  participant O as 維運簽署端
  A->>S: 預檢與演練（Passkey）
  S->>T: 比對配對、版本、密鑰與空卷
  T->>B: 驗證歷史及合約
  T->>S: 拉取加密演練清單和分段
  T-->>S: 演練回執
  A->>S: 確認停寫並重啟
  O->>S: 確認排空與備份，seal
  T->>S: 依最終清單拉取差異
  T->>B: 重建索引並比對日誌與收據
  T-->>S: 最終驗收回執
  A->>T: 正式網域驗收管理員和會員 Passkey
  O->>T: route 取得驗收證明
  O->>S: release 交回驗收證明，永久停寫
  S-->>O: 接管憑證
  O->>T: 確認流量後 activate
  T->>B: 重啟後重新驗證
  O->>T: 還原備份與對帳後 finish
```

| 作業狀態 | 可寫業務資料的一端 | 處理方式 |
|---|---|---|
| `PREFLIGHT → EXPORTING → REHEARSING → PREPARED` | 來源 | 演練快照不能啟用。額外預檢會使舊核准失效 |
| `FREEZING → FROZEN` | 來源僅排空既有工作，之後兩端停寫 | 先保存封鎖標記，再重啟。控制卷遺失、簽章或掛載不符一律維持封鎖 |
| `TRANSFERRING → VERIFYING → VERIFIED → ROUTED` | 無 | 只准隔離匯入和驗收。尚未簽發接管憑證，必要時可先恢復原路由再中止 |
| 來源 `RELEASED`，目標 `OPENING` | 無 | 來源先永久交出寫入權。此後不能只靠 DNS 或舊映像回切。目標重啟核對快照、HSM 與鏈 |
| `ACTIVE → COMPLETE` | production | 重新開放後寫入 `migration.activated` 稽核。結案需新備份及對帳 |
| `ABORTED` 或 `RECOVERY_REQUIRED` | 前者只保留來源，後者兩端停止 | 前者用中止證明封存目標，後者須保全資料並另行復原 |

**單一寫入者。** 每端僅一個 app，採先停後啟。以獨立控制卷上的鎖、簽章紀錄、單調版本、作業識別和一次性請求編號處理重送。`.migration-fence` 放在原業務卷。停寫時由 [Next.js Proxy](../app/src/proxy.ts) 限制請求，Store、稽核、背景工作亦有寫入檢查。以重啟分隔既有請求與快照。主機管理者仍要停止其他版本、命令列寫入程序、外部排程和回呼。不能在多副本或獨立控制卷上同時執行。

**加密與復原。** [配對](../app/src/server/migration/model.ts)綁定專案、環境、卷、時效、識別碼與維運公鑰。站間使用固定 HTTPS、請求 MAC 和綁定單次請求的加密回應。維運命令使用獨立 Ed25519 私鑰。[封裝程式](../app/src/server/migration/package.ts)以 512 KiB 分段，透過 JOSE A256GCM、用途區分的衍生金鑰及 SHA-256 核對內容。加密清單記錄來源、版本、工作、目的卷、時間、轉換前摘要、檔名、長度、分段順序、稽核鏈尾及密鑰證明。最終目錄依完整新清單建立，避免重引入已刪除資料。快照上限 200 GiB、10 萬個檔案，清單上限 16 MiB。JSON Store 以 128 MiB 為限。中斷後保留已驗證密文，成功驗收才標記 `.verified`。

**舊版付款代理。** [僅限演練的處理方式](production-migration-runbook.md#原站有舊版付款代理)在來源驗證操作者地址。原站保留原始私鑰。清單中的來源摘要以代理私鑰已替換為公開參照的副本為準，其餘資料仍以短期憑證失效處理前的內容計算。目標只接受參照，核對同一作業的密鑰證明與件數。正式移交仍會阻擋兩種形式。

**介面。** [管理 API](../app/src/app/api/admin/migrations/route.ts) 的 GET 回傳遮罩摘要。POST 的 `challenge` 和 `approve` 兩步驟綁定動作、原因、作業、登入人與版本。接收作業回 202。另有[站間與維運端點](../app/src/app/api/migration/%5Bkind%5D/route.ts) `/api/migration/peer`、`/api/migration/control`、`/api/migration/verify`，分別驗證站間 MAC、維運簽章與正式網域 Passkey。拒絕未配對、過期或錯誤環境的操作。不提供可上傳任意資料或設定接收網址的入口。

**部署範圍。** 本次提供工具、自有節點歷史、介面及驗收機制。實際來源主機升級、密鑰保管與廠商模組、外部路由及 DNS、備份還原與業務對帳由受權人員在移交窗口執行。合成兩站與 SoftHSM 演練只能驗證流程。現場必須另存[受控驗收紀錄](production-migration-runbook.md)，不得以本文件代替核准。
