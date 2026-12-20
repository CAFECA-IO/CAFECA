import { handle, requireSession } from "@/server/session";
import { markRead } from "@/server/drophere";

/** Info: (20261208 - Luphia) POST { seq }：記錄讀到哪一則 */
export const POST = handle(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const me = await requireSession();
  const { id } = await params;
  const { seq } = (await req.json().catch(() => ({}))) as { seq?: unknown };
  return Response.json(await markRead(me, id, Number(seq)));
});
