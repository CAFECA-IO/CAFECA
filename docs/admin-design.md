# 管理後台設計規範（/admin）

適用：`app/src/app/admin/**`｜共用元件：`app/src/components/admin-ui.tsx`、`ui.tsx`｜外框：`app/admin/layout.tsx`

管理後台是給內部人員處理案件與設定的工具，優先順序是：**看得清楚目前狀態 → 不會誤操作 → 留下紀錄**。所有頁面使用同一套外框、元件與確認方式。

## 1. 頁面外框

每一頁都以 `AdminPage` 包住內容，不自行寫外層容器與標題。

| 項目 | 規則 |
|---|---|
| 外框 | `<AdminPage title description? meta? actions? width?>`：左右 `px-5`、上下 `py-8`、區塊間距 `space-y-5` |
| 寬度 | `narrow`（max-w-3xl）：表單與設定；`default`（max-w-5xl）：一般頁；`wide`（max-w-7xl）：清單＋詳情、寬表格 |
| 標題 | `h1` 為 `text-2xl font-bold`，用功能名稱（例如「KYC 人工複核」），與側邊選單同名 |
| 說明 | 標題下一句話：這頁做什麼、依據哪一條條款或政策；不寫操作步驟 |
| 右上角 | `meta`：複核人、操作人等次要資訊；`actions`：篩選、重新整理、新增，按鈕一律 `size="sm"` |
| 登入 | 未登入時回傳 `<AdminLogin title=頁面名稱>`，不顯示外框；`/admin/join`（接受邀請）同屬登入畫面，維持置中的窄版 |

## 2. 版面

| 頁面類型 | 版面 |
|---|---|
| 案件複核（KYC、法人、資料調閱） | `wide`；左側 320–340px 案件清單（Panel），右側詳情；未選擇時右側顯示「選擇左側…」 |
| 清單管理（帳號、Agent、依賴方、人員） | `default` 或 `wide`；上方篩選列，下方表格或卡片清單；詳情用右側抽屜 |
| 設定（政策、Borg drone） | `narrow` 或 `wide`＋右側 320px 輔助欄；依步驟分組，每組用 `AdminSection` |
| 開站檢查 | `narrow`、`compact`。頂端保留返回、身分與登出。進度列下只顯示目前任務及一個主要動作。站台證據、其他操作與驗收狀態預設收合。 |
| 總覽 | `default`；待辦卡片在前，統計在後 |

在「開站檢查」，合約部署和匯入均由 CAFECA 取回簽署結果。管理員不負責搬運檔案。[部署錢包](caloud-deployment-wallet.md)在背景累積出塊獎勵，等待時可以離開頁面。餘額足夠只呈現下一步，資金不足且確認獎勵不可用時只提供 QR Code 補款。顯示核對所需的鏈、地址和差額。無法確認、頁籤隱藏、報價過期或收款已足夠時撤下 QR Code。兩把 Passkey 仍分開驗證。

## 3. 元件

| 元件 | 用途 | 規則 |
|---|---|---|
| `Panel` | 內容區塊 | 圓角 `rounded-3xl`、邊框 `border-line`；標題用 `title` 屬性，右上操作用 `action` |
| `AdminSection` | 頁內分組 | 標題 `text-sm font-semibold text-ink-2`，可加一行說明 |
| `useToast` | 操作結果與錯誤 | 一般操作用 toast，見第 5 節之一。開站時，擋住核准的原因、期限或結果不明的訊息留在目前任務內，直到重新核對。 |
| `AdminLoading`、`AdminEmpty` | 載入與空狀態 | `AdminLoading` 依版面選 `variant`：`list`（案件清單）、`table`（表格）、`form`（設定頁）、`cards`（多張卡片），不用單獨的轉圈；`AdminEmpty` 顯示靜態插圖＋文字，`art` 選插圖（`done` 表示已處理完、`search` 表示沒有符合或尚未選擇），文字寫明「沒有什麼」 |
| `ErrorState` | 讀取失敗 | 與「沒有資料」區分，提供「重試」 |
| `Badge` | 狀態 | 只用五種語氣：`ok` 完成或正常、`warn` 待處理或有風險、`danger` 停用或失敗、`brand` 特殊身分、預設為中性 |
| `StatusDot` | 檢查項目 | 完成、未完成、無法檢查三種 |
| `AdminStat` | 統計數字 | 總覽用大卡片（可加連結）；側欄用 `compact` 小方格 |
| `CopyValue` | 公開值 | 地址、tx hash 等可複製的公開值；不可用於任何機密 |
| `Button` | 操作 | 主要操作 `primary`、一般 `secondary`、破壞性 `danger`；表格與卡片內用 `size="sm"`；處理中用 `busy`，同時停用其他按鈕 |
| 表格 | 清單 | 標題列 `text-xs text-ink-3`；每列 `py-2.5`；地址與 ID 用 `font-mono` 並以 `short()` 縮短；數字靠右 |
| 時間 | 顯示 | `toLocaleString("zh-TW")`；相對時間只用在總覽 |
| 圖示 | 一律使用 `components/icons.tsx` 的 SVG，不使用 emoji；連結文字不加箭頭 |

