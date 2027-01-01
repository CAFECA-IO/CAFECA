# 身分延續實驗

本目錄用合成資料及一次性的本機測試環境。沒有 production 連線設定。禁止以真實證件、金鑰、帳戶、舊會員簽章或真實資料卷進行測試。結果與限制見[換鑰與私密登入](../docs/identity-services.md)。

[Caloud 開站模型](caloud-activation/decision.mjs)以合成條件檢查認領、首次目錄初始化、合約簽核與機構驗收的決策順序。在儲存庫根目錄執行 `node --test experiments/caloud-activation/decision.test.mjs`。模型不連線、不授權，無法取代[站台及機構驗收](../docs/caloud-activation.md)。

[私密登入 A](../docs/integration.md)由 CAFECA 簽發。獨立證明 B、電路、相依套件與測試資料全在此目錄。正式網站拒絕 B 的註冊和授權，部署無須安裝本目錄的相依套件。

## 當面出示與獨立查驗

依[離線驗收說明](../docs/offline-presentation.md)安裝 `app` 及 `experiments/identity-browser` 的相依套件，再從本目錄執行 `npm --prefix identity-browser run test:offline`。預設使用本機 Chrome，可用 `CHROME_BIN` 指定瀏覽器。測試會先停止本機靜態伺服器，隨後使用隔離的瀏覽器環境、虛擬 Passkey、合成相機影像和本機 QR 圖片完成出示、取消、重複提交、更新和撤銷查核。不需要 Anvil、CAFECA 帳號、外部簽發者或真實相機。

## 應用與合約

使用 Node.js 24、已安裝的專案相依套件與 Foundry。下列命令從專案根目錄執行。

```sh
(cd contracts && forge test --offline)
(cd app && npm run lint && npm exec --offline -- next typegen && npm run typecheck)
(cd app && npm test)
(cd app && npm run test:registry-chain && npm run test:identity-chain && npm run test:activation-chain && npm run test:pilot-chain)
```

## BORG 代理和節點收益

