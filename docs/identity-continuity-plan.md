# 身分延續計畫：同一把 FIDO2 金鑰在換鏈後維持同一個身分

已確認（2026-12-07）｜相關：`docs/borgchain-caloud-plan.md`（ADR-12 區塊鏈只承載證明、ADR-14 鏈可替換）

## 1. 問題

v0.x 的「身分」就是鏈上合約帳戶的地址：

```text
身分地址 = CREATE2(工廠地址, salt = keccak256(qx, qy), 帳戶實作)
```

地址同時取決於**公鑰**和**這條鏈上的工廠與實作地址**。換到 BorgChain 後工廠換了，同一把金鑰算出不同地址；而代稱、實名結果、條款同意、資料調閱、聊天、票券都以這個地址為 key，所以看起來像是另一個人。

## 2. 原則

1. **身分 ID 與鏈無關**：身分以資料庫中的 `identityId` 表示，由金鑰決定、不由任何鏈上合約決定。
2. **金鑰登記在資料庫**：哪幾把 FIDO2 金鑰屬於哪個身分，以資料庫為唯一真實來源（新增、移除、恢復都在鏈下完成並簽章留證）；鏈上 Keyring 只是錢包合約的鏡像。
3. **鏈上帳戶是身分的屬性**：每條鏈一個錢包地址（`identity_wallets[chainId]`），換鏈時為同一個身分在新鏈部署錢包即可。
4. **登入、Sign in with CAFECA、實名憑證都以 `identityId` 為主體**，換鏈不影響。

## 3. 身分 ID

| 使用者 | identityId | 理由 |
|---|---|---|
| 既有（Boltchain 時期）使用者 | 沿用原本的 Boltchain 身分地址 | 現有資料（代稱、KYC、同意紀錄…）都以此為 key，不必改資料 |
| 新使用者 | `keccak256(abi.encode("CAFECA_IDENTITY_V1", qx, qy))` 取後 20 bytes（第一把金鑰＝根金鑰） | 由金鑰決定、與鏈無關；同一把金鑰永遠得到同一個 ID |

ID 一旦建立就不再改變；之後新增、移除、恢復金鑰都不影響 ID。

## 4. 資料模型

| 表（原型為 store.json 欄位） | 欄位 | 說明 |
|---|---|---|
| `identities` | id、rootKeyId、createdAt、status | 身分 |
| `identity_keys` | identityId、keyId、qx、qy、rpIdHash、class（DAILY／MASTER）、label、addedAt、addedBy、revokedAt | 取代目前以鏈上帳戶為 key 的 `keyDirectory` |
| `identity_wallets` | identityId、chainId、address、deployedAt | 每條鏈的錢包地址 |
| `identity_key_events` | identityId、action、keyId、signedBy、signature、at | 金鑰變更紀錄；雜湊納入每小時「資料證明」批次上鏈（只上雜湊） |

既有以地址為 key 的資料（`profiles`、`handles`、`kyc`、`termsConsents`、`disclosures`、`entities`、`tickets`、聊天）改為以 `identityId` 為 key。既有使用者的 identityId 就是原地址，所以**不需要搬資料**；新使用者的錢包地址與 identityId 不同，程式一律用 identityId。

## 5. 流程

**登入**（已不讀鏈）：Passkey 簽章 → 還原公鑰（必要時再簽一次）→ `identity_keys` 找到 identityId → 建立 session（session 存 identityId）。

**建立身分**：Passkey → 計算 identityId → 寫入 `identities`、`identity_keys` → 錢包合約在第一次需要用到資產時才部署（或背景部署），地址寫入 `identity_wallets`。

**新增／移除裝置**：既有裝置的 Passkey 簽署變更訊息 → 伺服器鏈下驗證並寫入 `identity_keys`、`identity_key_events` → 背景把變更同步到該身分在各鏈的錢包（Keyring 的 addDailyKey／removeKey）；鏈不可用時只延後同步，登入照常。

**換鏈**：新鏈部署合約 → 每個身分第一次用到資產時，在新鏈部署錢包並安裝 `identity_keys` 中所有有效金鑰 → 寫入 `identity_wallets[新鏈]`。身分、代稱、實名、同意紀錄完全不動。

**恢復**（裝置全遺失）：以實名重新驗證或平台備援金鑰，在資料庫為同一個 identityId 加入新裝置金鑰；鏈上錢包隨後同步。

## 6. 讓錢包地址也跨鏈不變（選用，建議趁現在做）

錢包地址取決於工廠與實作地址。若各鏈的合約都用 **CREATE2 確定性部署**（固定 salt、經同一個確定性部署合約），每條鏈上的工廠地址相同，同一把根金鑰在每條鏈得到**同一個錢包地址**：

