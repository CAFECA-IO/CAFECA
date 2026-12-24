import type { Proof } from "@/lib/authorization";
import { actionBody, actionOrigin } from "@/server/authorization";
import { protection, secureAccount } from "@/server/protection";
import { handle, requireActor } from "@/server/session";
import { read, update } from "@/server/store";

export const GET = handle(async () => {
  const actor = await requireActor();
  return Response.json(protection(await read(), actor), { headers: { "Cache-Control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const actor = await requireActor();
  const body = await actionBody(req);
  return Response.json(await update(s => secureAccount(s, actor, actionOrigin(req), body.op, body.ref, body.proof as Proof)));
});
