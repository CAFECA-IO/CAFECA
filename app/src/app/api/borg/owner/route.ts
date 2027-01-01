import { approveOwner, ownerTerms } from "@/server/borg/relay";
import { publicOwner } from "@/server/borg/owner";
import { memberEndpoint } from "@/server/borg/gateway";
import { requireActor } from "@/server/session";
import { actionBody, actionOrigin } from "@/server/authorization";
import type { Proof } from "@/lib/authorization";

export const GET = memberEndpoint(async () => {
  const actor = await requireActor();
  return Response.json(await ownerTerms(actor), { headers: { "cache-control": "no-store" } });
});

export const POST = memberEndpoint(async (req: Request) => {
  const actor = await requireActor();
  const b = await actionBody(req);
  return Response.json(publicOwner(await approveOwner(actor, actionOrigin(req), b.proof as Proof)));
});