## 4. 確認對話框（必須使用）

會改變資料、影響使用者或第三方、或無法復原的操作，一律先以 `useConfirm()` 開啟確認對話框。**不使用 `window.confirm`、`window.prompt`、`window.alert`**：它們無法設定樣式與語氣、不能要求輸入確認文字、在部分瀏覽器會被封鎖，也無法用 Escape 以外的方式控制焦點。

| 操作 | 對話框 |
|---|---|
| 核准、退件（KYC、法人、資料調閱） | 核准為一般、退件與資料調閱放行為 `danger`；備註沿用頁面上的欄位，並在對話框內顯示 |
| 停用、暫停（人員、依賴方、Agent）、移除 Passkey | `danger`；Agent 暫停與恢復都需填原因（API 要求） |
| 預定刪除、取消預定 | 預定刪除 `danger`，說明寬限期與通知對象 |
| 刪除帳號、終止帳號 | `danger`＋`requireText`（地址最後 6 碼） |
| 變更、移除、保留、釋出代稱 | 都需填原因；變更既有代稱、移除、釋出為 `danger` |
| 產生、更換金鑰；部署合約；對會員開放或關閉 | 更換金鑰 `danger`＋`requireText`（金鑰名稱）；其餘一般 |
| 不需要確認 | 導覽、篩選、搜尋、重新整理、展開詳情、複製、儲存可以再改的設定、恢復人員或依賴方、取消預定刪除、建立邀請 |

對話框內容的寫法：

- **標題**：動作＋對象，例如「退件這個 KYC 案件？」「停用依賴方「某公司」？」
- **內文**：發生什麼事、影響誰、能不能復原；不重複標題。
- **確認按鈕**：用動詞，與觸發按鈕同名（「退件」「停用」），不用「確定」。
- 需要原因時用 `input`，原因寫入稽核紀錄；需要輸入確認文字時用 `requireText`。

## 5 之一. Toast（必須使用）

所有操作結果與錯誤訊息一律用 `useToast()`：`toast.ok("已儲存")`、`toast.error(e)`、`toast.info(...)`。不在頁面上自行放錯誤或成功的 Notice，也不使用 `window.alert`。

| 項目 | 規則 |
|---|---|
| 位置 | 桌面右上角、手機畫面底部置中；最多同時 4 則，相同內容不重複 |
| 時間 | 成功與提示 4 秒、錯誤 10 秒後自動關閉；滑鼠停留或展開時暫停；都有關閉按鈕 |
| 長訊息 | 超過 160 字只顯示 3 行，可展開全部 |
| 錯誤內容 | 說明哪個操作失敗、原因、下一步，例如「部署工廠失敗：代送錢包 nanite 不足，需要約 0.000369 nanite，目前 0。請先從營運金庫轉入 nanite。」伺服器負責把節點、資料庫等原始錯誤轉成這種訊息（Borg 鏈上錯誤由 `server/borg/chain.ts` 的 `chainError` 轉換），原始內容只寫到伺服器 log |
| 不用 toast | 必須留在畫面上的內容：只顯示一次的 API 金鑰、邀請連結、hash 鏈與政策狀態等檢查結果，以及整頁載入失敗（toast 之外另以空狀態說明） |

## 5. 文字

- 繁體中文、台灣用語；全形標點；中英數之間不加空格。
- 按鈕用動詞（「核准」「退件」「停用」）；狀態用名詞或形容詞（「待複核」「已停用」）。
- 不在畫面上顯示任何金鑰、secret 或完整的證件號碼；地址可顯示，必要時縮短。
- 錯誤訊息說明原因與下一步，例如「需要先處理：…」。

## 6. 實作

- 確認對話框由根版面 `components/providers.tsx` 的 `ConfirmProvider` 提供（會員端共用），後台 toast 由 `app/admin/layout.tsx` 的 `ToastProvider` 提供；頁面內 `const confirm = useConfirm()`，以 `(await confirm({...})) === false` 判斷取消（有 `input` 時回傳填寫的內容）。
- 對話框可用 Escape 或點背景取消、焦點留在對話框內，關閉後焦點回到原本的按鈕；在帳號抽屜裡按 Escape 只會關閉對話框。
- 新增頁面時：外框用 `AdminPage`、操作結果與錯誤用 `useToast`、載入與空狀態用 `AdminLoading`／`AdminEmpty`，並在 `components/admin-nav.ts` 加入選單項目。
