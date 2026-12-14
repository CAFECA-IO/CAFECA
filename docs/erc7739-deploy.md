# ERC-7739 防重放封裝：設計與部署方法

> 2026-12-11。原始碼已完成並通過測試，**尚未部署**。本文說明改了什麼、怎麼部署、使用者怎麼升級、上線後怎麼確認。

## 1. 要解決的問題

第一代 KeyringValidator 的 ERC-1271 驗證是「金鑰直接對應用程式給的 hash 簽章」。
「登入簽章不能挪作他用」目前只靠錢包端限制。
合約層有兩個缺口：

- **跨帳戶重放**：同一把 Passkey 可能同時是兩個帳戶的裝置金鑰。
  對不綁定帳戶的 hash（例如純文字訊息）簽的章，可以拿到另一個帳戶上使用。
- **裝置金鑰簽代幣授權**：錢包被誘騙時，裝置金鑰（DAILY）可以簽下 Permit／Permit2，繞過權限矩陣與額度。

## 2. 做法

### 2.1 ERC-7739 重雜湊

第二代 KeyringValidator（`KeyringValidator2`）的 ERC-1271 驗證一律經過 ERC-7739。

帳戶的 EIP-712 domain：

```
EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)
name = "CafecaAccount", version = "1", verifyingContract = 帳戶地址, salt = 0
```

| 情境 | 金鑰實際簽的 hash |
| --- | --- |
| PersonalSign：`signMessage`、伺服器挑戰 | `keccak256("\x19\x01" ‖ 帳戶 domainSeparator ‖ keccak256(abi.encode(keccak256("PersonalSign(bytes prefixed)"), hash)))` |
| TypedDataSign：`signTypedData`、登入 SignIn | `keccak256("\x19\x01" ‖ appDomainSeparator ‖ keccak256(abi.encode(typehash, contents, keccak256(name), keccak256(version), chainId, 帳戶, salt)))` |

TypedDataSign 的細節：

- `typehash = keccak256("TypedDataSign(" ‖ contentsName ‖ " contents,string name,string version,uint256 chainId,address verifyingContract,bytes32 salt)" ‖ contentsType)`
- 合約會檢查 `keccak256("\x19\x01" ‖ appDomainSeparator ‖ contents) == hash`。

ERC-1271 簽章 = `keyring2 (20 bytes) ‖ abi.encode(Sig7739)`：

```
Sig7739 = (bytes32 keyId, WebAuthnSig sig, bytes32 appDomainSeparator, bytes32 contents, string contentsDescription)
```

- `appDomainSeparator = 0` 表示 PersonalSign。
- `contentsDescription` 的隱含模式就是 `contentsType`（錢包一律使用）。明確模式是 `contentsType ‖ contentsName`。

驗證網站不用改：仍然呼叫 `account.isValidSignature(hash, signature)`，`hash` 與以前相同。
只有自行解析簽章 bytes 的人需要依上面的版面更新（README 第 5 節）。

### 2.2 Permit 限制

`contentsName` 以 `Permit` 開頭時，只有實體卡（MASTER）可以簽，裝置金鑰一律無效。
這涵蓋 ERC-2612 的 `Permit`，以及 Permit2 的 `PermitSingle`、`PermitBatch`、`PermitTransferFrom`、`PermitWitnessTransferFrom` 等。

CAFECA 伺服器自己的驗證（登入、條款同意、資料調閱同意、裝置變更）對 Permit 類結構一律拒絕。

### 2.3 合約

| 合約 | 檔案 | 說明 |
| --- | --- | --- |
| `Erc7739Hasher` | `contracts/src/lib/Erc7739Lib.sol` | 無狀態、無管理者的重雜湊與 WebAuthn 驗證；拆成獨立合約是為了讓 KeyringValidator2 符合 24 KB 上限 |
| `KeyringValidator2` | `contracts/src/modules/KeyringValidator2.sol` | 第一代的權限矩陣、金鑰等級、額度全部保留，另加 ERC-7739、Permit 限制與遷移 |
| `RecoveryValidator`（第二代實例） | 同第一代原始碼 | 只是建構子改指向 KeyringValidator2 |
| `IdentityAccountFactory`（第三版實例） | 同第一代原始碼 | 改裝 KeyringValidator2 與第二代 RecoveryValidator |

第一代的合約原始碼不動，以免改變已部署合約的對照與 legacy 重建。

`KeyringValidator2` 執行階段約 24,572 bytes（上限 24,576）。之後再改它，請先確認 `forge build --sizes`。

### 2.4 為什麼現有身分要「遷移」

