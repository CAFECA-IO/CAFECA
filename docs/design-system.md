# CAFECA Design System v2

| 項目 | 內容 |
|---|---|
| 版本 | v2.0 草案（2026-11-10） |
| 來源 | 由 v0.x `app/src/app/globals.css` 與 `app/src/components/ui.tsx` 整理、正式化並擴充 |
| 相關文件 | [需求規格](requirements.md)、[系統架構](architecture.md)、[系統規格](system-spec.md) |

這份文件定義 CAFECA 會員端、驗票 PWA 與管理後台共用的視覺語言與元件。實作以 Tailwind CSS 4 的 `@theme` 對應 CSS 變數，元件放在 `app/src/components/ui/`。

---

## 1. 設計原則

1. **錢的事要清楚**。金額、點數、手續費、可否退款，一律在使用者按下確認之前完整顯示，不藏在連結或小字裡。
2. **一個畫面一件事**。結帳、付款、實名驗證都是單一路徑的步驟流程，每一步只有一個主要按鈕。
3. **品牌漸層只用在值得記住的地方**：卡片、票券、禮物卡、主要按鈕。其餘介面保持安靜，讓資訊說話。
4. **離線也要能用**。票券與 QR code 在沒有網路時仍可顯示；有網路依賴的操作要明確說明狀態。
5. **人人可用**。符合 WCAG 2.2 AA；不只靠顏色傳達狀態；支援系統字級放大與減少動態效果。

---

## 2. 主題

v0.x 已經有兩套深色：跟隨系統的深色，以及登入後的「深紫夜色」（`html.app-dark`）。v2 正式化為三個主題：

| 主題 | 使用範圍 | 選擇器 |
|---|---|---|
| **Light** | 官網、說明頁、管理後台（預設） | `:root` |
| **Dark** | 官網、管理後台在系統深色模式下 | `@media (prefers-color-scheme: dark) :root:not([data-theme="light"])`，或 `[data-theme="dark"]` |
| **Night**（深紫夜色） | 登入後的會員 App、驗票 PWA | `html.app-dark` |

會員 App 固定使用 Night，讓錢包、票券與品牌漸層有一致的舞台；官網與後台跟隨系統。

---

## 3. 色彩 tokens

### 3.1 品牌色

品牌漸層取自卡片設計：**紫 → 洋紅 → 橘**。

| Token | Light | Dark | Night | 用途 |
|---|---|---|---|---|
| `--brand` | `#8e3fa0` | `#b367c6` | `#ef5da8` | 連結、選取狀態、強調文字 |
| `--brand-2` | `#c0428e` | `#e0629f` | `#d9489b` | 漸層中段 |
| `--brand-3` | `#f0a040` | `#f4b25a` | `#f69a5a` | 漸層末端、裝飾；**不可作為文字底色** |
| `--brand-bg` | `#f4eaf7` | `#2d2038` | `#3d2253` | 品牌色淡底（Badge、選取列） |
| `--brand-ink` | `#ffffff` | `#ffffff` | `#ffffff` | 品牌底上的文字 |

### 3.2 中性色

| Token | Light | Dark | Night | 用途 |
|---|---|---|---|---|
| `--bg` | `#f3f4f9` | `#111019` | `#17122b` | 頁面背景 |
| `--surface` | `#ffffff` | `#1b1a26` | `#221a3d` | 卡片、面板 |
| `--surface-2` | `#f7f7fb` | `#232231` | `#2c2350` | 輸入框、次要區塊 |
| `--line` | `#e5e6ef` | `#2f2d40` | `#3a3063` | 分隔線、邊框 |
| `--ink` | `#1d1b2c` | `#f1eff8` | `#f5f0ff` | 主要文字 |
| `--ink-2` | `#5d5a72` | `#b6b2c9` | `#c3b8e3` | 次要文字、標籤 |
| `--ink-3` | `#6e6b85` ⚠️ | `#8b87a1` ⚠️ | `#8c82b3` | 提示、輔助說明 |

⚠️ v0.x 的 Light `--ink-3`（`#8f8ca3`）在 `--bg` 上對比只有 2.97:1，v2 改為 `#6e6b85`（4.66:1）；Dark `--ink-3`（`#807c96`）在 `--surface` 上為 4.29:1，v2 改為 `#8b87a1`（4.97:1）。

### 3.3 語意色

