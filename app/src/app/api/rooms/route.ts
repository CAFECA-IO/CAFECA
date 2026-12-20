import { getAddress, isAddress } from "viem";
import { handle, HttpError, requireSession } from "@/server/session";
import { requireContact } from "@/server/chat-invites";
import { ensureRoom, listRooms } from "@/server/drophere";

/** Info: (20261211 - Luphia) GET：我的聊天室；POST { peer }：開啟（或建立）與對方的 CAFECA Room（需為聯絡人） */
export const GET = handle(async () => {
  const me = await requireSession();
  return Response.json({ rooms: await listRooms(me) });
});

export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const { peer } = (await req.json().catch(() => ({}))) as { peer?: string };
  if (!peer || !isAddress(peer)) throw new HttpError(400, "對方地址錯誤");
  // Info: (20261211 - Luphia) 服務條款 2027-01 第五條第 4 項：雙方是聯絡人（同意過邀請或已有聊天室）才能開聊天室
  await requireContact(me, getAddress(peer));
  return Response.json({ id: await ensureRoom(me, getAddress(peer)) });
});
