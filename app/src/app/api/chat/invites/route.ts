import { cancelInvite, chatOverview, pendingInviteCount, respondInvite, sendInvite, unblock } from "@/server/chat-invites";
import { handle, HttpError, requireSession } from "@/server/session";

/**
 * Info: (20261211 - Luphia)
 * 聊天邀請與聯絡人（服務條款 2027-01 第五條第 4 項）
 * GET → { incoming, outgoing, contacts: { users, agents }, blocked }；?count=1 → { pending }（「聊天」徽章）
 * POST { action: "send", peer, note? } → { status: "sent" | "contact" | "accepted", peer }
 * POST { action: "accept" | "decline" | "block", id }；{ action: "cancel", id }；{ action: "unblock", peer }
 */
export const GET = handle(async (req: Request) => {
  const me = await requireSession();
  if (new URL(req.url).searchParams.get("count")) return Response.json({ pending: await pendingInviteCount(me) }, { headers: { "cache-control": "no-store" } });
  return Response.json(await chatOverview(me), { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const b = (await req.json().catch(() => ({}))) as { action?: string; peer?: string; note?: string; id?: string };
  switch (b.action) {
    case "send":
      return Response.json(await sendInvite(me, String(b.peer ?? ""), b.note));
    case "accept":
    case "decline":
    case "block":
      return Response.json(await respondInvite(me, String(b.id ?? ""), b.action));
    case "cancel":
      return Response.json(await cancelInvite(me, String(b.id ?? "")));
    case "unblock":
      return Response.json(await unblock(me, String(b.peer ?? "")));
    default:
      throw new HttpError(400, "action 錯誤");
  }
});
