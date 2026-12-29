# CAFECA 雙站私密登入驗收服務

這是兩個獨立機構共用的私密登入驗收程式。兩站只申請 `openid`，不載入錢包、鏈節點、管理後台或部署工單。請保留原站的 Git 版本、Caloud 設定及網域。

| 角色 | 固定來源 | 回呼 |
| --- | --- | --- |
| 簽發站 | `https://a1txikal.caloud.tw` | 由 CAFECA 驗證 Passkey |
| 甲站 | `https://rp-a-pilot.cafeca.io` | `https://rp-a-pilot.cafeca.io/callback` |
| 乙站 | `https://rp-b-pilot.cafeca.com.tw` | `https://rp-b-pilot.cafeca.com.tw/callback` |

## 管理員與測試人員的操作

1. 等候兩個驗收站各自取得 HTTPS、完成機構 TXT 挑戰並登記。Caloud 的網域所有權 TXT 與 CAFECA 的機構 TXT 用途不同。
2. 限指定測試人員使用。在當站輸入專用進入碼，確認站名和完整回呼網址後，從機構管理頁分別複製客戶端代號及密鑰。密鑰只顯示一次，請保留原分頁，直到該站顯示「機構設定已加密保存」。不得以聊天、電子郵件、網址、DNS 或一般環境變數傳送密鑰。
3. 等待站台核准三個專用驗收身分及試辦輪次。兩家都輸入開站管理頁的同一個本輪代號。不可使用管理員或正式會員的 Passkey。
4. 每站依序同意 A、B、C、A 的登入，再取消一次。重登必須選回原本的 A。若中途返回，可從本站結束這次請求並由 A 重新開始。已完成的回呼不能再次使用。
5. 下載各自的 `station-a.json`、`station-b.json` 並離開本站，經受控管道交給驗收人員。兩個後端不互相傳送憑據、身分或使用者資料。

兩站各有一個作用中的瀏覽器工作階段。關閉頁面而未登出時，需等工作階段到期再進入，最長 15 分鐘。試辦授權截止時間為台灣時間 2027 年 1 月 5 日 01:11。簽發站另外核對名冊、輪次及效期，每輪最多 24 小時。原授權到期後不能沿用這個版本重新開放試辦。

## 維運界線

- 兩站各自使用一個 Caloud 專案、一個服務、一個資料卷及獨立的進入碼。每個進入碼使用 `token()` 產生的 32 個隨機位元組，以 base64url 編碼。在離線環境以 `gateDigest(host, code)` 計算摘要。不可把原碼放進 Compose、日誌或 Git。
- 各專案只提供公開的 `RP_HOST` 與當站的 `RP_GATE_DIGEST`。`CALOUD_GEN_RP_WRAP` 由平台按環境獨立產生，只注入該站的 `RP_WRAP`。只有 `CALOUD_ENV=production` 才接受機構登入。驗證環境只回應 `/` 及 `/health` 的健康檢查。
- Caloud 代理必須保留 Host，覆寫 X-Forwarded-Host 和 X-Forwarded-Proto。僅在兩個主機標頭與本站一致且為 HTTPS 時進入驗收頁。不得對外直接公開服務埠。代理、應用及追蹤系統都要核實不記錄查詢字串、授權表頭、Cookie、密鑰與請求內容。
- 設定、已開始的輪次與結果各自加密落盤。資料卷 `/srv/records` 僅限執行者存取。保留原包裝鑰、進入碼與加密卷才能恢復資料。重啟不恢復瀏覽器工作階段。舊資料無法解封時停止，禁止自動清空重建。
- 客戶端資料只寫入一次。格式錯誤可以直接修正。若已保存格式正確卻屬於另一站的密鑰、輸入錯誤的有效格式輪次、遺失進入碼或需要新一輪，須停止驗收、查核機構與證據後另行處理。不能把未知憑據覆蓋成新資料。
- 啟動站台、簽署試辦名冊與核准驗收證明仍受原站的角色限制。兩站只能產生指定輪次的比對摘要。請依照[雙站驗收流程](../../docs/caloud-pilot.md#兩個獨立驗收後端)逐項查核。合成測試不能充當實站證據。

## 本機重現

在 `bae80fa` 的獨立副本加入本目錄，使用 Node.js 24.22.1、鎖定版本的應用與瀏覽器測試依賴。排除實站環境檔、授權、金鑰及資料卷。下列為開發測試，管理員無須執行。

```sh
work="$(mktemp -d)"
node deploy/private-pilot/assemble.mjs "$work/site"
node --test "$work/site/portal.test.mjs"
PILOT_TEST_BUILD="$work/site" node --test deploy/private-pilot/docker.test.mjs
docker compose --project-directory "$work/site" -f "$work/site/.caloud/compose.yml" config --quiet
```

組裝工具核對 [SDK](../../app/sdk/acceptance.ts) 與另外兩份依賴原始碼的摘要，使用 esbuild 0.28.2 與 jose 6.3.0。組裝時只寫入新的儲存庫外目錄，`template` 是組裝輸入。映像只取組裝後的 `runtime.mjs` 和相依授權。Docker 測試要求本機已有 `node:24.22.1-bookworm-slim` 映像，建立無外網、無主機路徑掛載的測試容器與一次性卷，檢查後僅清除當次資源。

```sh
export CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
(
  cd app &&
  CAFECA_NETWORK=borgchain CAFECA_STANDALONE=1 CALOUD_ENV=verify NEXT_TELEMETRY_DISABLED=1 npm run build &&
  npm test &&
  node --conditions react-server --import tsx ../deploy/private-pilot/sdk.test.mjs &&
  PILOT_TEST_RUNTIME="$work/site/runtime.mjs" node --conditions react-server --import tsx ../deploy/private-pilot/browser.test.mjs
)
(cd experiments/identity-browser && npm run test:pilot && npm run test:acceptance)
```

瀏覽器測試用 OpenSSL 和本輪臨時公鑰建立本機 HTTPS。`pilot.example`、`one.example`、`two.example` 全部映射至 `127.0.0.1`，其餘名稱停止解析。測試使用合成名冊、合成機構、虛擬 Passkey 和模擬節點。本站單人雙 Passkey 的提案流程由 `test:pilot` 另行覆蓋。機構流程使用原專案的驗收夾具，沒有代替管理員完成實站提案。

## 獨立分支發布

兩個專案均固定使用獨立分支 `deploy/private-pilot-bae80fa` 的已核對完整 commit，Caloud 根目錄填 `deploy/private-pilot/site`。重新組裝後請先用 `diff -r "$work/site" deploy/private-pilot/site` 核對八個檔案，包含兩份隱藏的 Caloud 設定。請勿直接部署原儲存庫的 `app`、本原始碼目錄或 `template`。解析結果應只有 `rp:10003`。兩個專案的 production 平台主機名須分開讀回，再新增各自的 CNAME。主網域、www 及任何既有服務都不需要改指向。

Caloud 的建置目錄使用上述子目錄，測試沙箱則以儲存庫根目錄為起點。驗證計畫會先切換到組裝好的站台，再執行測試。從儲存庫根目錄可用下行重現。

```sh
(cd deploy/private-pilot/site && node --test portal.test.mjs)
```

服務明列原有的 1 核、1 GiB 預設上限，讓 Caloud 排程時納入足額資源。另需注意驗證沙箱使用全平台建置設定。若日誌出現 `range of CPUs`，請核對所選 Runner 的實體核心數和建置上限，確認建置、測試與兩條健康檢查都能正常執行後再上線。保留其他專案和平台共用設定。
