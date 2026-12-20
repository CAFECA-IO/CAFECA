# 鏈重置後重新部署

BorgChain 可能被重置：chain ID 不變（28222），但所有區塊、合約與餘額都消失，創世區塊也換成新的。
CAFECA 的合約以 CREATE3 確定性部署，重新部署後**地址和重置前完全相同**，所以只看 chain ID 或合約地址分不出新舊。
CAFECA 以**創世區塊雜湊**區分。

資料庫是唯一真實來源，鏈上狀態只是見證。重新部署之後，新合約是空的，需要處理的項目如下：

| 項目 | 重置後的問題 | 處理方式 |
| --- | --- | --- |
| 金鑰目錄 | 舊版只比對 keyring 地址。地址相同，所以會沿用舊鏈的目錄，同步進度也停在比新鏈還高的區塊 | **自動**：目錄以部署識別區分，識別不同就清空、從 startBlock 重新同步 |
| 恢復處理（identity-sync） | 同步進度停在舊鏈的區塊 | **自動**：與金鑰目錄相同 |
| 事件索引 | 部署識別包含創世區塊 | **自動重建** |
| 存證（CafecaAnchor） | 新合約要從第 1 筆開始，本機歷史卻已經到第 n 筆，後續全部 `SeqIdMismatch` | **自動**：背景工作在新合約上 `checkpoint` 接續第 n 筆，再照常上鏈。也可以在後台手動執行 |
| 錢包合約 | 新鏈上沒有任何身分的錢包合約。第三方網站以 `isValidSignature`（ERC-1271）驗證登入，所以一定驗不過，網站只會顯示「無法驗證這次登入」 | **自動＋手動**：錢包簽署第三方登入前，若錢包合約不存在，會先請平台部署（`/api/identity/deploy`）。也可以在後台按「部署」一次重新部署所有已登記的身分 |
| 實名證明（IdentityRegistry／AttestationRegistry） | 新合約是空的，所有人變成 L0 | **手動**：依資料庫的核准結果重新簽發，在後台 `/admin/chain` 或執行 `npm run chain:recover -- reattest` |
| 共同帳戶（CafecaSharedAccount） | 新鏈上沒有任何共同帳戶 | 以資料庫保存的成員、門檻與 salt 呼叫工廠 `create` 重建：地址與重置前相同（實作與工廠以 CREATE3 部署）。BOLT 餘額、nonce、快速通道登記都歸零，快速通道要再經門檻核准登記一次 |
| Borg 發行者 | 協定合約的 `isIssuer` 也被清掉 | 請 Borg 平臺重新執行 `setIssuer` |

部署識別（`deploymentTag`）由 chainId、startBlock、創世區塊、keyring 組成。
`npm run deploy` 會把創世區塊寫進部署檔（`genesisHash`）。

## 防護

- **部署檔是舊的**：`CAFECA_DEPLOYMENT` 仍指向重置前的鏈時，伺服器會發現創世區塊不符，並暫停以下工作：
  - 索引
  - 金鑰目錄同步
  - 恢復處理
  - 上鏈

  暫停期間，登入照常，上鏈改為排隊等待。暫停是為了避免把新鏈的空狀態當成「金鑰已移除」。舊部署檔沒有 `genesisHash`，無法比對；這時改看鏈高，鏈高比已索引的區塊低很多時，就判定鏈已重置。
- **部署腳本**：
  - 部署檔屬於重置前的鏈時，增量部署（例如 `--erc7739`）會拒絕寫入。
  - 完整部署不沿用舊鏈的 `cafecaAnchor`／`multisig`。
  - `--cafeca-anchor` 遇到部署檔裡的舊位址在鏈上沒有合約時，視為沒有部署過。

## 步驟

在部署機器的 `app/` 目錄執行，以 production 為例：

```bash
export CAFECA_NETWORK=borgchain CAFECA_ENV=production

# 1. 重新部署（與第一次部署相同）
npm run deploy -- --create3-factory
npm run deploy
npm run deploy -- --erc7739
npm run deploy -- --cafeca-anchor
npm run legacy:replay          # Boltchain 時期的身分
```

部署完成後依序處理：

