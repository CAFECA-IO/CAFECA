import { token } from "./vault.mjs";

const style = `
*{box-sizing:border-box}html{font:16px/1.65 -apple-system,BlinkMacSystemFont,"PingFang TC","Noto Sans TC",sans-serif;background:#f7f6f9;color:#241f2c}
body{margin:0;min-height:100svh;display:grid;place-items:center;padding:clamp(16px,4vw,44px)}
article{width:min(100%,476px);min-width:0}header,footer,.line{display:flex;align-items:center;justify-content:space-between;gap:10px}
header{padding:0 4px 20px;font-weight:750;letter-spacing:1.8px;font-size:19px}header span{display:flex;align-items:center;gap:9px}
svg{width:28px;height:28px;fill:var(--ink)}b{font-size:14px;font-weight:600;letter-spacing:.04em;color:var(--ink);background:var(--tint);border-radius:10px;padding:6px 12px}
main{padding:clamp(20px,6vw,36px);border:1px solid #e5e1ea;border-radius:24px;background:white;box-shadow:0 12px 32px #31214109}
h1{margin:8px 0 10px;letter-spacing:-.025em;font-size:clamp(23px,5.5vw,29px);line-height:1.35}
p{margin:0;color:#595262;overflow-wrap:anywhere}.stage{color:var(--ink);font-weight:650;font-size:14px}
label{display:block;font-size:15px;font-weight:600;margin-top:18px}input,button{display:block;border-radius:12px;width:100%;font:inherit}
input{font-size:16px;font-weight:400;margin:6px 0 0;padding:12px 14px;border:1px solid #c7bfcd;min-width:0;color:#241f2c}
button{appearance:none;border:0;background:var(--ink);color:white;padding:13px 15px;margin:24px 0 0;font-weight:650;cursor:pointer}
button:hover{filter:brightness(.93)}:focus-visible{outline:3px solid #db9225;outline-offset:3px}
footer{color:#64596d;font-size:13px;padding:15px 3px 0;flex-wrap:wrap}
footer button,a{background:none;color:var(--ink);font-weight:600;text-decoration:underline;margin:0;width:auto;padding:5px 0}
code{font:13px/1.5 ui-monospace,monospace;overflow-wrap:anywhere}
.progress{display:flex;gap:5px;margin:12px 0 21px}.progress i{flex:1;height:5px;border-radius:9px;background:#ece8ef}
.progress .done{background:var(--ink)}.progress .now{background:var(--ink);opacity:.5}
.note{padding:12px 15px;margin-top:17px;border:1px solid var(--tint);background:var(--tint);border-radius:12px;color:var(--ink);font-size:14px}
@media(max-width:365px){header{font-size:16px;letter-spacing:1px}header span{gap:6px}svg{width:22px;height:22px}b{font-size:13px;padding:6px 9px}}
[role=alert]{margin:12px 0;color:#91243b;font-weight:550}
`;

