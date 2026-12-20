import { handle, requireSession } from "@/server/session";
import { joinChat } from "@/server/drophere";

/** Info: (20261208 - Luphia) POST：以自己的存取金鑰加入房間聊天，回傳聊天 token、雙方的房內代號與顯示名稱、通話人數 */
export const POST = handle(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const me = await requireSession();
  const { id } = await params;
  return Response.json(await joinChat(me, id), { headers: { "cache-control": "no-store" } });
});
