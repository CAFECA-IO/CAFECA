import "server-only";
import { getAddress, isAddress, type Address } from "viem";
import { writeAudit } from "./audit";
import { notify } from "./email";
import { HttpError } from "./session";
import { read, update, type Store } from "./store";

/**
 * Info: (20261208 - Luphia)
 * 代稱規則（使用者與管理後台共用）與管理者的代稱管理。
 *
 * 管理者的合理範圍（服務條款第三條第 3 項）：
 * - 可以：變更或移除違反規範的代稱（冒用他人、品牌、官方名義、不雅或違法）；保留／釋出平台保留的代稱；
 *   釋出已刪除帳號或使用者舊代稱的保留
 * - 不可以：直接把另一位使用者正在使用的代稱轉給別人（必須先移除，並留下原因）
 * - 被變更或移除的舊代稱改由平台保留，避免立即被他人註冊冒用；每一步都要原因、寫入稽核紀錄，並以 Email 通知當事人
 * - 管理者的變更不計入使用者「30 天只能變更一次」的限制
 */

export const normHandle = (h: unknown) => (typeof h === "string" ? h.trim().replace(/^@+/, "").toLowerCase() : "");
export const validHandle = (h: string) => /^[a-z0-9_]{3,20}$/.test(h);

/** Info: (20261208 - Luphia) 系統保留字：任何人都不能註冊（管理者可以指定給官方帳號） */
const RESERVED_WORDS = new Set([
  "cafeca", "cafeca_io", "cafecaio", "admin", "administrator", "root", "system", "support", "service", "help", "helpdesk",
  "official", "staff", "security", "abuse", "legal", "privacy", "billing", "noreply", "no_reply", "drophere", "null", "undefined",
]);
export const isReservedWord = (h: string) => RESERVED_WORDS.has(h) || /^cafeca_/.test(h);

export type HandleState =
  | { state: "active"; owner: Address }
  | { state: "retired"; owner: Address }
  | { state: "reserved"; by: string; at: number; reason: string }
  | { state: "word" }
  | { state: "free" };

export function handleState(s: Store, h: string): HandleState {
  if (s.handles[h]) return { state: "active", owner: getAddress(s.handles[h]) };
  if (s.retiredHandles?.[h]) return { state: "retired", owner: getAddress(s.retiredHandles[h]) };
  const r = s.reservedHandles?.[h];
  if (r) return { state: "reserved", ...r };
  if (isReservedWord(h)) return { state: "word" };
  return { state: "free" };
}

/** Info: (20261208 - Luphia) 使用者自己設定代稱時：這個代稱是否可以給 me 使用 */
export function availableFor(s: Store, h: string, me: string): boolean {
  const st = handleState(s, h);
  return st.state === "free" || ((st.state === "active" || st.state === "retired") && st.owner.toLowerCase() === me.toLowerCase());
}

const profileKey = (s: Store, a: string) => Object.keys(s.profiles).find((k) => k.toLowerCase() === a.toLowerCase());

export async function lookupHandle(q: string) {
  const s = await read();
  const reserved = Object.entries(s.reservedHandles ?? {})
    .map(([handle, r]) => ({ handle, ...r }))
    .sort((a, b) => b.at - a.at);
  const term = q.trim();
  let result: { handle: string; account: Address | null; info: HandleState; current: string | null } | null = null;
  if (isAddress(term)) {
    const k = profileKey(s, term);
    const h = k ? s.profiles[k].handle : null;
    result = { handle: h ?? "", account: getAddress(term), info: h ? handleState(s, h) : { state: "free" }, current: h };
  } else if (term) {
    const h = normHandle(term);
    if (!validHandle(h)) throw new HttpError(400, "代稱需為 3–20 個英文小寫、數字或底線");
    const info = handleState(s, h);
    const owner = info.state === "active" || info.state === "retired" ? info.owner : null;
    const k = owner ? profileKey(s, owner) : undefined;
    result = { handle: h, account: owner, info, current: k ? s.profiles[k].handle : null };
  }
  return { result, reserved };
}

const needReason = (r: string) => {
  const t = r.trim();
  if (t.length < 2) throw new HttpError(400, "請填寫原因");
  return t.slice(0, 200);
};

const origin = () => process.env.PUBLIC_ORIGIN?.split(",")[0]?.trim() || "https://cafeca.io";

