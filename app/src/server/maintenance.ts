import "server-only";
import { timingSafeEqual } from "crypto";
import { anchorAudit } from "./audit-anchor";
import { sweepDisclosures } from "./disclosure";
import { runRetention } from "./retention";
import { prunePrivate } from "./private-text";
import { pruneMessages } from "./agents";
import { update } from "./store";
import { HttpError } from "./session";

/** Info: (20260930 - Luphia) 排程工作：同意請求逾期失效、保存期限清除、稽核紀錄上鏈。CRON_SECRET 設定後，排程呼叫須帶 x-cafeca-cron 標頭 */
export function requireCron(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return;
  const got = Buffer.from(req.headers.get("x-cafeca-cron") ?? "");
  const want = Buffer.from(secret);
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new HttpError(401, "缺少或錯誤的排程密鑰");
}

export async function runMaintenance(who: string) {
  await update(s => {
    prunePrivate(s);
    pruneMessages(s);
    const now = Date.now();
    for (const [id, p] of Object.entries(s.pairings)) if (p.exp * 1000 <= now) delete s.pairings[id];
    for (const [id, p] of Object.entries(s.actionChallenges ?? {})) if (p.expiresAt <= now) delete s.actionChallenges![id];
    for (const [id, p] of Object.entries(s.corporateChecks ?? {})) if (p.expiresAt <= now) delete s.corporateChecks![id];
    for (const [id, p] of Object.entries(s.webSessions ?? {})) if (p.expiresAt <= now) delete s.webSessions![id];
    for (const [id, exp] of Object.entries(s.usedLoginProofs ?? {})) if (exp <= now) delete s.usedLoginProofs![id];
  });
  const d = await sweepDisclosures();
  const r = await runRetention(who);
  // Info: (20260930 - Luphia) 最後才上鏈，當天的清除紀錄也包含在錨點內
  const a = await anchorAudit(who).catch((e: Error) => ({ error: e.message }));
  return { consentExpired: d.expired, casesPurged: r.purged, anchor: a };
}