export const privacy = {
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow, noarchive",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

const field = (name, label, length, secret = false) =>
  `<label>${label}<input name="${name}" type="${secret ? "password" : "text"}" autocomplete="off"
    spellcheck="false" autocapitalize="off" required minlength="${length}" maxlength="${length}" pattern="[a-zA-Z0-9_\\-]{${length}}"></label>`;

const form = (path, csrf, text, inputs = "") =>
  `<form method="post" action="/${path}" autocomplete="off">${csrf ? '<input type="hidden" name="csrf" value="' + csrf + '">' : ""}
   ${inputs}<button type="submit">${text}</button></form>`;

// Info: (20261229 - Luphia) 每頁只有一個主要動作。儲存機構憑據後不回填任何欄位，不在錯誤畫面顯示請求內容。
function screen(s) {
  if (!s) return ["限定測試人員", "輸入本站進入碼", "請使用這家機構專屬的進入碼。兩家機構的進入碼不能互用。",
    form("access", null, "進入驗收站", field("code", "進入碼", 43, true))];
  if (s.packet) return ["五次操作已完成", "本站驗收摘要已備妥", "已核對三個測試身分、一次重複登入與一次取消。請將摘要交給驗收人員，兩站結果會分開核對。",
    form("download", s.csrf, "下載本站摘要")];
  if (s.busy) return ["驗證進行中", "請返回原本的分頁", "正在核對登入結果。請回到原本的分頁查看進度。", ""];
  if (s.step?.sent) return ["等待登入結果", "請回到 CAFECA", "這次登入已開始。如果已關閉原分頁，請先結束這次請求，再從身分 A 重新開始。",
    form("abandon", s.csrf, "結束這次請求")];
  if (s.step) {
    const { index, label, allow } = s.step;
    const title = allow ? "用測試身分 " + label + " 登入" : "取消這次登入";
    const text = allow ? (index === 3 ? "這次請選回第一次使用的 A，確認同一家機構可辨識重複登入。" :
      "在 CAFECA 選擇測試身分 " + label + " 的 Passkey，確認機構名稱後同意登入。") :
      "到 CAFECA 按「取消並返回網站」。這次不需使用 Passkey。";
    const progress = '<div class="progress" aria-hidden="true">' + Array.from({ length: 5 }, (_, i) =>
      '<i class="' + (i < index ? "done" : i === index ? "now" : "") + '"></i>').join("") + '</div>';
    return ["第 " + (index + 1) + " 步，共 5 步" + progress, title, text, form("next", s.csrf, allow ? "前往 CAFECA 登入" : "前往 CAFECA 取消登入")];
  }
  if (!s.client) return ["機構設定", "連結這家機構", "請從 CAFECA 機構管理頁取得本站的兩個欄位，確認回呼網址後再儲存。密鑰只會在該頁顯示一次。",
    form("enroll", s.csrf, "加密儲存", field("client", "客戶端代號（Client ID）", 46) + field("secret", "機構密鑰", 43, true))];
  if (s.failed) return ["本輪尚未完成", "驗證已停止", "請核對試辦是否有效、回呼與身分是否正確。已停止本次請求，沒有產生通過紀錄。", form("retry", s.csrf, "回到本輪準備頁")];
  return [s.run ? "已保存本輪代號" : "機構設定已加密保存", s.run ? "重新開始本輪驗收" : "準備三個驗收身分",
    "使用專用 Passkey 依序登入 A、B、C、A，最後取消一次。請勿使用管理員或正式會員身分。",
    form("start", s.csrf, s.run ? "從 A 重新開始" : "開始驗收", s.run ? "" : field("run", "開站管理頁的本輪代號", 43))];
}

export function page(policy, s = null, warning = "") {
  const nonce = token();
  const [stage, title, text, button] = screen(s);
  const color = policy.label === "甲" ? "--ink:#77338a;--tint:#f6ecf8" : "--ink:#0c6760;--tint:#e7f6f2";
  const action = s?.step && !s.busy ? " " + policy.issuer : "";
  const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title} · ${policy.label}站 · CAFECA</title><style nonce="${nonce}">:root{${color}}${style}</style></head>
    <body><article><header><span><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M30 8 16 0 2 8v16l14 8 14-8-6-3.4-8 4.6-8-4.6v-9.2l8-4.6 8 4.6z"/><circle cx="16" cy="16" r="4"/></svg>CAFECA</span><b>${policy.label}站 · 私密登入</b></header>
    <main><div class="stage">${stage}</div><h1>${title}</h1><p>${text}</p>
    ${s && !s.client ? '<div class="note">回呼網址<br><code>https://' + policy.host + '/callback</code></div>' : ""}
    ${warning ? '<p role="alert">' + warning + '</p>' : ""}${button}</main>
    <footer><span>僅限 openid · 不提供錢包地址</span>${s && !s.busy ? form("logout", s.csrf, "離開本站") : ""}</footer>
    </article></body></html>`;
  return new Response(html, { status: warning ? 400 : 200, headers: { ...privacy,
    "content-type": "text/html; charset=utf-8", "referrer-policy": "same-origin",
    "content-security-policy": "default-src 'none'; style-src 'nonce-" + nonce +
      "'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" + action } });
}
