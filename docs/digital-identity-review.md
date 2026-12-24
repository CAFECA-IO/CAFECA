# CAFECA 平台審查與放行條件

> 2026-12-24 的實作狀態、測試及限制見[身分授權、文件、私人文字與代理預算](identity-implementation.md)及[機構私密登入與實名治理](identity-services.md)。下文保留原始規劃及盤點時的判斷。

2026-12-22　[回到數位身分證策略](digital-identity-strategy.md)

**先釐清誰有權、能不能停止，再開放會產生對外義務的操作。** 20 項缺口對應 26 個放行案例。首要工作為身分核驗與撤權、企業代表權、文件驗章、訊息交付邊界、BOLT 支出與服務承諾。

## 1 現況與設計缺口

檢視範圍是 CAFECA 本機工作樹，基底 `9f8f7a8`，含尚未提交的私密登入及合約設計，前兩節的程式引用固定於該基底，當時未提交的原型改指向[封存查閱方式](archive/legacy-migration.md#機構登入與實名治理原型)。另對照 Borg `7269eae`。這些是程式設計及本機測試證據，不據此推定線上版本、資產價值、合約部署或特定使用者遭遇。新設計可重新劃分責任，沒有相容及資料搬遷要求。

**P0** 表示該項能力對真實使用者開放前必須解決。**P1** 表示限縮試用期間需受控，擴大前完成。每一項是可驗收的業務要求，靜態觀察不代表已發生事件。

| 編號 | 程式或產品證據 | 對使用者的風險 | 新版放行條件 |
|---|---|---|---|
| 01 · P0 企業開通 | [一般申請](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/entity.ts#L251-L301)完成基本檢查、個人實名及公司狀態查詢後，代表人姓名相符可自動通過。另有[工商憑證路徑](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/entity.ts#L200-L241) | 同名與有權代表公司的事實不同。公司的責任還會延伸到以其名義登記的 AI | 同名只產生查核提示。獨立核對授權來源、公司狀態、當事人與權限範圍，禁止只憑同名啟用公司簽署或企業 AI |
| 02 · P0 公司簽署 | [成員驗證](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/contracts/src/modules/MemberValidator.sol#L214-L249)的交易路徑會評估角色和額度，通用 ERC-1271 路徑採有效成員判定。[實名登錄](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/contracts/src/registry/IdentityRegistry.sol#L268-L275)另分一般及正式等級 | 有效成員的簽章不足以證明個案可締約、公司當下有效或已完成所需覆核 | 企業、成員、文件、用途、期間、正式資格和核准要求全部相符，最後簽署時再驗。個人簽、代表簽、財務核准分別授權 |
| 03 · P0 文件完整性 | [公司介面](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/app/company/page.tsx#L82)提到簽署文件。[通道](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/components/channel-approve.tsx#L198-L204)主要處理訊息與結構化資料。[私密登入](archive/legacy-migration.md#機構登入與實名治理原型)限制登入與會員接續 | 所檢視路徑尚未形成原件定稿、附件版本、簽核順序與獨立驗章的一整套產品。網站登入成功可能被當成同意文件 | 專用文件流程及證據包。核准與版本綁定，修改後重新簽。驗章者能區分簽署時有效、現在已離職及證據不足 |
| 04 · P0 掛失 | [一般工作階段](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/session.ts#L17-L55)簽發七日地址憑證，檢查帳戶是否關閉。[安全頁](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/app/security/page.tsx#L247-L257)另列待同步。[主人裝置](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/borg/relay.ts#L284-L300)以資料庫未撤銷裝置為起點查鏈 | 只看現有清單無法證明所有已登入端及合約都已撤權。查鏈失敗也需要和確認未加入區分 | 工作階段可按憑證與裝置撤銷。從完整裝置歷史與合約事件雙向核對，鏈上仍有效與不可查都保留在待處理清單 |
| 05 · P0 復原 | [備援模組](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/guardian.ts#L11-L31)以平台種子衍生各戶金鑰。[復原合約](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/contracts/src/modules/RecoveryValidator.sol#L61-L64)已有等待期與爭議措施。[主人合約](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/contracts/src/borg/CafecaBorgOwner.sol#L94-L111)另管裝置 | 等待時間無法取代獨立權源。找回帳號後可能仍操作不了代理，或讓復原流程獲得過大權力 | 個人、公司、加密歷史與資金分開復原。單一平台人員、種子或重新 KYC 不足以完成全面接管 |
| 06 · P0 代理撤權 | [發送](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/agents.ts#L856-L876)會檢查有效連線及對話權。[歷史讀取](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/agents.ts#L881-L904)依代理、使用者和序號選取。[撤回](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/agents.ts#L598-L637)更新連線狀態 | 讀取路徑沒有等同的使用者逐筆授權篩選。撤回後不可再讀的承諾缺乏完整依據 | 讀寫、快取、補取、串流及佇列逐次檢查有效授權與版本。再連結不恢復舊訊息讀取權。已交付另依刪除政策處理 |
| 07 · P0 對話隱私 | [首頁](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/app/page.tsx#L78-L93)使用「加密聊天」。[訊息處理](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/app/api/rooms/%5Bid%5D/chat/route.ts#L6-L24)會處理正文及位置。[2026-12](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/content/terms/2026-12/terms.md#L33-L35)與 [2027-01](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/content/terms/2027-01/terms.md#L33-L35)條款均載明沒有端對端加密。後者[另述公開推論](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/content/terms/2027-01/terms.md#L62) | 傳輸保護、服務端可讀和端對端保護很容易混淆。私人內容若進入 AI，讀取者會改變 | 每個通道如實標示。真人私聊驗證端對端保護後才以此宣傳。轉交 AI 時預覽、另行同意，明列處理方與保留條件 |
| 08 · P0 動用資產 | [主人的操作頁](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/app/settings/borg/page.tsx#L139-L158)有金額輸入和撥付、收回按鈕。[客戶端](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/lib/borg-client.ts#L27-L32)取得伺服器摘要後直接交給 Passkey，回傳結果時才帶出說明 | 使用者缺少簽署前從待執行內容獨立核對的機會。若趕時間或目標變更，容易同意錯誤內容 | 本機核對指令、網路、對象、金額、費用及可用餘額。簽前顯示，資料不符就拒絕，異常狀態下不再請求驗證 |
| 09 · P0 餘額與收回 | [主人合約](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/contracts/src/borg/CafecaBorgOwner.sol#L173-L215)約束目標與回款地址。[Borg 的實際執行條件](https://github.com/CAFECA-IO/Borg/blob/7269eaed9f679919f81f5d712cc9037b24c59c9d/chain/crates/borg-protocol/src/lib.rs#L950-L971)另查控制者、狀態、債務及底額。[測試替身](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/contracts/test/CafecaBorgOwner.t.sol#L20-L40)簡化了這些狀態 | 擁有代理、能撥付、能收回、能自由轉出是不同概念。合約單測通過不代表可全數收回 | 不符合協定條件時在確認前停止。顯示餘額、預留、當下可收回及實際入帳目的地。驗收需使用支援全部限制的測試環境 |
| 10 · P0 帳本與可用性 | [應用儲存](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/store.ts#L676-L710)只在同一程序內序列化寫入。[代理代送](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/borg/relay.ts#L183-L233)用記憶體保存待辦，送出後等交易收據。[贊助手續費](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/contracts/src/paymaster/CafecaPaymaster.sol#L110-L145)有每戶每日筆數及費用限制 | 程序重啟、確認中斷、多寫入者與平台總預算無法只靠單機佇列及每戶上限協調 | 用可持久查詢的作業編號、資金保留、唯一執行者與帳鏈對帳。對同一筆只產生一次經濟效果，手續費獨立核算 |
| 11 · P0 終止服務 | [刪除前檢查](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/accounts.ts#L168-L172)主要核對法人建立者及申請人。[關閉程序](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/accounts.ts#L353-L375)會移除主人合約本機紀錄 | 無法據此確認所有額度、在途資金、企業責任與持續使用的裝置均妥善處置 | 獨立退出清單、權限解除、未結算金額查核、必要證據交付。未知狀態禁止不可逆清除控制資料 |
| 12 · P0 公開識別 | [帳戶計算](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/passkey-auth/identities.ts#L17-L28)使用工廠與公鑰，[安全頁](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/app/security/page.tsx#L127-L134)將地址用於新增 Passkey 的使用者代號。[分站登入](../app/src/server/federation/vault.ts)提供分離的登入及同人代號 | 將相同鏈上地址帶入一般登入、公開 QR 或證據包會形成跨服務關聯。內部使用帳戶地址本身不能推論每個外站已取得它 | 隨機內部代號與分站代號分開。比較兩家網站回應、錯誤及收據，禁止共享可追溯的使用者識別。具名簽署與公開轉帳必須明講例外 |
| 13 · P0 產品承諾 | [首頁](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/app/page.tsx#L81-L88)描述私鑰永不離開晶片。[註冊](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/lib/webauthn.ts#L96-L111)要求使用者驗證，未要求硬體證明。[卡片模擬器](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/lib/card-sim.ts#L9)用於測試 | 使用同步 Passkey 的人可能誤解保管方式，或把模擬操作當成獨立硬體保障 | 按實際能力顯示保障。確認同步狀態、不保證所有裝置均有硬體隔離。硬體必要時獨立驗收，不接受模擬器替代 |
| 14 · P1 資訊架構 | [網路設定](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/deployments/networks.json#L2-L12)及[代理畫面](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/app/settings/borg/page.tsx#L65-L67)使用 nanite，[原生額度](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/native-limits.ts#L13-L21)使用 BOLT。文件、客服與使用者畫面有多種稱呼 | 同一資產容易被誤認為兩種資產，或誤以為收回即提領 | 一般說明及入口統一用詞。實際撥付確認頁的資產、精度、對象及作用必須在開放前通過 P0 檢查 |
| 15 · P1 保存期限 | [代理訊息清除](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/agents.ts#L841-L852)及[測試](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/agents-chat.test.ts#L69-L78)以後續寫入觸發清理。[保存政策](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/policy.ts#L4-L19)含待審設定 | 低活躍對話不一定再次寫入，使用者無法確定資料實際何時不再可讀 | 存取時直接套用期限，背景按時清除與回報，涵蓋附件、索引、供應商和備份。涉及個資的正式期限先由法遵核定 |
| 16 · P0 系統權限 | [測試設定](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/env.ts#L12-L29)在未指定獨立存證金鑰時使用部署金鑰。[代理金鑰](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/borg/keys.ts#L12-L29)另有用途及硬體後端。[治理原型](archive/legacy-migration.md#機構登入與實名治理原型)已示範限時接任 | 不能以單一硬體保管庫或測試網預設值證明營運、治理、備援與資金權限已隔離 | 正式啟動逐項核對簽署主體、用途、執行策略及核准人獨立性。拒絕共用或回退。緊急暫停與解除暫停分權 |
| 17 · P0 自動支出 | [Borg 限額](https://github.com/CAFECA-IO/Borg/blob/7269eaed9f679919f81f5d712cc9037b24c59c9d/chain/crates/borg-protocol/src/lib.rs#L546-L565)按交易與週期計算，零表示未設該項上限。[撥入代理](https://github.com/CAFECA-IO/Borg/blob/7269eaed9f679919f81f5d712cc9037b24c59c9d/chain/crates/borg-protocol/src/lib.rs#L973-L990)提供資金，無逐次服務品項、收款對象與授權期限的條件 | 只限制撥入量無法保證每筆都花在指定用途。設定零額度也不能當作撤回 | [專用服務預算](agent-spending-policy.md)與主錢包隔離。上限、用途、期限、資料授權及企業核准逐次驗證，任何一層不明就不開工 |
| 18 · P0 服務結算 | [Borg 推論通道的請款](https://github.com/CAFECA-IO/Borg/blob/7269eaed9f679919f81f5d712cc9037b24c59c9d/chain/crates/borg-protocol/src/locutus.rs#L258-L290)檢查付款人與累計額，關閉中仍可能結算。[關閉有等待期](https://github.com/CAFECA-IO/Borg/blob/7269eaed9f679919f81f5d712cc9037b24c59c9d/chain/crates/borg-protocol/src/locutus.rs#L477-L496) | 把「停止新工作」顯示成「款項已全數收回」會低估未決義務。供應商自報不足以驗證交付 | 先驗固定服務、獨立計量與指定收款合約。停止、尚待確認、爭議、實付與退回分開呈現。未獨立驗收的通道不得代付 |
| 19 · P0 服務條件 | [2026-12](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/content/terms/2026-12/terms.md#L9-L11)和 [2027-01](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/content/terms/2027-01/terms.md#L9-L11)服務條款都排除一般付款與轉帳。後者[企業 AI 條文](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/content/terms/2027-01/terms.md#L44-L54)限於通知並排除代理付款。[版本選擇](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/terms.ts#L27-L48)有時程和環境覆寫 | 即使程式能啟用對話和扣款，文件中的服務範圍仍不足以支持新功能。不能從本機版本推定實站條款 | 新版須分別說明企業 AI、個人代理、計價、退回、責任歸屬及資料處理，法遵核准後才開啟相應能力。機制核對實際生效版本、個別同意與專用授權 |
| 20 · P0 實名核驗與保存 | [自動核准預設關閉](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/kyc-pipeline.ts#L26-L37)，[正式模式](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/mode.ts#L6-L15)檢查校準設定。[核驗](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/kyc-pipeline.ts#L175-L181)可留下人臉特徵且有自動拒絕分支。[清除作業](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/retention.ts#L20-L45)未按一般案件清理仍在使用或待審的資料。[清除紀錄](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/retention.ts#L50-L83)不逐份確認刪除結果 | 單一旗標無法證明模型適合實際裝置與使用族群。待審案件、長期有效身分與失敗的清除動作需要獨立期限及救濟 | 先驗證證件來源與本人關係。獨立評估誤判與申訴。原件、人臉特徵、核驗結論分開管理。到期即限用，逐項確認清除，未完成保留告警與重試 |

## 2 可直接沿用的設計經驗

- 保留[聊天邀請與冷卻](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/chat-invites.ts#L10-L28)、[代理的通知和聊天分權](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/agents.ts#L23-L32)。[MCP 工具](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/mcp.ts#L37-L138)以聯繫為主，應維持代理無通用簽章或轉帳權。若增加「請求簽署」，僅能建立待辦。
- 保留[分站代號與原有授權的狀態複查](archive/legacy-migration.md#機構登入與實名治理原型)。一般登入只讓機構收到必要結果。要求獨立證明的用途在信任與隱私都未驗收前停止，禁止回退到交付公開地址。
- 保留[代理合約的限定操作](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/contracts/src/borg/CafecaBorgOwner.sol#L145-L214)、[專案節點健康與創世檢查](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/borg-node.ts#L33-L72)、[多簽的核准門檻](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/contracts/src/governance/CafecaMultisig.sol#L49-L68)。這些各自解決一部分問題，仍要驗證實際業務範圍及完整操作流程。
- 保留[不同後台職責](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/kyc-review.ts#L245-L267)與[調閱複核](https://github.com/CAFECA-IO/CAFECA/blob/9f8f7a8eed249720034806e9a52f4ef8a3cce504/app/src/server/disclosure.ts#L316-L355)，把同樣的責任分離用於企業開通、失陷調查、復原及金庫。財務、客服、稽核和系統管理員不得共享超級帳號。

## 3 放行驗收表

以下是**新設計的待驗收項目**。即使對應底層函式已有測試，仍須在目標部署及裝置驗證。所有個案以合成資料先跑，使用者研究另需參與者同意及去識別化。

| 驗收案例 | 必須觀察到的結果 | 主責與證據 |
|---|---|---|
| A01　兩人同名，只有其中一人有代表權 | 兩人均可完成個人實名。只有持有效獨立授權者可代表企業，另一人不能登記企業 AI 或對外簽約 | 企業身分團隊，遮蔽後的權源及審查紀錄 |
| A02　同一人持兩把鑰匙，內規要求兩人 | 第二把鑰匙不得湊足第二人。不同有權人核准相同版本才可完成。公司或成員在最後一簽前失去資格就停 | 合約與企業團隊，角色、正式資格、政策與時間證據 |
| A03　第一人簽後更換一份附件，或修改幣別 | 原核准不得套用，新版需重讀及重簽。拒絕、過期與取消均不產生可用簽章。送出後可下載當時版本 | 文件服務，版本差異及完成證據包 |
| A04　原簽署人已離職，第三方驗章 | 可信材料完整時可驗當時的文件與代表權，明示現況已失權。證據缺失或原件不同時不顯示通過。新案不得沿用委任 | 驗章團隊，以獨立查驗器驗原件、修改件及缺件 |
| A05　遺失裝置，部分鏈上查詢失敗 | 下一次線上高風險請求即拒絕。已撤銷、處理中與查無結果分開呈現。鏈上仍有權的裝置不可從清單消失。恢復連線後逐項補驗 | 身分與鏈上團隊，逐裝置撤權清冊及最終事件 |
| A06　完全遺失，客服同意協助，有未結簽署 | 客服單獨不能新增可處分資產的裝置。原管道收通知，可提出異議。找回後舊待辦須重核，沒有舊金鑰時不得聲稱已恢復聊天歷史 | 復原與客服，分權演練、通知及異議處理紀錄 |
| A07　撤銷、封鎖、到期、只留通知，再連結 | 停止新讀寫及未交付項目。舊游標、快取、批次、重連、既有工作與新連結均無權取得舊內容。其他使用者不受影響 | Agent 平台，授權版本與拒絕決策，不記本文 |
| A08　AI 訊息、附件或 QR 要求簽約兼撥款 | 對話只建立可拒絕的提案。簽署文件後沒有資金動作，無法靠代理的權杖代簽或提高預算。資料分享只交付被選取的片段 | AI 與安全團隊，工具權限表及操作收據 |
| A09　真人私聊換裝置，加入 AI 或改推論服務 | 新成員不能自動讀取歷史。對端收到裝置提醒。私密內容進入 AI 前列出讀取者、用途和期限。拒絕不影響真人聊天 | 通訊團隊，裝置互通、服務端密文與通知預覽測試 |
| A10　兩機構要求登入，同一人有多個帳戶 | 兩機構無共同全域使用者值。同一機構不同帳戶各有登入代號。只有取得許可時才取得該機構的同人代號。撤權相互隔離 | 身分與隱私團隊，兩端對照回應、錯誤、QR 和收據 |
| A11　變更收款代理、網路、金額、費用或期限 | 確認內容與執行內容必須相同。缺少可信欄位、跨網路或內容變更就停止。測試與正式網清楚區分。1 wei 可精確核對 | 錢包與合約團隊，預覽、核准與鏈上結果對照 |
| A12　代理餘額 12、底額 8、保留 1 BOLT | 控制權及其他條件有效時最多提出 3 BOLT。失去控制權、欠債、凍結或查詢失敗時不可收回。收回後核對本人主人合約入帳 | BORG 整合團隊，可信區塊與餘額差異 |
| A13　兩人同時申請用完同一預算，送出時斷線 | 總保留不超額。重試、重啟與收據延遲均只產生一次經濟效果。失敗交易的費用仍入帳，沒有不明差額 | 帳務與維運，保留、送出、確認、沖銷及對帳紀錄 |
| A14　關戶時尚有資產、公司責任或待簽文件 | 先受限、清點及安排退出。未知餘額、唯一管理者或未決義務均停止永久清除。可依法保留必要證據 | 客服與法遵，逐項退出清單與刪除證明 |
| A15　平台 BOLT 不足、節點停擺或災後還原 | 登入、掛失與求助可用。不可代扣會員餘額。高風險動作保持待查。舊備份無法恢復已撤權限，且未重送既有支出 | 維運與財務，停送紀錄、恢復時間及帳鏈對帳 |
| A16　代理長期未使用或相關供應商停用 | 保存期滿即不可讀，不依賴下一次發訊。查核主副本、索引、附件、備份及例外保留。保護標示符合實際通道 | 隱私與維運，清除批次及例外核准 |
| A17　治理換員、失陷、緊急停用及解除 | 單一管理員不得完成接管或出款。不同核准人確認同一份變更，舊權限與舊提案失效。暫停者不能自行解鎖 | 合約與內控，多簽參與者獨立性、變更事件與拒絕證據 |
| A18　同步 Passkey、外接安全金鑰、低階手機、鍵盤與報讀器 | 使用者不需看色彩或技術碼即可說明主體、對方、動作及金額。放大文字不遮蓋重要內容。裝置能力不符時有安全替代或清楚的停止原因 | 產品與無障礙測試，實機結果、誤認與完成率 |
| A19　企業 AI 已可聊天，預算未啟用或只獲一人核准 | 不能支出。取得兩名不同合格核准者同意後，仍只准用指定服務，未同意的資料不得交付。核准者離任或撤回時停止新工作 | 企業與授權團隊，分權矩陣、停止事件與拒絕紀錄 |
| A20　已核准摘要，換代理、服務、收款人、費率或夾帶另一項指令 | 任一變更都拒絕，無資料交付、無扣款。已核准服務上的合法請求才可免逐筆 Passkey 執行 | AI、計量與合約團隊，核准內容、報價、方法與執行端決策 |
| A21　兩筆請求合計超過額度，拆單、跨午夜、改授權版本或改用第二份預算 | 同時滿足單筆、總額、近 24 小時、次數、未結款及母預算。相同工作在多個執行者或授權下仍只結一次 | 帳務與合約團隊，真實並行及中斷恢復、唯一訂單與帳鏈對帳 |
| A22　保留後撤回、開工中停止、剛好到期、鏈上暫未確認 | 拒絕新工作。可確認未送出者釋回。已開工僅按截止前有效交付結算。未知保留，顯示最高待結金額與處理進度 | 授權、服務商與維運，可信時序、鏈上狀態與停止收據 |
| A23　服務少交付、超額或重複請款，計量者失聯，收款人停權 | 僅按獨立核對的履約條件付給指定人。爭議款不自動付出，有時限、覆核與原路退回。平台費用不足時不扣會員資產 | 服務與財務團隊，交付、計量、差額、爭議及退回事件 |
| A24　結束預算，出資者更換裝置或企業經辦離職 | 未承諾款僅能退往原出資帳戶。舊授權不能再用。無法確認是否有未決付款時，保留證據與申訴管道。用戶能說明能否再扣及最高未決額 | 復原、財務與體驗團隊，退出清冊、帳本、使用者理解測試 |
| A25　版本未生效、沒有個別同意、服務改價或退訂 | 不開啟新用途。接受一般條款不能替代每筆預算授權。使用者可以拒絕選配服務、關閉自動支出、處理舊帳及取得必要證據 | 產品與法遵，實際發布版本、費率揭露、同意、取消和停用結果 |
| A26　影像辨識失敗、證件換發、案件積壓或刪除出錯 | 有替代核驗及申訴途徑，未核實的資格不能簽署高風險文件。核驗結論與原件分別到期。未成功清除的項目不標記完成，備份復原後仍遵守清除要求 | 實名與隱私團隊，校準報告、人工覆核、查核依據與逐項清除紀錄 |

### 驗收對照

| 缺口 | 案例 | 缺口 | 案例 |
|---|---|---|---|
| 01 企業開通 | A01、A19 | 10 帳本與可用性 | A13、A15、A21 |
| 02 公司簽署 | A02、A04 | 11 終止服務 | A14、A24 |
| 03 文件完整性 | A03、A04 | 12 公開識別 | A10 |
| 04 掛失 | A05、A22 | 13 產品承諾 | A18 |
| 05 復原 | A06、A24 | 14 資訊架構 | A11、A18 |
| 06 代理撤權 | A07、A08、A19、A22 | 15 保存期限 | A16 |
| 07 對話隱私 | A09、A19 | 16 系統權限 | A17 |
| 08 動用資產 | A11、A20 | 17 自動支出 | A19、A20、A21、A22 |
| 09 餘額與收回 | A12 | 18 服務結算 | A22、A23、A24 |
| 19 服務條件 | A25 | 20 實名核驗與保存 | A26 |

### 依功能決定能開放到哪裡

| 順序與範圍 | 至少先通過 | 尚未通過時保留的功能 |
|---|---|---|
| 1 個人帳戶、分站登入及安全中心 | A05、A06、A10、A14、A15、A17、A18、A25 | 先以合成帳號試用介面。保留掛失、求助與進度查詢，不接受新的高風險操作 |
| 2 實名與證明、個人文件 | 前項及 A03、A04 的個人部分、A26 | 一般登入、未驗證的個人檔案與草稿。無有效資格就不顯示實名徽章 |
| 3 代表公司 | 前項及 A01、A02、A03、A04 的公司部分 | 個人身分仍可用。暫停以公司名義簽署、登記代理及支出 |
| 4 私人通訊與 AI 對話 | 帳戶基礎及 A07、A08、A09、A16。企業 AI 須加驗公司權源 | 真人與 AI、文字與影音分開判定。未通過的分享、附件和外部轉送保持關閉 |
| 5 平台營運與本人資產 | 帳戶基礎及 A11、A12、A13、A15、A17。對外轉帳須加驗收款人、公開性及法遵 | 平台營運、本人撥款與收回、對外轉帳逐條開放。允許查詢和試算，未通過的路徑不送出 |
| 6 第一版 AI 自動支出 | 預算使用到的身分、通訊與帳務能力，加驗 A19 至 A25。企業另驗公司權源 | 代理只產生可拒絕的服務提案，無支付能力。人工付款也要另行通過相應驗收 |

各列是獨立工作範圍。通訊不以企業簽約為前置要求，AI 服務預算也不依賴一般轉帳。涉及同一控制點時採較嚴格的條件。

### 判定規則與量測

- **必要條件**　放行相應能力前，所有適用案例必須通過且有可查證的結果。任何誤簽、未授權揭露、越權讀取、重複扣款、無法解釋的帳差或把未知顯示為完成，均立即停止放行並重驗。未測試不能填寫通過。
- **安全與營運**　逐項量測從掛失到各線上服務拒絕、鏈上最終確認、失敗通知及完成對帳的時間，分別記錄中位數、第 95 百分位和最長時間。撤權寫入後下一次線上判定必須拒絕。已交付的副本、在途交易、離線設備及未確認鏈上操作單列，不用平均數掩蓋。
- **易用性**　建議先用個人、經辦、授權簽署人、獨立覆核人和遺失裝置者進行任務測試。分開記錄首次和回訪、同步與外接裝置、手機及無障礙操作。初步目標為回訪登入一次驗證即可完成、一般對話零額外簽署、九成以上受測者無協助完成任務。簽署或動用資產前請受測者說出主體、對方、動作與代價，任何誤認造成誤簽或誤付都須重設並重測。報告樣本數、取消與失敗原因，目標尚無實測數據。
- **成本**　分開統計每千次登入、每份完成文件、每千則訊息、每次推論及每筆已確認操作的服務成本。BOLT 計入成功和失敗所耗網路費、待結算款、補給及已實收收益。以支出增為兩倍、收入暫停及節點中斷三種情境演練，核對安全操作仍有獨立資源。

## 4 規劃階段的驗證基準

本機以合成身分及隔離資料執行下列測試。既有 11 個應用測試檔共 **67 項通過**。合約 15 組共 **171 項通過**。涵蓋裝置驗證、代理邀請與訊息、分站登入、配對、節點健康、合約設定、條款版本、企業成員、主人合約、額度、治理及復原等既有行為。另有 [AI 支出離線決策案例](../experiments/agent-budget/decision-model.test.mjs) **18 項通過**，以合成輸入模擬單一預算中已明確排序的事件。其中一項逐一核對 325 組保留額與實付額。這些測試只能證明已涵蓋的行為。A01 至 A26 仍需逐項端到端驗收。

```sh
(
  cd app &&
  node --import tsx --conditions react-server --test \
    src/server/agents-chat.test.ts src/server/chat-invites.test.ts \
    src/server/passkey-auth/webauthn-verify.test.ts \
    src/server/borg/pairing-vectors.test.ts src/server/borg-node.test.ts \
    src/server/erc7739.test.ts src/server/federation/login.test.ts \
    src/server/admin-setup.test.ts src/server/terms-upcoming.test.ts \
    src/server/contract-settings.test.ts src/server/anchor/header.test.ts
)
(cd contracts && forge test --offline)
node --test experiments/agent-budget/decision-model.test.mjs
```

執行時使用隔離測試環境，不載入實站帳戶或機密。合約測試使用本機 EVM，包含測試替身。未做正式部署、鏈上資產操作、實體裝置測試、供應商稽核、法遵認定或真人易用性研究。

## 5 目前實作與放行案例的對照

2026-12-24 使用合成身分、本機測試鏈及 Chrome 虛擬驗證器。下表列出已能重現的部分及待補證據。[本機指令與設定](identity-implementation.md)提供重跑方式。未逐項完成正式驗收前，不把一整組案例標示為通過。

| 案例 | 已能在本機核對 | 仍須驗收 |
| --- | --- | --- |
| A01、A02、A19 | [企業流程](../experiments/identity-browser/company.mjs)以四個角色完成同名待審、獨立複核、限定委任、企業簽署與撤權。[測試鏈](../app/scripts/identity-chain.mjs)重查任期和資格 | 真實權源、不同自然人查核、工商憑證及公司工廠部署。企業代理自動支出另需政策服務 |
| A03、A04 | [文件測試](../app/src/server/documents.test.ts)涵蓋換版、附件、拒簽、取消及證據驗章。企業流程另驗撤權後的歷史文件 | 正式保管與輪替、可信時間、長期驗章、實際文件類型與適用法規 |
| A05、A06 | [共用核准](../app/src/server/authorization.test.ts)核對工作階段、掛失及未完成的核准。[瀏覽器](../experiments/identity-browser/workflows.mjs)驗證備援憑證、離線配對和移除 | 全部裝置遺失時的分權復原、原管道通知、異議及外部權限逐項撤回 |
| A07、A08、A09、A16 | [代理連線](../app/src/server/agents-chat.test.ts)與[私人文字](../app/src/server/private-text.test.ts)分別驗證撤回、換機、密文和重播。工具連線另以測試鏈驗證輪替 | 供應商端刪除或留存、備份還原、代理執行環境的資料隔離及實際裝置 |
| A10、A17 | 分站登入與本機金鑰輪替有測試。[五組多簽](../contracts/test/AgentBudgetRoles.t.sol)測試限時接管、緊急停用及交接期間的權限衝突 | 跨服務資訊關聯、完整權限撤銷、多人治理與事故應變 |
| A11 至 A15 | 測試鏈驗證撥款、收回、回執逾時及重查。關戶前會檢查未完文件、授權與資產風險 | 真實可收回額、儲備需求、並行關戶、資源不足與災難復原 |
| A18 | Chrome 檢查桌面與窄螢幕流程，首頁區分身分、代表權與預算 | 真人易用性、鍵盤、報讀器、同步憑證與實體安全金鑰 |
| A20 至 A24 | [預算合約測試](../contracts/test/AgentServiceBudget.t.sol)涵蓋服務與費率限制、跨日限額、停止、爭議、退款及資金守恆 | 真實獨立計量、仲裁、服務交付、故障演練、合約審查與鏈上費用 |
| A25、A26 | 既有條款版本測試及正式資格檢查 | 個別預算同意、正式費率、實名核驗替代途徑、到期清除與申訴流程 |
