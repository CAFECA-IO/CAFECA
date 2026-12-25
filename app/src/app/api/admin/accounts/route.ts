import { confirmAdminAction } from "@/server/activation/intent";
import { accountDetail, cancelDeletion, deleteAccount, listAccounts, scheduleDeletion } from "@/server/accounts";
import { requireStaff, whoOf } from "@/server/kyc-review";
import { handle, HttpError } from "@/server/session";

/**
 * Info: (20261208 - Luphia)
 * 帳號管理（admin）
 * GET ?status=all|active|inactive|scheduled|deleted&q=<地址或代稱> → 列表
 * GET ?id=<地址> → 帳號詳情（裝置、實名案件、條款同意、聊天、刪除紀錄）
 * POST { action: "schedule", ids[], reason } → 預定刪除久未使用的帳號（寬限期內使用者再次使用即自動取消）
 * POST { action: "cancel", id, note } → 取消預定刪除
 * POST { action: "delete", id, confirm } → 寬限期滿後刪除（confirm＝地址最後 6 碼）
 * POST { action: "terminate", id, basis: "request"|"violation", reason, confirm } → 本人申請或違規終止（服務條款第九條）
 */
export const GET = handle(async (req: Request) => {
  await requireStaff("admin");
  const url = new URL(req.url);
  const id = url.searchParams.get("id");
  if (id) {
    const d = await accountDetail(id);
    if (!d) throw new HttpError(404, "找不到帳號");
    return Response.json(d, { headers: { "cache-control": "no-store" } });
  }
  return Response.json(
    await listAccounts({ q: url.searchParams.get("q") ?? "", status: url.searchParams.get("status") ?? "all", limit: Number(url.searchParams.get("limit")) || 100 }),
    { headers: { "cache-control": "no-store" } },
  );
});

export const POST = handle(async (req: Request) => {
  const { actor, payload } = await confirmAdminAction(req, "accounts");
  const me = whoOf(actor);
  const b = payload as { action?: string; ids?: unknown; id?: string; reason?: string; note?: string; confirm?: string; basis?: string };
  try {
    if (b.action === "schedule") {
      const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === "string") : [];
      if (!ids.length) throw new Error("請選擇帳號");
      return Response.json(await scheduleDeletion(me, ids, String(b.reason ?? "")));
    }
    if (b.action === "cancel") {
      await cancelDeletion(me, String(b.id ?? ""), String(b.note ?? ""));
      return Response.json({ ok: true });
    }
    if (b.action === "delete") return Response.json(await deleteAccount(me, String(b.id ?? ""), String(b.confirm ?? "")));
    // Info: (20261208 - Luphia) 本人申請終止（第九條第 1 項）或違規終止（第九條第 2 項）：不需寬限期，但須填寫原因
    if (b.action === "terminate") {
      const basis = b.basis === "request" || b.basis === "violation" ? b.basis : null;
      if (!basis) throw new Error("請選擇終止依據");
      return Response.json(await deleteAccount(me, String(b.id ?? ""), String(b.confirm ?? ""), { basis, reason: String(b.reason ?? "") }));
    }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(409, (e as Error).message);
  }
  throw new HttpError(400, "action 錯誤");
});
