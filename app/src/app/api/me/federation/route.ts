import { permissions, revoke } from "@/server/federation/grants";
import { browserBody, response } from "@/server/federation/http";
import { update } from "@/server/store";
import { takeAction } from "@/server/authorization";
import { issuer } from "@/server/federation/vault";
import { requireActor, requireSession } from "@/server/session";

export async function GET() {
  return response(async () => ({ clients: await permissions(await requireSession()) }));
}

export async function POST(req: Request) {
  return response(async () => {
    const actor = await requireActor();
    const { clientId, proof } = await browserBody(req);
    return update((s) => {
      takeAction(s, actor, issuer(), "federation.revoke", { clientId }, proof);
      return revoke(s, actor.address, clientId);
    });
  });
}