| Token | Light | Dark | Night | 用途 |
|---|---|---|---|---|
| `--ok` / `--ok-bg` | `#137a52` / `#e7f6ef` | `#3fc48f` / `#16302a` | `#4fd8a2` / `#173a33` | 成功、已入帳、已通過 |
| `--warn` / `--warn-bg` | `#8f5a07` / `#fdf3e2` | `#f0a940` / `#33291a` | `#f5b454` / `#3b2e1c` | 處理中、即將到期、需注意 |
| `--danger` / `--danger-bg` | `#be3450` / `#fcebee` | `#f06b82` / `#3a1c24` | `#ff7a92` / `#43202d` | 失敗、錯誤、不可復原的操作 |
| `--info` / `--info-bg` | `#2f5fb3` / `#e9f0fb` | `#7aa5f0` / `#1a2540` | `#8fb4ff` / `#1f2748` | 一般提示（v2 新增） |

Light 的 `ok`、`warn`、`danger` 文字色已從 v0.x 加深，讓「淡底＋深字」的 Badge 與 Notice 對比 ≥ 4.5:1（v0.x 為 3.07～3.93:1）。

### 3.4 漸層

| Token／class | 定義 | 用途 |
|---|---|---|
| `.brand-gradient` | `linear-gradient(200deg, var(--brand-3) 0%, var(--brand-2) 45%, var(--brand) 100%)` | 禮物卡、Hero 區塊（大字或無字） |
| `.logo-gradient` | `linear-gradient(135deg, #f18344 0%, #e0608a 50%, #d537a6 100%)` | 標誌與 App 圖示，不用在其他地方 |
| `.text-gradient` | `linear-gradient(90deg, var(--brand), var(--brand-2) 60%, var(--brand-3))` | 官網大標題（≥ 32px） |
| `.btn-primary`（Light／Dark） | `linear-gradient(90deg, #c7357a 0%, #b83a99 55%, #8e3fa0 100%)` | 主要按鈕 |
| `.btn-primary`（Night） | `linear-gradient(90deg, #d6407f 0%, #c7357a 55%, #a8389f 100%)`＋`0 10px 24px -12px rgba(239,93,168,.7)` | 主要按鈕 |
| `.app-glow` | 兩個洋紅／紫色徑向光暈疊在 `--bg` | Night 主題頁面頂部背景 |
| `.glass` | 白色 10%→3% 漸層＋1px 白 10% 邊框＋`blur(12px)` | Night 主題中浮在漸層上的資訊卡 |

**主要按鈕漸層調整**：v0.x 的主要按鈕從橘色起漸層（白字在 `#f0a040` 上只有 2.14:1），Night 的粉紅膠囊起點 `#f7709f` 也只有 2.7:1。v2 把按鈕漸層改為全段 ≥ 4.29:1、文字所在的中段 ≥ 4.98:1；橘色只保留在卡片與 Hero 這類沒有小字的地方。

### 3.5 特殊色

| Token | 值 | 用途 |
|---|---|---|
| `--epaper` / `--epaper-ink` | 卡面內固定為 `#e9e8e2` / `#1e1f1e` | 電子紙維持紙白墨黑，獨立於 App 主題 |
| `--qr-bg` / `--qr-ink` | `#ffffff` / `#000000`（所有主題固定） | QR code 區塊，確保掃描器可讀 |
| `--scrim` | `rgba(10, 6, 20, 0.6)` | 對話框遮罩 |

---

## 4. 字體

| Token | 值 |
|---|---|
| `--font-sans` | `"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, -apple-system, sans-serif` |
| `--font-mono` | `ui-monospace, "SF Mono", Menlo, Consolas, monospace` |
| `--font-num` | `--font-sans` 加 `font-variant-numeric: tabular-nums`（金額、點數、倒數） |

### 4.1 字級

由 v0.x 實際用量整理（`text-sm` 183 處、`text-xs` 174 處、`text-[11px]` 35 處…），收斂為下表。不要再使用任意值（如 `text-[15px]`），改用 token。

| Token | 大小／行高 | 字重 | 用途 |
|---|---|---|---|
| `display` | 36 / 44 | 700 | 可用 CFC、付款完成的回饋點數 |
| `title-1` | 24 / 32 | 700 | 頁面標題 |
| `title-2` | 18 / 26 | 600 | 區塊標題、對話框標題 |
| `body-lg` | 15 / 22 | 500 | 按鈕、輸入框、清單主文字 |
| `body` | 14 / 22 | 400 | 一般內文 |
| `caption` | 12 / 18 | 400 | 輔助說明、時間、欄位提示 |
| `micro` | 11 / 16 | 500 | Badge、卡片上的小標（**最小字級**，v0.x 的 10px 改為 11px） |