1. 在 [管理後台設定合約地址](caloud.md#管理後台設定合約地址)（`/admin/contracts`）匯入最後的部署檔或 `CAFECA_DEPLOYMENT=…` 整行，確認 `genesisHash` 屬於新鏈並套用。等待新版生效，金鑰目錄、恢復處理與索引會自動從頭同步。新的 CafecaAnchor 會在背景工作的下一輪自動接續存證歷史（約 1 分鐘）。
2. **進入後台**：以管理者身分開啟 `/admin/chain`（鏈重置復原）。
3. **確認狀態**：
   - 「部署與鏈」應顯示創世區塊相符。
   - 存證序列應為「正常」。若顯示「需要接續」，按「接續」。
4. **部署錢包合約**：在「錢包合約」區塊按「部署」，每個身分 1 筆交易，由營運錢包支付。
   - 平台代為部署時，鏈上只會有**根金鑰**。用其他裝置登入第三方網站的使用者，需要先在「安全」頁把那台裝置「同步到鏈上」。
   - 在舊鏈完成過安全升級（keyring2）的第一代身分，需要重新完成安全升級。
   - 根金鑰已被使用者移除的身分不會代為部署，因為部署會把已移除的金鑰重新裝回鏈上。
5. **重新簽發**：確認「實名證明」的待簽發清單後，按「重新簽發」。
   - 營運錢包需要 nanite：每個自然人 2 筆交易（v1＋v2），每個法人 1 筆。
   - 可以重跑，已簽發的會略過。
6. **列入不簽發的帳戶**：使用者需要到 `/kyc` 重新驗證，畫面上會列出原因。

如果資料（`data/`）在部署機器本機，也可以用指令代替步驟 2～4：

```bash
npm run chain:recover -- plan           # 預覽，不送交易
npm run chain:recover -- checkpoint     # 只在背景工作沒有自動接續時需要
npm run chain:recover -- redeploy       # 重新部署已登記身分的錢包合約，可加 --limit 50 分批
npm run chain:recover -- reattest       # 可加 --limit 20 分批
```

## 第三方登入的錢包合約檢查

錢包簽署第三方登入時（`signin-approve.tsx`）依序處理：

1. **部署錢包合約**：以個人身分登入、錢包合約還不存在時，先請平台部署（`POST /api/identity/deploy`）。工廠不需要使用者簽章，所以使用者不必多簽一次。
2. **簽署**：照常簽署登入訊息。
3. **送出前自行驗證**：以網站相同的方式呼叫 `isValidSignature` 驗一次。驗不過時不送出，並說明原因：
   - 錢包合約尚未部署
   - 這台裝置的金鑰還沒同步到鏈上
   - 錢包需要重新完成安全升級
   - 公司帳戶的成員身分無法在鏈上驗證

## 重新簽發的規則

重新簽發只重現原本的狀態，不放寬任何條件。

**自然人**

- 等級：與資料庫相同。
- 依據：最新一筆核准案件，claimsRoot 由該案件重算。
- 到期日：核准時間加 365 天，與原本簽發時相同。
- 以下情況不簽發：
  - 標記需要重新驗證（`reverify`）
  - 已過期
  - 恢復後被暫停、尚未重新驗證
  - 原型期放行（`decidedBy = prototype`），且目前簽章者是 PRODUCTION 類別。與切換正式簽章者時的規則相同。

**法人**

- 條件：核准且已簽發。
- 到期日：核准時間加 365 天。
- 監控狀態為暫停或撤銷時不簽發。

**已有證明**：新鏈上已有證明（狀態不是 NONE）的帳戶一律略過。

## 存證接續

header 鏈在鏈下決定，與鏈無關（`server/anchor/header.ts`），所以重置前已上鏈的第 1～n 筆仍是有效歷史。

**接續方式**：新合約上呼叫一次 `checkpoint(seqType, n, 第 n 筆 headerHash, historyRoot, meta)`。

- historyRoot 是第 1～n 筆 headerHash 的 Merkle root（兩兩排序後 keccak256）。
- 接續前會逐筆重算 headerHash，確認本機歷史連續且未被改動。驗證不過時不接續，並在後台顯示「需人工確認」。
- 合約只允許在序列尚未開始時 checkpoint，所以重複執行不會改寫已開始的序列。
- 不想自動接續時，設定 `ANCHOR_AUTO_CHECKPOINT=off`。

**紀錄**：

- 接續紀錄保存在 `anchorCheckpoints`。
- 之後的上鏈紀錄會記下合約地址與部署識別。

## 演練

在本機 Anvil 上演練過以下流程：

1. 鏈 A：部署、簽發 L2、上鏈第 1～3 筆。
2. 重置成鏈 B：chainId 相同，創世區塊不同。
3. 舊部署檔階段：索引與上鏈暫停，第 4 筆排隊。
4. 重新部署：合約地址與鏈 A 相同，`genesisHash` 不同。
5. 新部署檔階段：
   - 存證序列自動 checkpoint 第 3 筆，接著上鏈第 4～7 筆。
   - 重新簽發前等級為 0，執行 `reattest` 後恢復為 L2；重跑時略過。
