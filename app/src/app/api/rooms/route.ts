import { getAddress, isAddress } from "viem";
import { handle, HttpError, requireSession } from "@/server/session";
import { ensureRoom, listRooms } from "@/server/drophere";

/** GET：我的聊天室；POST { peer }：開啟（或建立）與對方的 CAFECA Room */
export const GET = handle(async () => {
  const me = await requireSession();
  return Response.json({ rooms: await listRooms(me) });
});

export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const { peer } = (await req.json().catch(() => ({}))) as { peer?: string };
  if (!peer || !isAddress(peer)) throw new HttpError(400, "對方地址錯誤");
  return Response.json({ id: await ensureRoom(me, getAddress(peer)) });
});
