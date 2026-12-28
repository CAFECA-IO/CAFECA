# CAFECA 文件

## 數位身分證產品策略

- [實作、驗章與驗收方式](identity-implementation.md)列出目前可測功能、金鑰設定、未開放項目和必要的放行條件。
- [安全與易用性設計](digital-identity-strategy.md)涵蓋個人及企業簽署、真人與 AI 對話、掛失復原及 BOLT 營運資金。
- [AI 自動支出規則](agent-spending-policy.md)說明獨立 BOLT 預算、指定用途、期限、停用與結算。
- [現況證據、缺口與驗收案例](digital-identity-review.md)列出各項能力的放行條件。這份盤點記錄實作前的狀態。

## 部署與機構登入

- [第三方機構私密登入](integration.md)與[對外 API](api/public.md)
- [資料換鑰、實名治理與權限驗收](identity-services.md)
- [Caloud 部署與驗證](caloud.md)
- [一位管理員在網站部署與設定合約](caloud-web-deployment.md)說明兩把 Passkey 的操作順序、進度、復原和維運人員的一次性授權。
- [Caloud 開站操作手冊](caloud-operations.md)列出保管人、管理員、維護端、部署者及機構驗收人員的操作順序。另見[開站與私密登入驗收設計](caloud-activation.md)。
- [錢包簽章編碼參照](wallet-signatures.md)
- [合成測試與獨立證明實驗](../experiments/README.md)
- [舊站移交封存紀錄](archive/legacy-migration.md)

## v2 服務重新設計（草案）

| 文件 | 內容 |
|---|---|
| [需求規格](requirements.md) | 註冊登入（Passkey、Apple／Google）、選用實名驗證（多國架構，v2 臺灣）、CFC 免費回饋點數、Apple Pay／Google Pay 付款與退款、票券（門票、兌換券、優惠券、禮物卡、客服工單）、咖啡豆／書／活動／服務月卡與年卡、法遵與會計 |
| [系統架構](architecture.md) | 混合式架構、元件、結帳與 TapPay 付款流程、回饋點數帳本、動態 QR 門票、區塊鏈層（只承載證明）、安全與 Caloud 部署、架構決策 |
| [系統規格](system-spec.md) | 資料模型、狀態機、點數演算法、API、外部介接、可調參數、QR 格式、點數日報 |
| [Design System](design-system.md) | 主題與色彩 tokens、字體、間距、元件、介面模式、文字風格、無障礙 |
| [BorgChain 與 Caloud 更新計畫](borgchain-caloud-plan.md) | 改用 BorgChain、身分與區塊鏈脫鉤、證據可攜與換鏈、部署到 Caloud、nanite 金庫、待定事項的建議做法 |

## 應用與 API

| 文件 | 對象 | 內容 |
|---|---|---|
| [第三方服務串接指南](integration.md) | 機構工程師 | 申請登入、查驗 L2、同人代號與撤權 |
| [API 總覽與共通規則](api/overview.md) | 所有人 | 網址、身分驗證方式、錯誤格式、CORS、速率限制、端點總表 |
| [對外公開 API](api/public.md) | 登入機構、調閱機構、商家 | 登入探索、私密登入、資料調閱、RPC 與票券 |
| [錢包 API](api/wallet.md) | CAFECA 錢包前端（同源） | 登入、UserOp 代送、實名驗證、條款、額度、代稱、聊天、法人帳戶、實體卡、裝置配對與恢復、AI 代理、Visa 模擬 |
| [管理後台 API](api/admin.md) | 營運人員 | 人員登入與邀請、KYC／法人複核、交易額度、依賴方登記、資料調閱覆核、稽核紀錄、政策與保存期限 |
| [排程與維運 API](api/ops.md) | 部署與監控 | 每日維護、恢復事件同步、法人監控、索引狀態 |

第一次串接請從[機構指南](integration.md)開始。部署、環境變數與功能對照見 [app/README.md](../app/README.md)。

> 這份文件對應 `app/src/app/api/**/route.ts` 的實作。新增或修改端點時請一併更新對應的文件。