[專用試辦鏈營運演練](../docs/borg-operations.md#在隔離環境重現)使用兩個本機節點及虛擬 Passkey，從建立新創世、領獎、部署合約到會員配對和對話。`--web-borg` 驗證既有帳戶政策與新代理登記（`register`）。`--web-borg-short` 另驗開放註冊後的權限邊界、未配對交易拒絕，以及無主代理配對後認領主人（`claimOwner`）。每次使用新資料目錄，保留網站 300 秒同步門檻。可從 `BORG_WEBSITE_VERIFIED` 確認撤銷、重啟及停用檢查都已完成。

## 共同資格與隱藏帳戶證明

```sh
cd experiments/private-proof
npm ci --ignore-scripts
npm run setup
npm test
npm run test:combined
PILOT_BENCH=1 npm run test:combined
```

- 先在 `contracts` 建置 Forge 合約以提供 `out/`。初次 `setup` 需要 Git、公開依賴和 CRS。使用固定版本的 [Noir SHA-256](https://github.com/noir-lang/sha256) 與 Barretenberg，核對 [dependencies.sha256](private-proof/dependencies.sha256)。本機的 `crs`、`sha256` 和 `target` 不納入版本控制。變更相依套件、電路或驗證金鑰時先獨立評估，不能因測試失敗直接更新預期摘要。
- [電路](private-proof/src/main.nr)核對機構與會員代號的測試綁定、隱藏帳戶與裝置的成員路徑，以及本次 Passkey 挑戰。驗證端根據自己的來源、動作、隨機挑戰、授權版本、兩份共同狀態及可信公鑰重建公開輸入。實作參照 [Noir 的簽章驗證](https://www.noir-lang.org/docs/libraries/standard_library/cryptographic_primitives/signatures) 及 [Barretenberg 的 WASM 介面](https://barretenberg.aztec.network/docs/how_to_guides/on-the-browser/)。
- 預設採 [EDR 記憶體鏈](private-proof/embedded.mjs)，沒有對外 RPC 監聽。兩個實例分別從帳戶與實名事件找候選者、查合約並比對狀態根、交易根、收據根及高度。若要另用 Anvil，在已允許回環監聽的環境執行 `PILOT_EVM=anvil npm test`，它只建立自己的兩台回環測試節點。重播時兩鏈可有不同區塊雜湊，兩個雜湊一併綁定到測試快照。
- [證明測試](private-proof/proof.test.mjs)核對成員數、原型及公司排除、錯配、過期、重播、撤回、來源分歧、停權、復原資格及撤銷。[整合測試](private-proof/combined.test.mjs)用同一組機構、合成帳戶及裝置，輪替實名簽發者並轉換資料兩次，接著核對 A 與 B 的結果。A 直接讀取合成鏈的指定高度，對外路由依舊要求 CAFECA 專案節點。B 使用模擬的綁定簽發者，未提供外部端點。
- 一般測試每個模式各執行兩次。指定 `PILOT_BENCH=1` 時各執行 20 次。只記錄統計與固定結果，快照時間為合成鏈時間。兩個 EVM 使用相同軟體，沒有證明多個營運者或不同客戶端的一致性。

## 瀏覽器與原 Passkey

在獨立的專案副本執行，排除所有實站 `.env*`、資料卷與未納入 Git 的部署檔。確認該副本已安裝應用程式套件，提供本機 Chrome 執行檔路徑於 `CHROME_BIN`，或使用 Playwright 已安裝的 Chromium。

```sh
(cd app && CAFECA_NETWORK=local CAFECA_MODE=development CAFECA_STANDALONE=1 CALOUD_ENV=verify NEXT_TELEMETRY_DISABLED=1 npm run build)
(cd experiments/identity-browser && npm ci --ignore-scripts && npm test && npm run test:workflows && npm run test:company)
```

下列組合另用預設 BorgChain（28222）建置。兩組不可共用先前的編譯結果。先安裝上述瀏覽器套件。測試在暫存目錄、回環介面及虛擬裝置執行，使用合成 DNS 與節點回應。

```sh
(cd app && CAFECA_NETWORK=borgchain CAFECA_STANDALONE=1 CALOUD_ENV=verify NEXT_TELEMETRY_DISABLED=1 npm run build)
(cd experiments/identity-browser && npm run test:activation && npm run test:pilot && npm run test:acceptance)
```

`test:pilot-chain` 在本機臨時鏈驗證 [Caloud 單人試辦](../docs/caloud-pilot.md)、兩張工單共 30 筆交易、收據及兩家模擬機構的驗收。`test:pilot` 在隔離瀏覽器核對單人雙憑證、名冊匯出和提案。

[開站](identity-browser/activation.mjs)涵蓋無效認領設定、兩人四把虛擬 Passkey、重新啟動、指紋及雙人目錄核准。[雙機構驗收](identity-browser/acceptance.mjs)以三個合成帳戶、兩個獨立測試來源，核對同站重登、跨站代號、授權取消、未核准範圍與失去鏈上佐證時停止。實站核准另需站外證據。

限制本機 IPC 的環境可用 `npm run build -- --webpack` 驗證相同的 standalone 輸出。[瀏覽器案例](identity-browser/check.mjs)需要本機回環監聽及無頭 Chrome，使用全新瀏覽器環境及兩個虛擬驗證器。網站回呼由測試攔截。測試驗證後台原權限、一般會員登入、授權取消、重啟與換鑰後的工作階段、舊介面停用及回呼隱私。正式角色、硬體裝置、歷史錢包及 Caloud 接管仍須另行驗收。

私密登入案例另由會員在 `/security` 用 Passkey 撤回授權，機構的 `status` 隨即變為 `active: false`，本站登入維持有效。輪替資料金鑰後另驗證舊會員登入、管理員登入與機構存取權杖失效。合約測試涵蓋第一任治理、兩組獨立多簽交接、正常換鑰、舊角色退役、正式設定的 CREATE3 部署及重跑時避免重複存款。