- 身分帳戶是不可升級的 clone。
- 第一代 KeyringValidator 不能卸載（`onUninstall` 一律 revert），只要裡面還有一把有效金鑰，第一代的簽章路徑就會通過。

所以遷移做三件事：

1. 安裝 KeyringValidator2：從第一代複製金鑰、額度與當日用量。
2. 在第一代只留下一把「封存金鑰」。它的座標由雜湊決定，沒有人知道私鑰：`x = keccak256("CAFECA KeyringValidator v1 burn key")`，取偶數 y。
3. 第一代的平臺備援金鑰由平臺根金鑰撤銷（`rotateGuardian → 0`），改裝在第二代。

身分地址不變。新身分直接用第三版工廠建立（身分種類 `v3`），不需要遷移。

## 3. 部署前檢查

```bash
cd contracts
forge build --sizes      # KeyringValidator2 必須 < 24,576 bytes
forge test               # 138 項，含 test/Erc7739.t.sol 13 項
cd ../app
npm test                 # 34 項，含 server/erc7739.test.ts（鏈下計算與合約一致）
npx tsc --noEmit && npx eslint
```

ABI 與部署用 bytecode 已經更新：`app/scripts/artifacts/KeyringValidator2.json`、`Erc7739Hasher.json`、`src/lib/contracts/abis.ts`。

之後重新執行 `node scripts/sync-abis.mjs` 時，要用 `git status` 確認只有預期的檔案改變。
編譯環境不同時，`CafecaAnchor`、`CafecaCreate3Factory`、`CafecaPaymaster` 的 bytecode 也可能跟著變；這三個要用 `git checkout` 還原，不要提交。

**建議先請合約稽核看過 `KeyringValidator2.sol` 與 `Erc7739Lib.sol` 再上正式環境。**

## 4. 部署步驟

每個環境各做一次，先 staging、確認後再 production。

1. **確認部署錢包有 nanite。**
   這次只部署 4 個合約，不需要 paymaster 押金。

2. **增量部署**（在 `app/`）：

   ```bash
   CAFECA_ENV=staging npm run deploy -- --erc7739
   ```

   - 指令會從鏈上的第一代合約讀出建構子參數：通道合約、DeviceDirectory、卡片發行者登記、額度管理者（limitAdmin）、備援金鑰根授權（authority）、工廠的預設額度與帳戶實作。新合約與第一代完全一致。
   - 有 CafecaCreate3Factory 時以 CREATE3 部署（標籤 `Erc7739Hasher`、`KeyringValidator2`、`RecoveryValidator2`、`IdentityAccountFactory3`），各鏈地址相同。
   - 部署檔會自動更新。既有的合約位址依序從這三個地方讀取：`--from <檔案>`、環境變數 `CAFECA_DEPLOYMENT`、`deployments/<network>.<env>.json`。
   - 部署檔缺欄位、`deployed: false`（例如只部署過存證合約或代幣），或檔案不存在時，會用這個環境部署者的 CREATE3 預測地址，找出鏈上實際已部署的合約補上；索引起點 `startBlock` 也會從鏈上找。
   - 找不到身分合約時，會列出每個來源的原因。最常見的原因是用了別的環境的部署金鑰。
   - 完成後寫入 `erc7739Hasher`、`keyring2`、`recovery2`、`factory3`，並印出新的 `CAFECA_DEPLOYMENT=…`。
   - 已部署過時，再執行只會更新部署檔、印出設定。確定要重新部署才加 `--force`；不要在已有使用者後重新部署，否則已經用舊 keyring2 的身分會失去對照。
   - `--factory`、`--identity`、`--entity`、`--anchor` 也改用同樣的方式讀取並更新部署檔。

3. **更新環境變數**：把印出的 `CAFECA_DEPLOYMENT` 設到該環境的 Caloud App env，然後重新部署或重新啟動 App。
   本機開發只要重新啟動 `npm run dev`。

4. **確認**：

   - 建立一個新身分，`/api/identity/me` 的 `factoryKind` 應為 `v3`。
   - 用它登入一個以 SDK 驗證的網站（例如 `npm run demo:signin`），驗證應通過。
   - 在後台的事件索引應看到 `keyring2` 的 `KeyAdded`。
   - 用一個測試用的第一代身分走完第 5 節的升級（staging 可以用 anvil 或測試鏈的 `evm_increaseTime` 略過 72 小時）。
   - 升級後確認：第一代 `keysOf` 只剩封存金鑰（與卡片）；登入、條款同意、資料調閱同意都正常；`legacySealed(account) = true`。

### 回復方式