### 4.2 數字與點數格式

- 商品價格與付款金額一律寫成 **`NT$1,200`**。
- 點數一律寫成 **`150 CFC`**：千分位、數字與單位之間半形空格，單位大寫。
- 折抵寫成「CFC 折抵 −150」，回饋寫成「回饋 +36 CFC」；同一個摘要中新台幣與點數分欄，不混在同一個數字裡。
- 增減以 `+1,000`、`−300`（使用減號 U+2212）表示，並同時用顏色與符號區分。
- 隱藏金額沿用 `••••••`（`HIDDEN_AMOUNT`）。

---

## 5. 空間、圓角、陰影、動態

### 5.1 間距

以 4px 為基準：`1 = 4px`、`2 = 8px`、`3 = 12px`、`4 = 16px`、`5 = 20px`、`6 = 24px`、`8 = 32px`、`10 = 40px`、`12 = 48px`。

- 頁面左右留白：手機 16px、平板以上 24px；內容最大寬度 480px（會員 App）、1200px（後台）。
- 面板內距 16px；面板之間 12px；表單欄位之間 16px。

### 5.2 圓角

| Token | 值 | 用途 |
|---|---|---|
| `--radius-sm` | 8px | 小按鈕、標籤、縮圖 |
| `--radius-md` | 12px | 按鈕、輸入框、Notice（v0.x `rounded-xl`） |
| `--radius-lg` | 16px | 面板、清單卡片（v0.x `rounded-2xl`） |
| `--radius-card` | 18px | 橫式禮物卡、票券。直式實體卡的圓角按短邊 6% 縮放 |
| `--radius-full` | 9999px | Badge、Pill、頭像 |

### 5.3 陰影

| Token | 值 | 用途 |
|---|---|---|
| `--shadow-1` | `0 1px 2px rgba(20, 12, 40, .06)` | 按鈕 |
| `--shadow-2` | `0 8px 24px -8px rgba(20, 12, 40, .18)` | 浮起的卡片、下拉選單 |
| `--shadow-card` | `0 20px 40px -16px rgba(80, 30, 110, .45)` | 實體卡、票券、禮物卡 |

Night 主題以光暈取代陰影（見 `.btn-primary` 與 `.app-glow`）。

### 5.4 動態

| Token | 值 | 用途 |
|---|---|---|
| `--ease-out` | `cubic-bezier(0.2, 0.8, 0.2, 1)` | 大部分進場 |
| `--dur-fast` | 150ms | 按壓、hover |
| `--dur-base` | 250ms | 進場（`.rise`） |
| `--dur-slow` | 700ms | 卡片／票券翻面（`.flip`） |

- 按壓回饋：`active:scale-[0.98]`。
- 回饋入帳：點數數字由舊值滾動到新值（600ms），之後顯示 `.pulse-ring` 一次。
- `prefers-reduced-motion: reduce` 時：取消翻面、滾動與脈衝，直接顯示結果。

---

## 6. 圖示

- 線條圖示，24px 網格、2px 筆畫、圓角端點，沿用 `components/icons.tsx` 的風格。
- 圖示與文字並列時大小 20px；單獨作為按鈕時點擊區域至少 44×44px，並提供 `aria-label`。
- v2 新增：`coins`（CFC）、`top-up`、`ticket`、`voucher`、`coupon`、`gift`（禮物卡送禮）、`truck`（物流）、`store`（據點）、`headset`（客服）、`shield-check`（KYC）、`scan`（驗票）、`receipt`。
- 不使用任何卡組織商標；Apple Pay 與 Google Pay 標誌只出現在官方付款按鈕上（見 7.6）。

---

## 7. 元件

元件以「v0.x 既有」與「v2 新增」區分。所有互動元件都要有：預設、hover、按壓、focus（`2px` `--brand` 外框，offset 2px）、停用、載入中狀態。

### 7.1 Button（既有，調整）

