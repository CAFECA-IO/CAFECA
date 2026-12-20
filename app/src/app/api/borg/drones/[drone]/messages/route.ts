import { markRead, messagesOf, sendToDrone } from "@/server/borg/drones";
import { requireBorg } from "@/server/borg/config";
import { handle, requireSession } from "@/server/session";

type Ctx = { params: Promise<{ drone: string }> };

/** Info: (20261210 - Luphia) GET ?after=<毫秒>：對話訊息（開啟即標為已讀） */
export const GET = handle(async (req: Request, { params }: Ctx) => {
  const me = await requireSession();
  await requireBorg();
  const { drone } = await params;
  const after = Number(new URL(req.url).searchParams.get("after") ?? 0) || 0;
  const out = await messagesOf(me, drone, after);
  await markRead(me, drone);
  return Response.json(out, { headers: { "cache-control": "no-store" } });
});

/** Info: (20261210 - Luphia) POST { text }：傳給 drone（存在 CAFECA，drone 下次來取時收到） */
export const POST = handle(async (req: Request, { params }: Ctx) => {
  const me = await requireSession();
  const { drone } = await params;
  const b = (await req.json().catch(() => ({}))) as { text?: string };
  return Response.json(await sendToDrone(me, drone, String(b.text ?? "")));
});
