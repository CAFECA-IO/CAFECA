import "server-only";
import { checkSession, type Actor } from "./access";
import { createHash } from "crypto";
import { existsSync, promises as fs } from "fs";
import path from "path";
import { hashMessage, type Address, type Hex } from "viem";
import { writeAudit } from "./audit";
import { HttpError } from "./session";
import { read, update } from "./store";
import { SIGNATURE_ERROR, verifyAccountSignature } from "./passkey-auth";

/**
 * Info: (20261004 - Luphia)
 * 服務條款與隱私權告知的同意紀錄（規格 §16.6 P3-B2）
 *
 * 條款內容放在 content/terms/<版本>/{terms,privacy}.md；TERMS_VERSION 指定目前版本（預設為草案版本）。
 * 使用者以 Passkey 簽署「版本＋內容雜湊＋帳戶」的訊息（ERC-1271 驗證），簽章與時間存證並寫入稽核紀錄。
 * 版本變更後，所有人都要重新同意才能繼續使用；實名驗證送件也要求已同意目前版本。
 */

const dir = (v: string) => path.join(/*turbopackIgnore: true*/ process.cwd(), "content", "terms", v);

/**
 * Info: (20261209 - Luphia)
 * 正式版與生效時間（臺灣時間）：時間一到自動改用新版本，所有人需重新同意才能繼續使用。
 * 2027-01：新增第六條之一「AI Agent」與隱私權告知的 AI Agent 項目。
 */
const SCHEDULE: { version: string; from: number }[] = [
  { version: "2026-12", from: 0 },
  { version: "2027-01", from: Date.parse("2027-01-01T00:00:00+08:00") },
];

/** Info: (20261209 - Luphia) 依生效時間的目前正式版 */
const scheduledVersion = (now = Date.now()) => {
  const list = SCHEDULE.filter((x) => x.from <= now && existsSync(path.join(dir(x.version), "terms.md")));
  return list.length ? list[list.length - 1].version : SCHEDULE[0].version;
};

/** Info: (20261209 - Luphia) 下一個已排定、尚未生效的版本（供生效前公告） */
export const upcomingTerms = (now = Date.now()) => SCHEDULE.find((x) => x.from > now && existsSync(path.join(dir(x.version), "terms.md"))) ?? null;

/** Info: (20261209 - Luphia) 目前版本：TERMS_VERSION 可指定（測試或提前生效）；指定的資料夾不存在時（例如已移除的草案），改用依生效時間的正式版 */
export const termsVersion = () => {
  const def = scheduledVersion();
  const v = process.env.TERMS_VERSION?.trim();
  if (!v || v === def) return def;
  if (/^[A-Za-z0-9._-]+$/.test(v) && existsSync(path.join(dir(v), "terms.md"))) return v;
  console.warn(`[terms] TERMS_VERSION=${v} 的條款不存在，改用 ${def}`);
  return def;
};

export async function termsDocs(v = termsVersion()) {
  if (!/^[A-Za-z0-9._-]+$/.test(v)) throw new Error("TERMS_VERSION 格式錯誤");
  const [terms, privacy] = await Promise.all([fs.readFile(path.join(dir(v), "terms.md"), "utf8"), fs.readFile(path.join(dir(v), "privacy.md"), "utf8")]);
  const hash = createHash("sha256").update(terms).update("\n\u0000\n").update(privacy).digest("hex");
  return { version: v, hash, terms, privacy, draft: v.startsWith("draft") };
}

export function termsMessage(account: Address, version: string, hash: string) {
  return ["CAFECA 服務條款與隱私權告知", `版本：${version}`, `內容雜湊：${hash}`, `帳戶：${account}`, "我已閱讀並同意"].join("\n");
}

