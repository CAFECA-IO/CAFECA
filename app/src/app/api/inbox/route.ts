import { handle, requireSession } from "@/server/session";
import { inboxSummary } from "@/server/drophere";

/** Info: (20261208 - Luphia) GET：聊天室摘要（未讀數、最後一則訊息、通話）與事件串流網址；未啟用聊天時 { linked: false } */
export const GET = handle(async () => {
  const me = await requireSession();
  return Response.json(await inboxSummary(me), { headers: { "cache-control": "no-store" } });
});
