import { inviteStaff, listStaff, manageStaff, requireStaff, ROLE_LABEL, ROLES, whoOf } from "@/server/kyc-review";
import { readIntent } from "@/server/activation/intent";
import { handle } from "@/server/session";

/**
 * Info: (20260929 - Luphia)
 * 人員管理（admin）
 * GET → 人員列表
 * POST { action: "invite", name, roles[] } → 邀請碼（只顯示一次）
 * POST { action: "invite", staffId } → 只為自己新增 Passkey 的邀請碼
 * POST { action: "roles" | "active" | "removeKey", staffId, … }
 */
export const GET = handle(async () => {
  const me = await requireStaff("admin");
  return Response.json({ me: whoOf(me), roles: ROLES.map((r) => ({ key: r, label: ROLE_LABEL[r] })), staff: await listStaff() });
});

export const POST = handle(async (req: Request) => {
  const { intent, payload } = await readIntent(req, "staff");
  if (payload.action === "invite") return Response.json(await inviteStaff(intent, payload),
    { headers: { "cache-control": "private, no-store" } });
  await manageStaff(intent, payload);
  return Response.json({ ok: true });
});
