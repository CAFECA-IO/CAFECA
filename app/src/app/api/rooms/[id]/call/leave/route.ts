import { handle, requireSession } from "@/server/session";
import { membership, roomApi } from "@/server/drophere";

/**
 * Info: (20261209 - Luphia)
 * POST：離開通話（DropHere `call/leave`，標頭 x-chat-token）。立即移出 LiveKit 並更新狀態，不等 webhook：
 * 撥出方在對方接起前掛斷時，對方所有裝置馬上收到 call-ended 並停止響鈴。重複呼叫沒有副作用；關閉頁面時以 keepalive 送出。
 */
export const POST = handle(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const me = await requireSession();
  const { id } = await params;
  await membership(me, id);
  return Response.json((await roomApi(id, "/call/leave", req.headers.get("x-chat-token") ?? "", undefined, "POST")) ?? { participants: null });
});
