import type { Proof } from "@/lib/authorization";
import type { PublicDevice } from "@/lib/private-text";
import { actionBody, actionOrigin, insist } from "@/server/authorization";
import {
  blockPrivatePeer, deliveries, privateIndex, registerPrivateDevice, relayPrivate, retirePrivateDevice, trustPrivatePeer,
} from "@/server/private-text";
import { handle, requireActor } from "@/server/session";
import { read, update } from "@/server/store";

const headers = { "Cache-Control": "private, no-store" };

export const GET = handle(async () => {
  const actor = await requireActor();
  return Response.json(privateIndex(await read(), actor), { headers });
});

export const POST = handle(async (req: Request) => {
  const actor = await requireActor(), origin = actionOrigin(req);
  const b = await actionBody(req, 16384);
  const proof = b.proof as Proof, peer = b.peer as string, room = b.room as string;
  if (b.op === "read") return Response.json(deliveries(await read(), actor, peer, room), { headers });
  const result = await update(async s => {
    switch (b.op) {
      case "enroll": await registerPrivateDevice(s, actor, origin, b.device as PublicDevice, proof); break;
      case "remove": retirePrivateDevice(s, actor, origin, proof); break;
      case "trust": trustPrivatePeer(s, actor, origin, peer, proof); break;
      case "block": blockPrivatePeer(s, actor, origin, peer, proof); break;
      case "send": return { id: await relayPrivate(s, actor, peer, room, b.signed as string) };
      default: insist(false, "不支援此通訊操作");
    }
    return privateIndex(s, actor);
  });
  return Response.json(result, { headers });
});