| 屬性 | 值 |
|---|---|
| `variant` | `primary`（漸層）、`secondary`（`--surface`＋`--line` 邊框）、`ghost`（`--brand` 文字）、`danger`（`--danger-bg`＋`--danger` 文字） |
| `size` | `sm` 高 36px、`md` 高 44px、`lg` 高 52px（v2 新增，用於頁面底部主要動作） |
| `block` | 滿版寬（v2 新增） |
| `busy` | 顯示 Spinner 並停用 |

規則：一個畫面最多一個 `primary`；破壞性操作（撤回禮物卡、刪除帳號）用 `danger` 並一律搭配確認對話框。

### 7.2 Field／Input（既有）

- 高 44px、`--radius-md`、`--surface-2` 底、focus 時邊框 `--brand`。
- 標籤在上（`body` 600 `--ink-2`），提示在下（`caption` `--ink-3`），錯誤訊息取代提示並改用 `--danger`，同時在輸入框加 `aria-invalid` 與 `aria-describedby`。
- 敏感欄位（身分證字號、手機）輸入時顯示原文，失焦後遮罩為 `A12****789`。

### 7.3 Badge、Notice、Panel、Toast、Switch（既有）

沿用 v0.x 介面；`tone` 新增 `info`。Toast 顯示 4 秒，錯誤 Toast 不自動消失。

### 7.4 PointsCard（新增）

「點數」頁頂部的 CFC 卡。

- Night 主題的 `.glass` 疊在 `.app-glow` 上，`--radius-lg`。
- 內容：「可用 CFC」標籤＋`display` 字級的點數＋「可折抵 NT$N」說明。
- 第二行：「30 CFC 將於 2027/02/28 到期」（`warn` 色，60 天內才顯示）。
- 底部：取得方式說明（消費回饋 N%、活動、任務）與「點數明細」連結。**沒有儲值按鈕**：CFC 只能免費取得。

### 7.4b PlanCard 與 PeriodToggle（新增）

- **PeriodToggle**：月卡／年卡的分段切換（兩段 `role="radiogroup"`，選中段 `--surface` 底＋`--ink` 文字），年卡段可加 `ok` Badge 標示省下的金額。
- **PlanCard**：方案名稱（`title-2`）、2–3 行重點、價格（`display` 縮小為 24px，`tabular-nums`，後接「／月」或「／年」）、「訂閱」按鈕；目前方案顯示 `brand` Badge「使用中」。

### 7.4c ProductCard（新增）

咖啡豆、書等實體商品：商品圖（咖啡豆用插圖、書用封面比例 2:3）、名稱、副標（產區／烘焙度，或作者）、含運價格，底部兩個等寬按鈕「自己買」（secondary）與「送禮」（primary，帶 `gift` 圖示）。

### 7.5 PointsRedeemRow（新增）

結帳摘要中的 CFC 折抵列：左側「CFC 折抵」與可用點數說明，右側 `Switch`（預設開）與折抵金額「−NT$150」；點擊可展開滑桿或數字輸入調整折抵點數（0～可折抵上限）。關閉時顯示「保留點數下次再用」。

### 7.6 WalletPayButton（新增）

- **必須**使用官方按鈕：Apple Pay 以 `<apple-pay-button>`（`buttonstyle` 依主題 `black`／`white`）、Google Pay 以 Google Pay API 產生的按鈕，不可自行繪製或改色，符合 Apple 與 Google 的品牌規範。
- 高 48px、圓角與 `--radius-md` 一致，滿版寬。
- **依所在環境顯示**（見需求 FR-PMT-01）：iOS／iPadOS 只顯示 Apple Pay；Android 只顯示 Google Pay；電腦兩種都支援，顯示瀏覽器可用者，皆可用時 Apple Pay 在上。手機上偵測到的方式不可用時，顯示 Notice（`warn`）說明原因與設定方式（例如「請在錢包 App 加入卡片」），不改顯示另一種；電腦上兩種都不可用時，Notice 說明兩者的設定方式。

### 7.7 CheckoutSummary（新增）

結帳摘要。

```text
商品明細          數量 × 單價         NT$1,200
優惠券            新會員折 100          −NT$100
CFC 折抵（可用 150）           [開]     −NT$150
──────────────────────────────────────────
Apple Pay 付款                          NT$950
本筆回饋                               +28 CFC
```

- 金額欄右對齊、`tabular-nums`。
- 「付款」金額為 `title-2`；CFC 全額折抵時顯示「NT$0」並把 WalletPayButton 換成一般主要按鈕「確認兌換」。
- 退款、轉讓等重要條件以 Notice 置於付款按鈕正上方。

