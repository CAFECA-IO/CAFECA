import { borgConfig } from "@/server/borg/config";
import { conversations } from "@/server/borg/drones";
import { handle, requireSession } from "@/server/session";

/** Info: (20261210 - Luphia) GET：drone 對話清單（聊天頁）；功能關閉時為空 */
export const GET = handle(async () => {
  const me = await requireSession();
  if (!(await borgConfig()).enabled) return Response.json({ conversations: [] });
  return Response.json({ conversations: await conversations(me) }, { headers: { "cache-control": "no-store" } });
});
