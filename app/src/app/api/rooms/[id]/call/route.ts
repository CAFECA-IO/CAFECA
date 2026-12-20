import { handle, requireSession } from "@/server/session";
import { membership, roomApi } from "@/server/drophere";

/** Info: (20261208 - Luphia) POST：取得 LiveKit 入場憑證 { url, token, identity, maxParticipants }（標頭 x-chat-token） */
export const POST = handle(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const me = await requireSession();
  const { id } = await params;
  await membership(me, id);
  return Response.json(await roomApi(id, "/call/token", req.headers.get("x-chat-token") ?? "", undefined, "POST"), { headers: { "cache-control": "no-store" } });
});
