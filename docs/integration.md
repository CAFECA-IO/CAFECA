# 第三方機構私密登入

使用者在 CAFECA 看見機構名稱、完整來源和要求的資料，決定是否用 Passkey 登入。機構在自己的伺服器驗章，依 `issuer + clientId + sub` 建立本地會員。登入沒有轉帳、代理、企業代表或文件簽署權限。需要授權其他操作時，請發起對應的獨立流程。

## 選擇最小範圍

| 需求 | SDK 選項 | 取得的資料與限制 |
| --- | --- | --- |
| 一般登入 | `{}` | `openid` 回傳此帳戶在該機構來源的隨機 `sub`，不同網站取得不同代號 |
| 查驗目前實名 | `{ l2: true }` | 額外取得 `l2: true`。只有已通過正式 L2 且狀態一致才發放 |
| 同一網站辨識多帳戶 | `{ pairwise: true }` | 同時要求 `l2 pairwise_id`。同一自然人在此來源共用一個代號，跨來源各自獨立。不可用它直接合併帳戶 |
| 另行申請資料調閱 | `{ receipt: true }` | 有效的機構調閱設定及使用者同意才取得關係收據。收據本身不含實名欄位 |

登入回應不含 `account`、錢包地址、裝置公鑰、Passkey 識別碼、姓名、聯絡方式或鏈上交易。CAFECA 知道哪位使用者登入哪一家機構。若另行取得識別資料、簽章證據或公開交易，仍然可能跨站關聯。不要額外要求用戶提交地址作為登入條件。

## 登記與續期

1. 機構提供名稱、歸屬審查編號及固定 HTTPS 回呼，例如 `https://shop.example/callback`。不接受萬用字元、查詢字串、片段、認證資訊或任意轉址。每個 origin 含非預設連接埠獨立登記。
2. 管理員使用 Passkey 登入 `/admin/rp` 的「網站隱私登入」。由機構發布畫面指定的 `_cafeca-login.<host>` TXT，原管理員須在 30 分鐘內完成核對。DNS 只證明目前的控制權，組織歸屬另行查核。
3. 以安全管道交付一次顯示的客戶端密鑰，只存於機構後端。90 天內重驗並換發。續期保留客戶端 ID 及代號範圍，舊密鑰與舊版請求立即失效。曾登記的來源不可當成新機構重新註冊，網域轉手時先停用及審查。
4. 機構後端釘選 `issuer`。查 `/.well-known/cafeca-configuration` 的 `protocol=cafeca-private`、`enabled=true`，以及 `/.well-known/openid-configuration` 的 `issuer`、`cafeca_modes_supported=["A"]` 和各端點。停用或錯誤時中止。此為 CAFECA 的限定協定，沒有通用 UserInfo、更新權杖或公開錢包備援路徑。

## 託管站的分級驗收