### 7.8 TicketCard（新增）

票券錢包中的門票與兌換券。

- 比例 1.586:1、`--radius-card`、`--shadow-card`；上半部為活動主視覺或 `.brand-gradient`，下半部為資訊，中間以 `.ticket-perf` 撕線分隔、左右各一個半圓缺口。
- 資訊：活動名稱（`title-2`）、日期時間、場地、票種、實名制時持票人遮罩姓名。
- 狀態以 Badge 表示：可使用（`ok`）、已入場（`neutral`）、已退票（`neutral`）、已取消（`danger`）、即將開始（`brand`）。
- 點擊翻面（`.flip`）顯示入場 QR code。

### 7.9 EntryQR（新增）

- 固定 `--qr-bg`／`--qr-ink`，四周留白 ≥ 4 個模組，邊長 ≥ 240px。
- 下方顯示 30 秒倒數環與「截圖無效」說明；開啟時嘗試以 Screen Wake Lock 保持螢幕不關閉，並提示調高亮度。
- 離線時顯示 `info` Badge「離線模式・仍可入場」。

### 7.10 CouponCard（新增）

- 左側色塊顯示折抵內容（「折 100」「9 折」「送 50 點」），右側為名稱、條件（最低消費、適用範圍）、到期日。
- 不符合目前訂單條件時整張降為 `--ink-3` 並說明原因（「差 200 CFC 可用」）。
- 結帳時以 Radio 清單呈現，預選折抵最多者。

### 7.11 GiftCard 與 FulfilmentPicker（新增）

- **GiftCard** 保留橫式比例（寬為高的 1.586 倍）與 `--radius-card`，可翻面（`.flip`）。
  - **正面**：SVG 插圖（禮盒、緞帶、花束等，2–3 色，以品牌漸層為底），左上 CAFECA 字標，左下「禮物卡」，右下送禮者名稱；正面**不顯示商品**。
  - **背面**：商品圖片、名稱與規格、「含運」標示與狀態 Badge（未領取 `neutral`、已領取 `brand`、待自取 `info`、已出貨 `info`、已送達／已提貨 `ok`、已撤回 `neutral`）。
  - 購買者用 `CardArtPicker`（插圖縮圖橫向清單，選中時 `--brand` 外框）選卡面；收禮者領取前只看得到正面與祝福訊息，領取後點擊卡片翻面揭曉禮物（700ms，減少動態時直接切換）。
  - 插圖為單檔 SVG，不使用其他公司的角色或商標；`aria-label` 描述插圖內容。
  - 領取碼以 `font-mono`、每 4 碼一組顯示，附「複製」與「分享」。
- **FulfilmentPicker**：收禮者選擇提貨方式的單選卡片清單：現場自取（據點名稱、地址、營業時間，選後顯示入場式動態 QR）、宅配（收件人、電話、地址）、超商取貨（開啟門市地圖選擇）；每張卡片說明「運費已含」與預計到貨時間。
- 物流狀態以 StatusTimeline 呈現：已建立 → 已出貨 → 已到店／配送中 → 已送達。

### 7.12 MemberCard 直式身分卡

兩面均以 53.98 × 85.60 mm 的直式外形繪製。詳見[握持與電子紙設計](physical-card.md)。

- **正面**採石墨黑或珍珠白。左上為 CAFECA 字標，右上為感應標記。中央是金屬色品牌標誌，下緣保留紫紅至琥珀色細線和 MEMBER 字樣。無姓名、卡號、地址或固定 QR。
- **背面**上方為黑白電子紙。左下固定橢圓取消鍵，右下固定圓形指紋確認鍵。銀色圓框內為深色鍵面與白色指紋圖案，文字標在下方。狀態燈只輔助辨認。等待感應時停用確認鍵。
- **互動**由卡面或翻面鍵切換。隱藏面的按鍵退出鍵盤順序，使用者選擇減少動態時立即換面。體驗僅使用範例。實際模擬卡的核對視窗獨立開啟，逐頁核對後才可簽署。

### 7.13 KycLevelBadge 與 KycStepper（新增）