- 停止建立 v3 身分：從 `CAFECA_DEPLOYMENT` 移除 `factory3` 後重新啟動。之後的新身分回到第一代工廠。
- **`keyring2` 與 `recovery2` 不可移除**：已建立的 v3 身分和已升級的身分都依賴它們。
- 鏈上的 keyring2 無法撤回；已遷移的身分無法回到第一代，這是設計上的保證。

## 4b. 正式環境部署

staging 已依第 4 節確認無誤、合約稽核完成後才做。整個過程**不影響現有會員**：身分地址、金鑰、額度都不變。部署後新身分直接使用新版，既有會員要自己在「安全」頁升級。

### 4b.1 部署前

1. **合約與 staging 一致**：正式環境用的程式版本與 staging 驗證時相同（同一個 commit）。`app/scripts/artifacts/KeyringValidator2.json`、`Erc7739Hasher.json` 不要在兩次部署之間重新產生。
2. **確認部署金鑰**：正式環境的部署者就是完整部署時用的那把金鑰。
   - cafeca.io 伺服器：`app/.env.local` 的 `DEPLOYER_PRIVATE_KEY`（`deploy:server` 預設就用它）。
   - 其他機器：`app/.env.deploy.production`。
   - CREATE3 的地址由部署者決定，用錯金鑰會找不到既有合約，腳本會停下並說明原因。
3. **餘額**：部署者需要少量 nanite（4 個合約）。腳本開始部署前會估算手續費；不夠時，從 `app/` 下其他金鑰檔裡有餘額的部署錢包轉入差額。都沒有時會停下，並說明要轉多少到哪個地址。增量部署必須沿用同一個部署者，不能換金鑰。
4. **備份**：
   - `deployments/borgchain.production.json`。
   - 金鑰檔。
   - 目前正式 App 的 `CAFECA_DEPLOYMENT`（Caloud App env 或伺服器環境變數）。
5. **公告**（建議）：「安全」頁會出現「安全性升級」。可以先準備客服說明：升級要等 72 小時，有實體卡的人需要用卡片確認。

### 4b.2 部署

**A. cafeca.io 伺服器（`deploy:server`）**

```bash
cd app
git pull
DEPLOY_ERC7739=1 PUBLIC_ORIGIN=https://cafeca.io npm run deploy:server
```

`deploy:server` 會依序：

1. 更新程式、安裝套件。
2. 執行 `npm run deploy -- --erc7739`（`CAFECA_ENV=production`、金鑰 `.env.local`）。
3. 更新 `deployments/borgchain.production.json`。
4. 重新建置（`npm run build`）並重新啟動。

沒有加 `DEPLOY_ERC7739=1` 時只會提示、不會部署。已經部署過時會略過這一步。

**B. 只部署合約（其他機器，或正式 App 跑在 Caloud）**

```bash
cd app
CAFECA_ENV=production npm run deploy -- --erc7739
```

- 金鑰檔是 `.env.deploy.production`；也可以用 `CAFECA_ENV_FILE=.env.local` 指定。
- 部署檔會自動補齊並寫回。
- 最後印出 `CAFECA_DEPLOYMENT=…`。把這一行設到正式 App 的 env（Caloud App 設定，或伺服器的環境變數），然後重新部署或重新啟動 App。
- 若正式 App 讀的是環境變數 `CAFECA_DEPLOYMENT`，**一定要更新它**。只更新檔案的話，App 還是沿用舊設定（不會壞，只是新功能不生效）。

中途失敗（網路、gas）時直接重跑同一個指令：已部署的合約會沿用，不會重複部署。

### 4b.3 部署後確認（約 15 分鐘）

1. **合約**：`/.well-known/cafeca-configuration` 的合約位址不變（新合約不需要公布）。在區塊鏈瀏覽器確認 4 個合約已驗證或已部署：
   - `erc7739Hasher`
   - `keyring2`
   - `recovery2`
   - `factory3`
2. **新身分**：用一支測試手機建立新身分，`/api/identity/me` 的 `factoryKind` 是 `v3`。接著確認：
   - 登入一個以 SDK 驗證的網站。
   - 同意條款。
   - 查看資料調閱同意。
   - 新增、移除一台裝置。
3. **既有身分**：用既有的內部測試身分登入、同意條款、轉帳，確認都正常（這時還是第一代）。
4. **升級**：用內部測試身分按「開始升級」，72 小時後完成第 2、3 步（有卡、有 KYC 的身分也各走一次第 4、5 步）。升級後確認：
   - 登入、同意、轉帳都正常。
   - 鏈上第一代 `keysOf` 只剩封存金鑰。
   - `keyring2.legacySealed(account)` 為 true。
5. **後台**：調整一個 v3 身分的額度，確認寫到 keyring2（`LimitsSetByAdmin` 事件出自 keyring2）。
6. **紀錄**：伺服器 log 沒有 `[key-sync] 同步失敗`。

