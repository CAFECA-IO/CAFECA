import { confirmAdminAction } from "@/server/activation/intent";
import { adminReleaseHandle, adminRemoveHandle, adminReserveHandle, adminSetHandle, lookupHandle } from "@/server/handles";
import { requireStaff, whoOf } from "@/server/kyc-review";
import { handle, HttpError } from "@/server/session";

/**
 * Info: (20261208 - Luphia)
 * 代稱管理（admin）
 * GET ?q=<@代稱或地址> → 查詢狀態；另回傳平台保留的代稱清單
 * POST { action: "set", account, handle, reason } → 變更使用者的代稱（舊代稱改由平台保留）
 * POST { action: "remove", account, reason } → 移除使用者的代稱
 * POST { action: "reserve", handle, reason } → 平台保留
 * POST { action: "release", handle, reason } → 釋出保留
 */
export const GET = handle(async (req: Request) => {
  await requireStaff("admin");
  return Response.json(await lookupHandle(new URL(req.url).searchParams.get("q") ?? ""), { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const { actor, payload } = await confirmAdminAction(req, "handles");
  const me = whoOf(actor);
  const b = payload as { action?: string; account?: string; handle?: string; reason?: string };
  const reason = String(b.reason ?? "");
  if (b.action === "set") return Response.json(await adminSetHandle(me, String(b.account ?? ""), String(b.handle ?? ""), reason));
  if (b.action === "remove") return Response.json(await adminRemoveHandle(me, String(b.account ?? ""), reason));
  if (b.action === "reserve") {
    await adminReserveHandle(me, String(b.handle ?? ""), reason);
    return Response.json({ ok: true });
  }
  if (b.action === "release") {
    await adminReleaseHandle(me, String(b.handle ?? ""), reason);
    return Response.json({ ok: true });
  }
  throw new HttpError(400, "action 錯誤");
});
