import { issueOwnerCredential } from "@/server/borg/issuer";
import { memberEndpoint } from "@/server/borg/gateway";
import { requireActor } from "@/server/session";
import { actionBody, actionOrigin } from "@/server/authorization";
import type { Proof } from "@/lib/authorization";

export const POST = memberEndpoint(async (req: Request) => {
  const actor = await requireActor();
  const b = await actionBody(req);
  return Response.json(await issueOwnerCredential(actor, String(b.drone ?? ""), {
    kind: "manual", origin: actionOrigin(req), proof: b.proof as Proof,
  }), { headers: { "cache-control": "no-store" } });
});