### 4b.4 出問題時

| 狀況 | 處理 |
| --- | --- |
| 新身分建立或登入失敗 | 從正式 App 的 `CAFECA_DEPLOYMENT` 移除 `factory3` 後重新啟動：新身分回到第一代工廠。已建立的 v3 身分仍可使用（保留 `keyring2`、`recovery2`） |
| 升級中的會員卡在某一步 | 升級畫面會依鏈上狀態顯示下一步，重整頁面即可繼續；完成安裝前，任何一台裝置都可以在升級區塊「取消升級」 |
| 需要整個停用新版 | 無法撤回：v3 身分與已升級的身分都依賴 `keyring2`、`recovery2`，**不要移除這兩個欄位**，也不要用 `--force` 重新部署 |

## 5. 使用者升級流程（「安全」頁 › 安全性升級）

| 步驟 | 送出的操作 | 驗證模組 | 需要 |
| --- | --- | --- | --- |
| 1. 開始升級 | `keyring.schedule(MODULE, installModule(recovery2))` 與 `keyring.schedule(MODULE, installModule(keyring2, abi.encode(tokens)))`（同一筆） | 第一代 | 裝置金鑰；主金鑰模式需實體卡 |
| 等待 72 小時 | 任何一台裝置的升級區塊都看得到，不是本人操作可按「取消升級」（`keyring.cancel` 兩個排程） | 第一代 | 裝置金鑰 |
| 2. 完成安裝 | `installModule(recovery2)`、`installModule(keyring2, …)` | 第一代 | 同上 |
| 3. 停用舊模組 | `keyring.addDailyKey(封存金鑰)` ＋ 每把裝置金鑰 `keyring.removeKey` | keyring2 | 裝置金鑰 |
| 4. 移除舊模組的卡片（有卡時） | `keyring.removeKey(卡片)` | keyring2 | 該張卡片本身 |
| 5. 移動備援金鑰（有 KYC 時） | 伺服器撤銷第一代的備援金鑰；使用者送 `recovery2.setGuardian` | keyring2 | 裝置金鑰 |

- `tokens` 只有原生幣 BOLT（`address(0)`；額度只以 BOLT 計價），額度與當日用量從第一代讀取，使用者無法自訂。
- 安裝 keyring2 之後、封存之前，keyring2 只接受第 3 步的操作，畫面會提示盡快完成。
- 伺服器偵測到 keyring2 已安裝（鏈上 `accountState` 或索引到 `Migrated` 事件）後，在身分紀錄寫入 `keyring2At`。之後只接受 keyring2 格式的簽章，鏈不可用時也一樣。

## 6. 對其他部分的影響

| 項目 | 變更 |
| --- | --- |
| 驗證網站（SDK、自行驗證） | 不需修改；仍呼叫 `isValidSignature(hash, signature)`。自行解析簽章 bytes 的人要支援 `Sig7739` 版面 |
| 錢包簽章 | `lib/keyring.ts` 的 `sign1271`：依身分使用的 keyring 決定格式；登入與 `signTypedData` 走 TypedDataSign，其餘走 PersonalSign |
| 伺服器驗證 | `server/passkey-auth/account-signature.ts`：依 `keyringFor(account)` 要求對應格式 |
| UserOperation | 格式不變；nonce 的 validator 改為身分目前的 keyring（`keyringOf`） |
| 額度管理 | 後台調整額度時自動送到身分目前的 keyring（`setLimitsFor`）；兩代的 limitAdmin 相同 |
| 事件索引、金鑰目錄 | 同時索引 keyring2 與 recovery2；已升級身分在第一代的事件（封存）會被忽略 |
| KYC 恢復 | 平臺備援金鑰的安裝、恢復與爭議流程改用身分對應的 RecoveryValidator |
| 法人帳戶 | MemberValidator 呼叫成員身分的 `isValidSignature(entityHash)`；成員升級後由 PersonalSign 包裝，不需改法人合約 |

## 7. 已知限制

- 帳戶合約本身沒有 `eip712Domain()`，所以無法以 `isValidSignature(0x7739…7739, "")` 偵測 ERC-7739 支援。帳戶 domain 固定為第 2.1 節的值。
- 有實體卡的身分，在卡片自己從第一代移除之前，卡片在第一代仍能簽章（卡片本來就是最高等級的金鑰，風險可接受）。
- 第 2 步到第 3 步之間，兩代模組都有效；畫面只允許做第 3 步，並提醒盡快完成。
- 錢包合約還沒部署的第一代身分（第一次交易時才部署），要先部署才能升級。