- Badge：L0「未實名」（`neutral`）、L1「基本實名」（`brand`）、L2「完整實名」（`ok`＋`shield-check` 圖示）。
- Stepper：水平步驟條（手機為「第 2／4 步」文字＋進度條），步驟為：基本資料 → 手機驗證（L1）→ 證件拍攝 → 臉部影像（L2）。
- 遇到需要實名的功能（實名制活動、實體卡、企業憑證、向合作網站證明身分）時，以 `UpgradePrompt`（Notice `brand`＋說明可解鎖的功能＋「立即升級」按鈕）引導，不直接顯示錯誤。

### 7.14 StatusTimeline（新增）

付款、退款、訂單、出貨、客服案件的狀態歷程。直線串接圓點，目前狀態以 `--brand` 實心圓與粗體標示，失敗以 `--danger`。

### 7.15 其他新增元件

| 元件 | 說明 |
|---|---|
| `Tabs` | 票券錢包分頁（門票／兌換券／優惠券／禮物卡）；底線指示器、可水平捲動（`.no-scrollbar`） |
| `BottomNav` | 會員 App 底部導覽：首頁、票券、中央凸起的 **CAFECA 標誌按鈕**（`app/src/app/icon.svg`）、聊天（顯示未讀數）、我的；高 64px＋safe-area。點數由首頁頂列的 CFC 進入 |
| `Sheet` | 由下往上的面板（手機）／置中對話框（桌機），用於確認付款、選優惠券 |
| `EmptyState` | 圖示＋一句說明＋一個動作（「還沒有票券，去看看活動」） |
| `Skeleton` | 載入中佔位，`--surface-2` 底＋淡光掃過（減少動態時靜止） |
| `TransactionRow` | 交易明細列：圖示、標題、時間（`caption`）、右側金額（入帳 `--ok` `+`、扣點 `--ink` `−`） |
| `BookmarkCard` | 首頁書籤（介面**不解說**保留或消失的機制，也不加「今日書籤」標題：看到喜歡就買，錯過就消失）：直式書籤造型（約 3:5，頂端圓孔與流蘇、底部燕尾缺口，`--radius-card`），上方 60% 為插畫、下方為文字（`body-lg`，行高 1.8，可用襯線字體 Noto Serif TC）與出處（`caption`）。書籤下方為推薦商品列（縮圖、名稱、價格、「自己買」「送禮」）與剩餘時間圖示（不寫文字：時鐘指針外圍一圈 `--warn` 弧線，弧長代表今天剩餘的比例；`aria-label` 與 tooltip 提供「今天還剩 N 小時」）。已保留時右上顯示 `ok` Badge「已收進書籤夾」 |
| `BookmarkShelf` | 「我的 → 書籤夾」：兩欄書籤縮圖（插畫＋日期），點開以 BookmarkCard 全尺寸顯示；空狀態只放一張空白書籤插畫，不加說明文字 |
| `ChatList` | 聊天列表：置頂「卡菲卡客服」（CAFECA 標誌頭像＋`brand` Badge「官方」），其下為會員對話（頭像、名稱、最後訊息、時間、未讀數 Badge）；右上「新對話」開啟掃描 QR／輸入代稱 |
| `MessageThread` | 對話頁：自己的訊息靠右 `--brand-bg`，對方靠左 `--surface-2`，系統訊息與通話紀錄置中 `caption`；物件卡片（訂單、票券）以 Panel 呈現；頂列右側語音、視訊按鈕；會員對話頂端顯示鎖頭「端對端加密」，客服對話顯示「客服對話會保存以提供服務」 |
| `CallScreen` | 視訊通話全螢幕：對方畫面滿版、自己畫面右上小窗（可拖曳）；底部圓形控制列（靜音、鏡頭、翻轉、擴音、紅色掛斷 `--danger`），每個按鈕 56px 並有 `aria-label`；頂部顯示名稱、通話時間與加密狀態 |
| `FrozenBanner` | 帳號凍結時固定在頁面頂部（BottomNav 各頁皆顯示）：`--warn-bg` 底、鎖頭圖示、「帳號稽核中，暫停使用點數」＋「查看說明」；不可關閉。被擋下的按鈕維持可見但停用，點擊時以 Sheet 說明原因與預估處理時間，並連到自動建立的客服工單 |
| `ProofCard` | 「存證證明」頁的摘要卡：最近一期存證時間、期別、你的 CFC、本期點數總額、鏈上交易連結（`TxLink`）、「下載證明檔」與「前往驗證」 |
| `VerifyResult` | 公開驗證頁 `/verify` 的結果：逐步列出檢查（帳號雜湊 → 樹根 → 總額 → 鏈上事件），每步以勾或叉＋文字表示；全部通過顯示 `--ok` 結論，任一不符顯示 `--danger` 並指出哪一步 |
| `ScanResult` | 驗票結果全螢幕：通過（`--ok` 底＋大勾＋票種）、重複（`--warn`）、無效（`--danger`），搭配震動與音效，1.5 秒後自動回到掃描 |

