import { changeConnection } from "@/server/agents";
import { actionBody } from "@/server/authorization";
import { handle, HttpError, requireSession } from "@/server/session";

/** Info: (20261209 - Luphia) POST { action: "revoke" | "block" | "unblock" | "report" | "email", reason?, emailImportant? }：撤銷、封鎖、檢舉或改 Email 通知 */
export const POST = handle(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const me = await requireSession();
  const { id } = await params;
  const b = (await actionBody(req)) as { action?: string; reason?: string; emailImportant?: boolean };
  const action = b.action as "revoke" | "block" | "unblock" | "report" | "email";
  if (!["revoke", "block", "unblock", "report", "email"].includes(action)) throw new HttpError(400, "action 錯誤");
  return Response.json(await changeConnection(me, id, action, { reason: b.reason, emailImportant: b.emailImportant }));
});
