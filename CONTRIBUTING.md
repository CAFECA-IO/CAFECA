# CAFECA 開發與審查

## 註解

沿用 iSunFA 的 [Annotation](https://github.com/CAFECA-IO/iSunFA/blob/develop/documents/engineering_guidelines/work_guidelines/annotation.md) 與 [Coding Guidelines 第 3 節](https://github.com/CAFECA-IO/iSunFA/blob/develop/documents/engineering_guidelines/coding_guidelines.md)。日期採註解新增或實質修改當天的 `YYYYMMDD`，署名使用 Git 作者。單純統一格式時保留原作者與原日期。

| 標籤 | 用途 |
| --- | --- |
| `Info` | 解釋決策、限制與容易誤解的行為 |
| `ToDo` | 說明待完成的工作與驗收條件 |
| `Deprecated` | 指出待移除的程式或臨時例外 |

```tsx
// Info: (20261220 - Luphia) 預覽只查詢合約，不發送交易。
/**
 * ToDo: (20261220 - Luphia)
 * 加入過期預覽的測試，確認使用者必須重新驗證。
 */
<section>{/* Info: (20261220 - Luphia) 讓管理者比對變更前後的地址。 */}</section>
```

暫時關閉 ESLint 時，只能停用下一行的具名規則，並緊接在清理註記下方。正式發版前完成 `ToDo`，移除 `Deprecated` 標示的程式與臨時例外。

```ts
// Deprecated: (20261220 - Luphia) remove eslint-disable
// eslint-disable-next-line no-console
console.log("debug");
```

在 `app/` 執行 `npm run lint` 會檢查 JS、TS 與 JSX 的註解。CSS、Solidity、Shell 與設定檔使用該語言的註解符號並沿用同一格式，例如 `# Info: (20261220 - Luphia) 說明`。保留 shebang、SPDX、NatSpec 標籤與接續內容、ShellCheck 及打包器指令原有的語法。

修改產生檔時應一併檢查產生器。Solidity 的註解也會改變編譯中繼資料，進而影響建立位元碼和 CREATE2 地址。單純整理註解時請保留 `app/scripts/artifacts/` 中的部署產物。確需更新時，在 PR 說明編譯版本、位元碼差異及既有地址相容性。

## Pull request

使用 [PR 範本](.github/pull_request_template.md)。說明使用者可見的變更、相關議題與影響範圍，逐項核對匯入路徑、命名、程式風格與風險。實際清點新增的套件、類別或元件、迴圈、遞迴、高風險操作和 SQL。確認沒有時填 `0`，尚未驗證的項目保持未勾選。涉及跨服務流程時附圖，並記錄測試結果、部署與復原步驟。請勿貼上私鑰、token 或個人資料。

## 提交前驗證

使用 `.nvmrc` 指定的 Node.js 和 Foundry。在儲存庫根目錄執行下列指令。首次使用時先在 `app/` 執行 `ONNXRUNTIME_NODE_INSTALL=skip npm ci` 安裝依賴與下載模型。

```sh
(cd app && npm exec --offline -- next typegen && npm run typecheck && npm run lint && npm test)
(cd contracts && forge test)
git diff --check
git diff --cached --check
```

涉及部署時，依 [Caloud 驗收流程](docs/caloud.md) 再確認部署版本、網站、探索文件與權限。