---

### 7.16 載入與空狀態（`components/skeleton.tsx`、`components/empty-state.tsx`、`components/empty-art.tsx`）

- **載入**：向伺服器讀資料的頁面或區塊，第一次載入一律用 skeleton，形狀與載入後的版面一致：
  `ListSkeleton`（清單）、`ChatSkeleton`（對話）、`CardSkeleton`（卡片）、`TableSkeleton`（表格）、`FormSkeleton`（表單）、`PageSkeleton`（App 外框尚未就緒）。
  - 光澤動畫由左到右；`prefers-reduced-motion` 時改為靜態。
  - 等待超過 150 毫秒才淡入，避免閃一下。
  - 外層 `role="status"`，讀屏念「載入中」。
  - 聊天室第一次載入沿用鯨魚動畫；按鈕處理中、上傳與通話連線等進度仍用小轉圈。
- **沒有資料**：`EmptyState`——靜態 SVG 插圖＋標題＋一句說明＋可選的動作；`compact` 用在 Panel 內。
  插圖（`EmptyArt`）：`chat`、`invite`、`contacts`、`agent`、`notice`、`file`、`ticket`、`search`、`list`、`done`、`error`；
  統一構圖為淡紫圓形背景＋主題物件＋左下角的小鯨魚，顏色取自 CSS 變數，淺色與深色自動切換，不使用動畫。
- **讀取失敗**：`ErrorState`（`error` 插圖＋「重試」），與「沒有資料」區分。

## 8. 版面與導覽

### 8.1 會員 App（Night）

```text
┌──────────────────────────┐
│ 頂列：標誌    CFC 150 · 通知 │
├──────────────────────────┤
│ 日期・今天還剩 N 小時      │
│ BookmarkCard              │
│  （插畫＋一段文字）        │
│ 推薦商品：自己買｜送禮      │
├──────────────────────────┤
│ 首頁  票券  (CAFECA)  聊天  我的 │  ← BottomNav
└──────────────────────────┘
```

- 首頁是今日書籤（需求 4.6.1）；點頂列 CFC 進入「點數」頁。免費索票活動在「票券 → 探索活動」，服務月卡與年卡與書籤夾在「我的」。
- **EventCard**：左側日期色塊（`.brand-gradient`），右側活動名稱、時間地點、剩餘名額與「免費索票」按鈕；額滿時按鈕改為「加入候補」，實名制活動加 `warn` Badge。
- 「我的」：書籤夾、個人資料、實名驗證、登入方式與裝置、存證證明、服務月卡與年卡、實體卡、訂單、條款、登出。
- 桌機寬度（≥ 1024px）：內容維持 480px 置中，左側出現側欄導覽取代 BottomNav。

### 8.2 管理後台（Light／Dark）

左側固定側欄（會員、KYC、帳務、活動與商品、優惠與提貨商品、出貨、客服對話、設定、稽核）、頂部搜尋列（會員編號／email／訂單編號）、內容區以資料表為主。資料表：可排序、篩選列、每頁 50 筆、敏感欄位遮罩並以「顯示」按鈕觸發填寫理由。

---

## 9. 主要流程的介面模式

### 9.1 結帳與付款

1. **商品頁**：「自己買」／「送禮」／「購買」→ Sheet。
2. **確認**：數量、優惠券（CouponCard 清單）、PointsRedeemRow、CheckoutSummary、WalletPayButton（Apple Pay／Google Pay）。
3. **付款**：系統的 Apple Pay／Google Pay 介面（Face ID／指紋）。CFC 全額折抵時略過此步。
4. **結果**：
   - 成功：「付款完成」＋訂單摘要＋`display`「+28 CFC」回饋動畫，並直接顯示取得的票券、禮物卡領取連結或提貨方式選擇。
   - 處理中：Spinner＋「付款確認中，最晚 24 小時內完成，完成後會通知你」＋StatusTimeline。
   - 失敗：`danger` Notice 顯示原因（以白話說明 TapPay 錯誤）＋「重試」；已折抵的 CFC 自動退回。

