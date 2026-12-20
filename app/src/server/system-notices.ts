import "server-only";
import { randomBytes } from "crypto";
import { read, update, type Store, type SystemNotice } from "./store";

/**
 * Info: (20261210 - Luphia)
 * 系統通知（小鈴鐺）：只放 CAFECA 自己發出的通知，例如帳號即將刪除、代稱被變更、實名驗證結果。
 * 智能代理與區塊鏈智能代理的訊息放在聊天，不進這裡。
 * 每位會員保留最近 200 則、最多 1 年。
 */
const KEEP = 200;
const MAX_AGE = 365 * 86_400_000;
const lower = (a: string) => a.toLowerCase();

export async function addSystemNotice(account: string, n: { title: string; body: string; url?: string; importance?: "normal" | "important" }) {
  const id = `sys_${randomBytes(9).toString("base64url")}`;
  await update((s) => {
    s.systemNotices ??= {};
    const now = Date.now();
    s.systemNotices[id] = { id, account: lower(account), title: n.title.slice(0, 120), body: n.body.slice(0, 2000), url: n.url, importance: n.importance ?? "normal", createdAt: now };
    // Info: (20261210 - Luphia) 只保留這位會員最近的通知
    const mine = Object.values(s.systemNotices).filter((x) => x.account === lower(account)).sort((a, b) => b.createdAt - a.createdAt);
    for (const [i, x] of mine.entries()) if (i >= KEEP || now - x.createdAt > MAX_AGE) delete s.systemNotices[x.id];
  });
  return id;
}

export async function mySystemNotices(account: string, limit = 50) {
  const list = Object.values((await read()).systemNotices ?? {})
    .filter((n) => n.account === lower(account))
    .sort((a, b) => b.createdAt - a.createdAt);
  return {
    unread: list.filter((n) => !n.readAt).length,
    notices: list.slice(0, Math.min(KEEP, Math.max(0, limit))).map((n: SystemNotice) => ({
      id: n.id,
      title: n.title,
      body: n.body,
      url: n.url ?? null,
      importance: n.importance,
      createdAt: n.createdAt,
      read: !!n.readAt,
    })),
  };
}

export async function readSystemNotices(account: string, ids: string[] | "all") {
  return update((s) => {
    let c = 0;
    for (const n of Object.values(s.systemNotices ?? {}))
      if (n.account === lower(account) && !n.readAt && (ids === "all" || ids.includes(n.id))) {
        n.readAt = Date.now();
        c++;
      }
    return c;
  });
}

/** Info: (20261210 - Luphia) 帳號刪除時一併刪除 */
export function removeSystemNotices(s: Store, account: string) {
  let c = 0;
  for (const [k, n] of Object.entries(s.systemNotices ?? {}))
    if (n.account === lower(account)) {
      delete s.systemNotices![k];
      c++;
    }
  return c;
}