- 需要所有建構子參數也一致（keyring、recovery 等也要確定性部署），並在 BorgChain 上先放一個確定性部署合約（例如 `0x4e59b44847b379578588920ca78fbf26c0b4956c`）。
- **目前 BorgChain 上還沒有任何身分（KeyAdded 0 筆）**，現在改成確定性部署不影響任何人；之後再換鏈時錢包地址就不會變。
- Boltchain 的合約不是確定性部署，所以既有使用者在 BorgChain 的錢包地址仍會不同；這不影響身分（身分是 identityId）。

## 7. 既有 Boltchain 使用者的對應（不需要 Boltchain 節點）

- **根金鑰**：舊身分地址可以在鏈下算出：`Clones.predictDeterministicAddress(舊帳戶實作, keccak256(abi.encode(qx, qy)), 舊工廠)`；舊工廠 `0x134d10Be…96dB`、舊實作 `0xf836cc4B…E6eb` 都在 `boltchain-testnet.json`。使用者以這把 Passkey 登入時，伺服器還原公鑰 → 算出舊地址 → 資料庫有這個身分的資料（代稱、KYC 等）就直接對應，identityId＝舊地址。
- **後來加入的裝置**（QR 配對、恢復）：從 `store.pairings`（含 qx、qy、address）與 Boltchain 事件索引的封存（若有）匯入 `identity_keys`；都沒有時，請使用者先用原本建立身分的裝置登入，再重新加入其他裝置。
- 既有使用者在 BorgChain 第一次用到資產時部署新錢包；舊錢包裡的測試網資產不搬。

## 8. 安全

- 金鑰變更一律需要該身分**現有有效金鑰**的 WebAuthn 簽章（鏈下驗證，規則與合約相同）；MASTER（實體卡）金鑰的限制沿用權限矩陣。
- 變更紀錄 hash-chained 寫入稽核紀錄，並以資料證明批次上鏈（只上雜湊）；任何事後竄改都驗得出來。
- 鏈上錢包仍由鏈上 Keyring 控制資產；資料庫與鏈上金鑰不一致時，以資料庫為準並由背景同步修正，同步完成前資產操作以鏈上為準（資產安全不降級）。

## 9. 工作項目與時程

| 階段 | 內容 | 預估 |
|---|---|---|
| 1 | 資料模型（identities、identity_keys、identity_wallets、identity_key_events）；登入與 session 改用 identityId；既有資料以舊地址為 identityId 對應 | 1 週 |
| 2 | 既有使用者對應：鏈下計算舊地址、匯入 pairings；「沿用原 Passkey」改為回到原身分 | 3～5 天 |
| 3 | 金鑰新增／移除／恢復改為鏈下為主、背景同步到各鏈錢包 | 1～1.5 週 |
| 4 | 錢包延遲部署（第一次用到資產時）與 `identity_wallets` | 3～5 天 |
| 5 | （選用）BorgChain 合約改為確定性部署 | 2～3 天 |
| 6 | 換鏈演練：兩條本機 Anvil，同一把 Passkey 換鏈後登入得到同一個 identityId、代稱、實名等級 | 2 天 |

## 10. 驗收

- 同一把 FIDO2 金鑰：Boltchain 時期建立 → 切到 BorgChain → 登入得到同一個 identityId，代稱與實名等級還在。
- 換鏈演練（Anvil A → B）：登入、Sign in with CAFECA 的 `sub`、KYC Credential 主體都不變。
- 區塊鏈不可用時：登入、新增裝置（資料庫部分）照常，鏈上同步延後。

## 11. 已確認的決定（2026-12-07）

1. 新使用者的 identityId：由根金鑰推導的 20 bytes。
2. 趁 BorgChain 尚無身分時改為確定性部署（第 6 節）。
3. 既有使用者的代稱、實名結果、同意紀錄全部沿用（identityId＝原 Boltchain 地址）。

## 12. 進度

- **第 6 節確定性部署：已完成**（`contracts/src/deploy/CafecaCreate3Factory.sol`、`npm run deploy -- --create3-factory`）。
  - 以 CREATE3 部署：地址只由（部署者、合約名稱）決定，與建構子參數、鏈無關；KeyringValidator 與 RecoveryValidator 的互相引用以預測地址解決。
  - `CafecaPaymaster` 建構子新增 `owner_`（CREATE3 時 msg.sender 是部署代理）。
  - 驗證：合約測試全數通過（含新增 5 項）；兩條本機鏈（31337、31338）各自完整部署，所有合約地址相同，同一把金鑰的錢包地址相同，paymaster 擁有者正確。
  - 專用金鑰 `.env.create3`：每條新鏈只用它送第一筆交易，必須備份。