### 9.2 點數

「點數」頁：PointsCard → 取得方式（消費回饋、活動與優惠券、任務清單與進度）→ 點數明細（TransactionRow，取得為 `--ok` `+`、使用與到期為 `--ink` `−`）。

### 9.3 KYC

KycStepper 帶領每一步；相機頁沿用 v0.x `doc-capture` 與 `face-liveness` 的取景框，取景框邊框以 `--brand` 表示對齊中、`--ok` 表示可拍攝。送出後顯示預估等待時間。

### 9.4 帳號凍結

- 文字避免指責會員：「我們的定期稽核發現你的帳號資料需要核對，在完成前先暫停使用點數。你仍然可以用 Apple Pay／Google Pay 購物，點數與票券都還在，門票可以照常入場。」
- 顯示可做與不可做的清單（對應需求 FR-AUD-11、12），以及處理進度（StatusTimeline：已凍結 → 核對中 → 重新稽核 → 已恢復）。
- 解凍後顯示一次 `ok` Toast「帳號已恢復正常」，FrozenBanner 消失。

### 9.5 錯誤與空狀態

- 錯誤訊息說明「發生什麼事」與「下一步」：「付款沒有成功，已折抵的 150 CFC 已退回。請換一張卡或稍後再試。」
- 不顯示錯誤碼給會員；需要客服時提供「聯絡客服」並自動帶入關聯物件。

---

## 10. 文字風格

- 使用繁體中文、台灣用語；對會員稱「你」。
- 按鈕用動詞開頭、具體描述結果：「用 Apple Pay 付款 NT$950」優於「確定」。
- 名詞一致：**CFC 點數**（免費回饋點數，不是代幣、積分或儲值金；介面不出現「儲值」）、**月卡／年卡**（服務訂閱）、**票券**、**禮物卡**（以提貨券機制運作的指定商品，不是儲值卡，也不會轉成點數）、**實名驗證**（介面上避免直接寫 KYC，後台可用）。
- 不使用驚嘆號表達成功；成功就說結果：「已入帳 1,000 CFC」。

---

## 11. 無障礙檢查清單

- 文字對比 ≥ 4.5:1，大字（≥ 18.66px 粗體或 24px）與圖示 ≥ 3:1；本文件的 tokens 已依此調整（見 3.2、3.3、3.4）。
- 所有互動元件可用鍵盤操作，focus 樣式清楚。
- 點擊區域 ≥ 44×44px。
- 狀態不只用顏色：Badge 有文字、交易金額有正負號、ScanResult 有圖示與文字。
- 圖片與 QR code 有替代文字；QR 區塊提供「顯示票號」以便人工核對。
- 支援系統字級放大到 200% 不破版；金額使用 `tabular-nums` 避免跳動。
- 倒數與自動更新（QR、處理中）以 `aria-live="polite"` 宣告，不打斷螢幕閱讀器。

---

## 12. 實作對照

| v2 Token／元件 | v0.x 對應 | 動作 |
|---|---|---|
| 色彩 tokens | `globals.css` `:root`、深色、`html.app-dark` | 保留變數名稱；調整 Light `ink-3`、`ok`、`warn`、`danger`；新增 `info`、`qr`、`scrim` |
| 字級 tokens | 任意值 `text-[15px]`、`text-[11px]`、`text-[10px]` | 在 `@theme` 定義 `--text-*`，逐步取代任意值 |
| `.btn-primary` | 同名 class | 改用 3.4 的新漸層 |
| `Button`、`Field`、`Badge`、`Notice`、`Panel`、`Switch`、`Toast` | `components/ui.tsx` | 搬到 `components/ui/`，新增 `lg`、`block`、`info` |
| `MemberCard` | `components/cafeca-card.tsx`、`components/card-preview.tsx`、`components/card-provider.tsx` | 直式雙面，將體驗與模擬卡簽署分開 |
| `TicketCard`、`.flip`、`.ticket-perf` | `globals.css` 已有翻面與撕線樣式 | 包成元件 |
| `ProofCard`、`VerifyResult` | `TxLink`、v0.x 稽核上鏈頁 | 新增；驗證邏輯共用 `app/sdk/cafeca-audit-verify.ts` |
| 新增元件 | — | 依第 7 節實作，並在 `/dev/ui` 路由放元件總覽頁供 QA 檢查 |
