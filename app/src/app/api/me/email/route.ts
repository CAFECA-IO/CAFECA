import { emailStatus, removeEmail, sendEmailCode, verifyEmailCode } from "@/server/email";
import { mailConfigured } from "@/server/mail";
import { handle, HttpError, requireSession } from "@/server/session";

/**
 * Info: (20261208 - Luphia)
 * 聯絡 Email
 * GET → { email, verifiedAt, pending, configured }
 * POST { action: "send", email } → 寄出 6 位數驗證碼
 * POST { action: "verify", code } → 完成登記
 * POST { action: "remove" } → 移除
 */
export const GET = handle(async () => {
  const me = await requireSession();
  return Response.json({ ...(await emailStatus(me)), configured: mailConfigured() || process.env.NODE_ENV !== "production" }, { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const b = (await req.json().catch(() => ({}))) as { action?: string; email?: string; code?: string };
  if (b.action === "send") return Response.json(await sendEmailCode(me, String(b.email ?? "")));
  if (b.action === "verify") return Response.json(await verifyEmailCode(me, String(b.code ?? "")));
  if (b.action === "remove") {
    await removeEmail(me);
    return Response.json({ ok: true });
  }
  throw new HttpError(400, "action 錯誤");
});