/** Info: (20261211 - Luphia) 已排定、尚未生效的新版：版本、生效時間與重點摘要（content/terms/<版本>/summary.md，不列入內容雜湊） */
export async function upcomingInfo(now = Date.now()) {
  const u = upcomingTerms(now);
  if (!u) return null;
  const summary = await fs.readFile(path.join(dir(u.version), "summary.md"), "utf8").catch(() => "");
  return { version: u.version, effectiveAt: u.from, summary: summary.split("\n").map((l) => l.replace(/^- /, "").trim()).filter(Boolean) };
}

export async function termsStatus(me: Address) {
  const d = await termsDocs();
  const s = await read();
  const list = s.termsConsents?.[me.toLowerCase()] ?? [];
  const cur = list.find((c) => c.version === d.version && c.hash === d.hash);
  const upcoming = await upcomingInfo();
  // Info: (20261211 - Luphia) 生效前公告：每位會員對每個新版收到一次系統通知（小鈴鐺；有登記 Email 時另寄）
  if (upcoming && !s.termsNotices?.[me.toLowerCase()]?.includes(upcoming.version)) {
    await update((st) => {
      st.termsNotices ??= {};
      st.termsNotices[me.toLowerCase()] = [...(st.termsNotices[me.toLowerCase()] ?? []), upcoming.version];
    });
    const day = new Date(upcoming.effectiveAt).toLocaleDateString("zh-TW", { timeZone: "Asia/Taipei", year: "numeric", month: "long", day: "numeric" });
    const { notify } = await import("./email");
    await notify(
      me,
      "CAFECA 服務條款與隱私權告知將於" + day + "更新",
      `新版（${upcoming.version}）將於 ${day} 生效，生效後請以 Passkey 重新同意。主要變更：\n${upcoming.summary.map((x) => `・${x}`).join("\n")}`,
      { url: `/terms?v=${upcoming.version}`, importance: "important" },
    ).catch(() => undefined);
  }
  return {
    version: d.version,
    hash: d.hash,
    draft: d.draft,
    accepted: !!cur,
    acceptedAt: cur?.at ?? null,
    message: termsMessage(me, d.version, d.hash),
    history: list.map((c) => ({ version: c.version, at: c.at })),
    upcoming,
  };
}

export async function acceptTerms(actor: Actor, origin: string, version: string, signature: Hex) {
  const me = actor.address;
  const d = await termsDocs();
  if (version !== d.version) throw new HttpError(409, "條款已更新，請重新閱讀");
  // Info: (20261207 - Luphia) 鏈下驗證（計畫 I-1）：區塊鏈異常時仍可簽署同意
  const sigCheck = await verifyAccountSignature(me, hashMessage(termsMessage(me, d.version, d.hash)), signature, origin);
  if (!sigCheck.ok) throw new HttpError(sigCheck.reason === "key-unavailable" ? 503 : 400, sigCheck.reason === "key-unavailable" ? SIGNATURE_ERROR[sigCheck.reason].message : "Passkey 簽章驗證失敗");
  await update((s) => {
    checkSession(s, actor);
    if (sigCheck.keyId !== actor.keyId) throw new HttpError(403, "請使用本次登入的 Passkey");
    s.termsConsents ??= {};
    const k = me.toLowerCase();
    s.termsConsents[k] = [...(s.termsConsents[k] ?? []).filter((c) => !(c.version === d.version && c.hash === d.hash)), { version: d.version, hash: d.hash, at: Date.now(), signature }];
  });
  await writeAudit({ who: `user:${me}`, action: "terms.accept", version: d.version, contentHash: d.hash });
}

export async function requireTerms(me: Address) {
  if (!(await termsStatus(me)).accepted) throw new HttpError(428, "請先閱讀並同意最新的服務條款與隱私權告知");
}

export async function termsStats() {
  const d = await termsDocs();
  const s = await read();
  const all = Object.values(s.termsConsents ?? {});
  return { version: d.version, hash: d.hash, draft: d.draft, accepted: all.filter((l) => l.some((c) => c.version === d.version && c.hash === d.hash)).length, everAccepted: all.length };
}
