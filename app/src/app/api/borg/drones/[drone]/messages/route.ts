import { markRead, messagesOf, sendToDrone, setMessaging } from "@/server/borg/drones";
import { requireBorg } from "@/server/borg/config";
import { memberEndpoint } from "@/server/borg/gateway";
import { requireSession, requireActor } from "@/server/session";
import type { Proof } from "@/lib/authorization";
import { actionBody, actionOrigin } from "@/server/authorization";

type Ctx = { params: Promise<{ drone: string }> };

/** Info: (20261210 - Luphia) GET ?after=<毫秒>：對話訊息（開啟即標為已讀） */
export const GET = memberEndpoint(async (req: Request, { params }: Ctx) => {
  const me = await requireSession();
  await requireBorg();
  const { drone } = await params;
  const after = Number(new URL(req.url).searchParams.get("after") ?? 0) || 0;
  const out = await messagesOf(me, drone, after);
  await markRead(me, drone);
  return Response.json(out, { headers: { "cache-control": "no-store" } });
});

/** Info: (20261210 - Luphia) POST { text }：傳給 drone（存在 CAFECA，drone 下次來取時收到） */
export const POST = memberEndpoint(async (req: Request, { params }: Ctx) => {
  const actor = await requireActor();
  const { drone } = await params;
  const b = await actionBody(req);
  if (b.action === "pause" || b.action === "resume")
    return Response.json(await setMessaging(actor, actionOrigin(req), drone, b.action === "pause", b.proof as Proof));
  return Response.json(await sendToDrone(actor.address, drone, String(b.text ?? "")));
});
