import type { Topic } from "@/server/activation/approval";
import { type Preview, type Status } from "./workflow";

const digest = /^[\da-f]{64}$/;
const sensitive = /"(?:d|k|seed|password|token|private[_-]?key|secret|mnemonic|rawTransaction|accessToken|keystore|recoveryCode|client_secret|signed)"\s*:|BEGIN [\w ]*PRIVATE KEY/i;
type Document = { body: Record<string, unknown>; proofs: [string] };

export function example(topic: Topic) {
  return topic === "pilot" ? "雙站測試證明" : "單一機構驗收證明";
}

// Info: (20261228 - Luphia) 本機選檔限於兩種私密登入驗收報告。任何部署操作都只能引用站內已驗章的證明。
export async function readProof(file: File, topic: Topic, data: Status) {
  if (topic !== "pilot" && topic !== "private") throw new Error("部署只接受 CAFECA 自動取得的證明。");
  if (file.size > 480_000 || !file.name.toLowerCase().endsWith(".json")) throw new Error("請選擇 480 KB 以內的 JSON 檔。");
  let value: Document;
  try { value = JSON.parse(await file.text()); } catch { throw new Error("檔案格式錯誤，請重新取得 JSON。"); }
  if (!value?.body || typeof value.body !== "object" || Array.isArray(value.body) || Object.keys(value).length !== 2 ||
    !Array.isArray(value.proofs) || value.proofs.length !== 1 || typeof value.proofs[0] !== "string" ||
    !/^[\w-]{86}$/.test(value.proofs[0]) || sensitive.test(JSON.stringify(value))) {
    throw new Error("只接受已簽署的公開證明。請勿選擇金鑰、備份、未簽署草稿或交易封包。");
  }
  const body = value.body;
  if (!Array.isArray(body.parties) || !Array.isArray(body.testers) || !Object.hasOwn(body, "target") ||
    (body.target === null) !== (topic === "pilot") || ["plan", "deployment", "factory"].some(k => Object.hasOwn(body, k)))
    throw new Error("請選擇" + example(topic) + "。");
  if (body.release !== data.release?.digest || body.anchor !== data.anchor) throw new Error("證明不屬於本站目前的發布版本，請核對站台和版本。");
  if (typeof body.expires !== "number" || !Number.isSafeInteger(body.expires) || body.expires <= Date.now())
    throw new Error("這份證明已過期或期限無效。請先確認原操作的結果，再取得有效證明。");
  return value;
}

export async function contentDigest(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const result = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(result), b => b.toString(16).padStart(2, "0")).join("");
}

export function checkPreview(view: Preview, topic: Topic, hash: string, pending?: Status["pending"][number]) {
  if (!digest.test(hash) || view.topic !== topic || view.digest !== hash || !digest.test(view.base) || !Number.isSafeInteger(view.expires) ||
    (topic === "deploy" && !view.execution))
    throw new Error("預覽與已核對的內容不一致，請重新檢查。");
  if (pending && (pending.topic !== topic || pending.candidate !== hash || pending.base !== view.base || pending.summary !== view.summary))
    throw new Error("內容或版本與原提案不符。請核對原提案，不可用其他內容覆核。");
}

const issues: Record<string, string> = {
  WEB_NOT_READY: "部署進度已變更，請重新檢查。原操作不會自動重送。",
  WEB_OPERATOR: "請使用此次開站授權的同一位管理員和兩把已驗證 Passkey。",
  WEB_STATION: "站台暫時無法核實此次核准。請重新檢查目前的進度。",
  WEB_NOT_PROVISIONED: "開站計畫尚未啟用，請等候站台完成授權。",
  RECONCILE_NONCE: "部署序號與鏈上紀錄不同。請先核對交易收據，勿重送。",
  RECONCILE_PREVIOUS_ORDER: "先前工單仍有效或進度不符。請先核對派送紀錄與收據。",
  CREATE_OCCUPIED: "預測地址已有合約。請先確認原部署結果，勿重送。",
  USE_EXISTING_DEPLOYMENT: "已有部署紀錄。請核對現有合約，改用簽署的匯入清單。",
  BOLT_INSUFFICIENT: "部署費用尚未備妥，請重新檢查餘額，等候系統處理。",
  DELIVERY_EXPIRED: "簽署內容已到期，請重新檢查。",
  DELIVERY_MISSING: "尚未收到簽署內容，請稍後重新檢查。",
  DELIVERY_UNSAFE: "未能安全讀取簽署內容。請由維運人員檢查服務。",
  DELIVERY_CHANGED: "簽署內容已變更。請重新核對，原提案不能改用其他內容。",
  PILOT_ORDER_CHANGED: "部署工單與試辦核准的批次或版本不同。",
  PILOT_PLAN_LOCKED: "目前的部署計畫已鎖定，請核對原核准內容與目錄狀態。",
  WRONG_DEPLOYMENT_SITE: "工單與本站、鏈或授權期限不符。",
  PILOT_RECEIPTS_REQUIRED: "請改用包含完整交易收據的已簽署清單。",
  PILOT_ACTIVITY_REQUIRED: "雙站登入及取消次數尚未達標，請先完成驗收。",
  BROWSER_REVISION_MISMATCH: "瀏覽器仍在使用舊版設定。請重新載入整個頁面。",
  RELOAD_REQUIRED: "設定已變更，請重新載入整個頁面。",
  MANIFEST_STALE: "清單與現有版本或有效期限不符。請取得本版的簽署清單。",
  EVIDENCE_EXPIRED: "證明已過期，請確認目前的開站進度。",
};
export function explain(message: string) {
  return Object.hasOwn(issues, message) ? issues[message] + "（" + message + "）" : message;
}
