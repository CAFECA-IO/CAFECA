import "server-only";
import { createHash, randomInt, timingSafeEqual } from "crypto";
import { getAddress, type Address } from "viem";
import { writeAudit } from "./audit";
import { env } from "./env";
import { sendMail } from "./mail";
import { addSystemNotice } from "./system-notices";
import { HttpError } from "./session";
import { read, update } from "./store";

/**
 * Info: (20261208 - Luphia)
 * 聯絡 Email（選填）：以 6 位數驗證碼確認後保存，用於重要通知（例如久未使用的帳號即將刪除、代稱被管理者變更）。
 * - 驗證碼只存雜湊，10 分鐘有效，最多嘗試 5 次；每 60 秒最多寄一次、每小時最多 5 次
 * - 稽核紀錄只記遮罩後的 Email
 * - 未登記 Email 的使用者無法收到事先通知（服務條款第八條）
 */

const CODE_TTL = 10 * 60_000;
const MAX_TRIES = 5;
const RESEND_GAP = 60_000;
const HOURLY = 5;

const norm = (e: string) => e.trim().toLowerCase();
const valid = (e: string) => e.length <= 254 && /^[^\s@<>()[\]\\,;:"]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(e);
const codeHash = (k: string, email: string, code: string) => createHash("sha256").update(`${env.sessionSecret()}:email:${k}:${email}:${code}`).digest("hex");

export function maskEmail(e: string) {
  const [u, d] = e.split("@");
  if (!d) return "***";
  return `${u.slice(0, Math.min(2, u.length))}${"*".repeat(Math.max(1, u.length - 2))}@${d}`;
}

export async function emailStatus(me: Address) {
  const s = await read();
  const k = me.toLowerCase();
  const cur = s.emails?.[k] ?? null;
  const p = s.emailCodes?.[k];
  return {
    email: cur?.email ?? null,
    verifiedAt: cur?.verifiedAt ?? null,
    pending: p && p.exp > Date.now() ? { email: p.email, expiresAt: p.exp } : null,
  };
}

/** Info: (20261208 - Luphia) 已驗證的 Email（寄通知用） */
export async function verifiedEmailOf(account: string): Promise<string | null> {
  return (await read()).emails?.[account.toLowerCase()]?.email ?? null;
}

export async function sendEmailCode(me: Address, raw: string) {
  const email = norm(raw);
  if (!valid(email)) throw new HttpError(400, "Email 格式不正確");
  const k = me.toLowerCase();
  const now = Date.now();
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await update((s) => {
    const p = s.emailCodes?.[k];
    const recent = (p?.sentAt ?? []).filter((t) => now - t < 3600_000);
    if (recent.length && now - recent[recent.length - 1] < RESEND_GAP) throw new HttpError(429, "請稍候 1 分鐘再重新寄送");
    if (recent.length >= HOURLY) throw new HttpError(429, "寄送次數過多，請 1 小時後再試");
    s.emailCodes ??= {};
    s.emailCodes[k] = { email, hash: codeHash(k, email, code), exp: now + CODE_TTL, tries: 0, sentAt: [...recent, now] };
  });
  try {
    await sendMail({
      to: email,
      subject: `CAFECA Email 驗證碼 ${code}`,
      text: `你的 CAFECA 驗證碼是：${code}\n\n請在 10 分鐘內於 CAFECA App 輸入，完成聯絡 Email 登記。\n如果不是你本人操作，請忽略這封信。`,
    });
  } catch (e) {
    // Info: (20261208 - Luphia) 沒寄出去：撤回這組驗證碼（不計入寄送次數）
    await update((s) => {
      const p = s.emailCodes?.[k];
      if (p?.exp === now + CODE_TTL) delete s.emailCodes![k];
    });
    throw e;
  }
  return { email, expiresAt: now + CODE_TTL };
}

export async function verifyEmailCode(me: Address, code: string) {
  const k = me.toLowerCase();
  const c = code.trim();
  const email = await update((s) => {
    const p = s.emailCodes?.[k];
    if (!p || p.exp < Date.now()) throw new HttpError(400, "驗證碼已過期，請重新寄送");
    if (p.tries >= MAX_TRIES) throw new HttpError(429, "嘗試次數過多，請重新寄送驗證碼");
    p.tries++;
    const a = Buffer.from(codeHash(k, p.email, c));
    const b = Buffer.from(p.hash);
    if (!/^\d{6}$/.test(c) || a.length !== b.length || !timingSafeEqual(a, b)) return null;
    s.emails ??= {};
    s.emails[k] = { email: p.email, verifiedAt: Date.now() };
    delete s.emailCodes![k];
    return p.email;
  });
  if (!email) throw new HttpError(400, "驗證碼不正確");
  await writeAudit({ who: `user:${getAddress(me)}`, action: "email.verify", email: maskEmail(email) });
  return { email };
}

export async function removeEmail(me: Address) {
  const k = me.toLowerCase();
  const had = await update((s) => {
    const e = s.emails?.[k]?.email;
    delete s.emails?.[k];
    delete s.emailCodes?.[k];
    return e;
  });
  if (had) await writeAudit({ who: `user:${getAddress(me)}`, action: "email.remove", email: maskEmail(had) });
}

/**
 * Info: (20261210 - Luphia)
 * CAFECA 的系統通知：放進小鈴鐺，並寄到已驗證的 Email（有登記時）。
 * 沒有登記或寄送失敗時回傳原因（不丟錯，不影響主流程）。
 * bell: false 只寄 Email（例如帳號刪除後的最後通知，帳號已經不在了）。
 */
export async function notify(
  account: string,
  subject: string,
  text: string,
  opts: { bell?: boolean; url?: string; importance?: "normal" | "important" } = {},
): Promise<{ sent: boolean; reason?: string }> {
  if (opts.bell !== false) await addSystemNotice(account, { title: subject.replace(/^CAFECA\s*/, ""), body: text, url: opts.url, importance: opts.importance ?? "important" }).catch(() => undefined);
  const to = await verifiedEmailOf(account);
  if (!to) return { sent: false, reason: "no-email" };
  try {
    const r = await sendMail({ to, subject, text });
    return r.sent ? { sent: true } : { sent: false, reason: "mail-not-configured" };
  } catch (e) {
    return { sent: false, reason: (e as Error).message.slice(0, 120) };
  }
}