- **第 2 階段（既有使用者回到原地址）：已完成第一版**（`npm run legacy:replay`、`deployments/legacy-identities.json`、`src/server/passkey-auth/legacy.ts`）。
  - cafeca.io 正式站在 Boltchain 時期的錢包合約由 `0x6594…` 部署：帳戶實作 `0x3114…d08D`（nonce 139）、工廠 `0x9ddc…813D`（nonce 147）。舊部署者在新鏈依序推進 nonce 後部署，得到完全相同的地址；工廠改接本鏈的 KeyringValidator、RecoveryValidator、EntryPoint。（git 共用部署檔的 `0xd30B…` 那組是開發用，正式站沒有使用，曾誤重建，留作紀錄。）
  - 金鑰目錄綁定目前的 KeyringValidator：換鏈或重新部署後舊目錄自動失效，避免登入被帶到舊部署上的帳戶。
  - **2026-12-07 已恢復 `0x64fdac51…7418`**：BorgChain 上為 `0x3114…` 的 clone，EntryPoint 與 KeyringValidator 為本鏈新合約，原根金鑰（keyId `0xe985…ae16`）有效。
  - 同一把根金鑰登入時，伺服器在鏈下算出舊地址，頁面提供「恢復原本的身分」，以舊工廠在本鏈建立帳戶，地址與 Boltchain 時期相同。
  - 驗證：本機鏈上重建後，舊工廠 `getAddress` 與鏈下公式一致，建立的帳戶使用本鏈的 EntryPoint 與 KeyringValidator，根金鑰有效。
  - 後來加入的裝置：先用根金鑰裝置恢復，再以既有的新增裝置流程加回。
- **第 1 階段（身分登記，資料庫為準）：已完成並上線**（`src/server/passkey-auth/identities.ts`、`/api/identity/register`、`/api/identity/me`；2026-12-07 正式站確認運作正常）。
  - identityId＝由根金鑰推導的錢包地址（確定性工廠或重建的舊工廠），所以不需要另一套 ID 與錢包地址的對照；既有身分（含 `0x64fd…`）由鏈上事件自動補登。
  - 建立身分改為先在資料庫登記（Passkey 簽章證明持有金鑰），立即建立 session；登入與簽章驗證先查身分登記，再查鏈上同步的目錄。
- **第 4 階段（錢包延遲部署）：已完成並上線**：建立身分時能部署就部署，失敗不影響身分；之後第一次送出鏈上操作時，`submitOp` 發現錢包未部署會自動附上 initCode（工廠與根金鑰由 `/api/identity/me` 取得）。限制：第一次部署須由根金鑰裝置簽署。
- **第 3 階段（裝置新增／移除以資料庫為準）：已完成第一版**。
  - 同意訊息 `src/lib/key-change.ts`：身分、動作、裝置 keyId、有效期限（5 分鐘），由現有裝置 Passkey 以 EIP-191 簽署（與條款同意相同簽法）。
  - `POST /api/identity/keys`：鏈下驗證簽章（`verifyAccountSignature`）→ 防重放（`usedKeyChanges`）→ 更新 `identityKeys` → 稽核 `identity.key.add|remove`。
  - 權限與鏈上一致或更嚴格：只能增刪裝置金鑰（DAILY）；身分持有實體卡（MASTER，資料庫或鏈上鏡像任一）時只走鏈上流程；至少保留一把；不能用要被移除的金鑰同意移除自己。
  - 移除立即生效：`revokedBy: "user"` 的金鑰即使鏈上還在，登入（`accountsForKey`）與簽章驗證（`verifyAccountSignature`）都拒絕；鏈上同步不會把它復原。
  - 錢包合約同步：同意後前端接著送出 `addDailyKey`／`removeKey`；區塊鏈異常時保留為「錢包合約待同步」，在安全頁按「同步到錢包」／「從錢包移除」補送（由使用者簽署，不由伺服器代簽）。
  - 安全頁以 `/api/identity/me`（資料庫＋鏈上鏡像的 `onChain`、`pendingRemoval`）顯示裝置；讀不到錢包合約時仍可管理裝置。
  - 裝置配對（QR）：既有裝置同意後資料庫立即生效，`/api/link/complete` 先查資料庫，新裝置不必等區塊鏈即可完成登入。
  - 恢復：實體卡恢復與平台備援恢復（時間鎖）維持鏈上流程；完成後由金鑰同步（key-sync）把新金鑰寫入、舊金鑰標記 `revokedBy: "chain"`。
  - 簡化：原規劃「使用者預簽的同步交易存入上鏈佇列，鏈恢復後自動送出」改為安全頁手動補送（UserOp 需要當下的 nonce 與費用，預簽容易失效）。
