import type { Fields, Purpose } from "@/lib/authorization";
import { actionBody, actionOrigin, issueAction } from "@/server/authorization";
import { handle, requireActor } from "@/server/session";
import { update } from "@/server/store";

export const POST = handle(async (req: Request) => {
  const actor = await requireActor();
  const body = await actionBody(req);
  const ticket = await update(s => issueAction(s, actor, actionOrigin(req), body.purpose as Purpose, body.fields as Fields));
  return Response.json(ticket, { headers: { "Cache-Control": "no-store" } });
});