登記成功只會取得客戶端資格。請聯絡站台管理員，依[分級流程](caloud-operations.md#雙機構驗收)取得限時試辦。兩家獨立 HTTPS 後端各自使用 [驗收 SDK](../app/sdk/acceptance.ts) 的 `Runner` 介面。`exerciseLogin` 在指定測試帳戶上核對探索文件、核准、取消、驗章、狀態及跨站代號。禁止傳入真實帳戶或記錄原始權杖。

函式回傳 `checks` 和 `outstanding`。後者列出必須補驗的項目。驗收者獨立核對拒絕、撤權、換鑰、日誌與資格條件後才可簽署完整報告。每一個 client ID 和完整 scope 分開核准。遇拒絕、失效或暫時無法核對時立即停用該次授權。續期和改版均須重新驗收，不能自動降級。

若站台採用[單人試辦](caloud-pilot.md#兩個獨立驗收後端)，每家機構獨立執行 `exerciseInstitution`。在各自的後端驗章，僅傳回本輪摘要，由驗收人員離線 `mergeInstitutions`。最小範圍可用 [openid 範例](../app/examples/private-pilot/site.ts)。登記回呼固定為 HTTPS 來源加 `/callback`，不可交換機構密鑰、登入權杖或原始使用者代號。

## 串接後端

使用 [Node.js SDK](../app/sdk/cafeca-private.ts) 和 `jose`。`institution` 取自伺服器設定，包含 `issuer`、`clientId`、`secret`、`redirect`。下面的 `attempts` 為機構自己的短期儲存，需綁定發起登入的瀏覽器工作階段。`takeOnce` 要以單一交易讀取並刪除待驗資料。`absoluteCallback` 由已釘選的公開來源和原始回呼路徑組成。

```ts
import { beginLogin, finishLogin, currentL2 } from "./cafeca-private";

// 在發起端建立短期記錄，只將 url 交給瀏覽器。
const { attempt, url } = await beginLogin(institution, { l2: true });
await attempts.save(sessionId, attempt.state, attempt, attempt.expires);
response.redirect(url);

// 在獨立的回呼處理器兌換一次性授權碼。
const login = await finishLogin(institution, absoluteCallback,
  state => attempts.takeOnce(sessionId, state));
const stillQualified = await currentL2(institution, login.sub, login.access);
if (!stillQualified) throw new Error("需要重新確認實名資格");
const member = await members.findOrCreate(login.issuer, institution.clientId, login.sub);
```

收到 `error=access_denied` 時核對 `iss`、回呼及本次 `state`，消耗待驗資料並結束。錯誤、逾期或驗章失敗須重新開始。兌換成功後更新本地 session ID，清除帶有授權碼的網址。不要將密鑰、驗證碼、原始回呼、完整權杖或收據寫入網頁、分析工具、伺服器日誌及瀏覽器儲存。一般登入使用 `currentLogin(institution, login.sub, login.access)` 確認授權。依賴實名資格的操作須在執行前改用 `currentL2` 再次確認。回傳失效或複查失敗時請停止相應操作。

## HTTP 與驗證

```mermaid
sequenceDiagram
  participant RP as 機構後端
  participant UA as 使用者瀏覽器
  participant ID as CAFECA
  participant Node as 自有 BORG 節點
  RP->>ID: PAR 提交範圍、回呼及 PKCE 挑戰
  ID-->>RP: 短期 request_uri
  RP-->>UA: 導向已釘選的授權頁
  UA->>ID: 查看來源、選擇帳戶、Passkey 同意
  ID-->>UA: 導回原站並附 code、state、iss
  UA->>RP: 回呼
  RP->>ID: 後端身分及 code_verifier
  opt 要求正式 L2
    ID->>Node: 同一確認高度核對資格、裝置與復原狀態
  end
  ID-->>RP: 短效登入簽章與存取權杖
  RP->>ID: 取目前的驗章公鑰或複查資格
```

後端 POST 一律使用 `Authorization: Basic base64(clientId:secret)` 與 `application/x-www-form-urlencoded`，不得附加 Cookie、Origin 或 URL 查詢參數。每個參數只出現一次。固定使用相同的 HTTPS 簽發者，禁止跟隨轉址。

| 路徑 | 參數與結果 |
| --- | --- |
| `POST /api/federation/par` | `client_id` 與 Basic 的識別碼一致，`response_type=code`、`mode=A`、`action=login`、`redirect_uri`、`scope`、`state`、`nonce`、`code_challenge_method=S256`、`code_challenge`。獨立隨機值採 32 位元組無填充 base64url。回傳 201，請求有效 240 秒 |
| `GET /authorize` | 瀏覽器只傳 `client_id` 與 `request_uri`。拒絕與同意都會消耗請求，授權碼有效 60 秒 |
| `POST /api/federation/token` | `grant_type=authorization_code`、`code`、`code_verifier`、`redirect_uri`。一次性兌換，權杖最長 120 秒且不超過資格期限 |
| `GET /api/federation/jwks` | 只採用 `keys` 中符合 `cafeca_active_kid` 的 ES256 公鑰。`cafeca_next_keys` 只供預告 |
| `POST /api/federation/status` | 傳 `sub` 與 `access_token`。須核對 `active` 與 `sub`，需要 L2 時同時核對 `l2`。無法確認時停止 |

驗章須核對 `typ=cafeca-id+jwt`、`alg=ES256`、`kid`、簽發者、唯一受眾、挑戰、簽發與驗證時間、到期時間、`mode`、`action`、`at_hash` 和原核准範圍。SDK 拒絕多餘欄位。使用者可在 `/security` 用 Passkey 撤回本站授權，會使待兌換碼、短期複查和收據失效。已交付的資料、機構本地工作階段與已簽發的離線簽章需要機構另行管理。

## 調閱與驗收

調閱另需有效 DPA、相符的網站來源、獨立 RP 登記、公鑰和調閱密鑰。請以 `receipt`、用途、依據及最少欄位提出[資料調閱申請](api/public.md#apirpdisclosures)。按案同意與兩人覆核仍適用。資料包使用獨立的 `/api/federation/disclosure-keys`。

上線前至少驗證兩個不同 origin、同人多帳戶、取消、重播、錯誤回呼、續期、掛失、撤權和節點離線。合成範例見[路由與 SDK 測試](../app/src/server/federation/login.test.ts)和[瀏覽器測試](../experiments/identity-browser/check.mjs)。機構無法透過正式 API 選擇零知識模式。詳見[信任界線與換鑰](identity-services.md)。