/** Info: (20261208 - Luphia) 變更使用者的代稱；舊代稱改由平台保留 */
export async function adminSetHandle(by: string, account: string, raw: string, reasonRaw: string) {
  if (!isAddress(account)) throw new HttpError(400, "地址錯誤");
  const a = getAddress(account);
  const h = normHandle(raw);
  if (!validHandle(h)) throw new HttpError(400, "代稱需為 3–20 個英文小寫、數字或底線");
  const reason = needReason(reasonRaw);
  const old = await update((s) => {
    if (!s.identities?.[a.toLowerCase()] || s.identities[a.toLowerCase()].closedAt) throw new HttpError(404, "找不到這個帳號，或帳號已刪除");
    const st = handleState(s, h);
    if ((st.state === "active" || st.state === "retired") && st.owner !== a) throw new HttpError(409, `@${h} 屬於另一位使用者，請先移除或釋出`);
    const k = profileKey(s, a);
    const prev = k ? s.profiles[k].handle : null;
    if (prev === h) throw new HttpError(409, `這個帳號的代稱已經是 @${h}`);
    if (prev) {
      delete s.handles[prev];
      s.reservedHandles ??= {};
      s.reservedHandles[prev] = { by, at: Date.now(), reason: `管理者變更：${reason}` };
    }
    delete s.reservedHandles?.[h];
    if (s.retiredHandles?.[h]) delete s.retiredHandles[h];
    s.handles[h] = a;
    // Info: (20261208 - Luphia) 管理者的變更不計入使用者的 30 天限制（changedAt＝0 表示可以立即再變更）
    s.profiles[k ?? a] = { handle: h, iss: k ? s.profiles[k].iss : "", createdAt: k ? s.profiles[k].createdAt : Date.now(), changedAt: 0 };
    return prev;
  });
  await writeAudit({ who: by, action: "handle.admin.set", account: a.toLowerCase(), from: old, to: h, reason });
  const mail = await notify(
    a,
    "你的 CAFECA 代稱已由管理者變更",
    `你的 CAFECA 代稱已由 ${old ? `@${old}` : "（未設定）"} 變更為 @${h}。\n原因：${reason}\n\n你可以隨時在「設定」重新設定代稱（不受 30 天限制）：${origin()}/settings\n如有疑問，請聯絡 CAFECA 客服。`,
  );
  return { from: old, to: h, notified: mail.sent };
}

/** Info: (20261208 - Luphia) 移除使用者的代稱；舊代稱改由平台保留，使用者可以另外設定新代稱 */
export async function adminRemoveHandle(by: string, account: string, reasonRaw: string) {
  if (!isAddress(account)) throw new HttpError(400, "地址錯誤");
  const a = getAddress(account);
  const reason = needReason(reasonRaw);
  const old = await update((s) => {
    const k = profileKey(s, a);
    const prev = k ? s.profiles[k].handle : null;
    if (!k || !prev) throw new HttpError(409, "這個帳號沒有代稱");
    delete s.handles[prev];
    delete s.profiles[k];
    s.reservedHandles ??= {};
    s.reservedHandles[prev] = { by, at: Date.now(), reason: `管理者移除：${reason}` };
    return prev;
  });
  await writeAudit({ who: by, action: "handle.admin.remove", account: a.toLowerCase(), handle: old, reason });
  const mail = await notify(
    a,
    "你的 CAFECA 代稱已由管理者移除",
    `你的 CAFECA 代稱 @${old} 已由管理者移除。\n原因：${reason}\n\n你可以在「設定」重新設定新的代稱（不受 30 天限制）：${origin()}/settings\n如有疑問，請聯絡 CAFECA 客服。`,
  );
  return { handle: old, notified: mail.sent };
}

/** Info: (20261208 - Luphia) 平台保留一個未被使用者使用的代稱（例如官方、品牌、防冒用） */
export async function adminReserveHandle(by: string, raw: string, reasonRaw: string) {
  const h = normHandle(raw);
  if (!validHandle(h)) throw new HttpError(400, "代稱需為 3–20 個英文小寫、數字或底線");
  const reason = needReason(reasonRaw);
  await update((s) => {
    const st = handleState(s, h);
    if (st.state === "active" || st.state === "retired") throw new HttpError(409, `@${h} 屬於使用者 ${st.owner}，請先移除`);
    if (st.state === "reserved") throw new HttpError(409, `@${h} 已由平臺保留`);
    s.reservedHandles ??= {};
    s.reservedHandles[h] = { by, at: Date.now(), reason };
  });
  await writeAudit({ who: by, action: "handle.admin.reserve", handle: h, reason });
}

/** Info: (20261208 - Luphia) 釋出平台保留、或使用者舊代稱（含已刪除帳號）的保留，讓其他人可以註冊；使用中的代稱不能釋出 */
export async function adminReleaseHandle(by: string, raw: string, reasonRaw: string) {
  const h = normHandle(raw);
  const reason = needReason(reasonRaw);
  const prev = await update((s) => {
    const st = handleState(s, h);
    if (st.state === "active") throw new HttpError(409, `@${h} 正在使用中，請先移除`);
    if (st.state === "word") throw new HttpError(409, `@${h} 是系統保留字，不能釋出`);
    if (st.state === "free") throw new HttpError(409, `@${h} 沒有被保留`);
    if (st.state === "reserved") delete s.reservedHandles![h];
    else delete s.retiredHandles![h];
    return st;
  });
  await writeAudit({ who: by, action: "handle.admin.release", handle: h, previous: prev.state, owner: "owner" in prev ? prev.owner.toLowerCase() : undefined, reason });
}
