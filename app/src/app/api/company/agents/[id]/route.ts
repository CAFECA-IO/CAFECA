import { deleteAgent, rotateAgentSecret, updateAgent } from "@/server/agents";
import type { AgentSettings } from "@/lib/agent-consent";
import type { Proof } from "@/lib/authorization";
import { actionOrigin, actionBody } from "@/server/authorization";
import { handle, HttpError, requireActor } from "@/server/session";

type Ctx = { params: Promise<{ id: string }> };

async function approval(req: Request) {
  const actor = await requireActor();
  const body = await actionBody(req) as AgentSettings & { proof: Proof; action?: string };
  return { auth: { actor, origin: actionOrigin(req), proof: body.proof }, body };
}

/** Info: (20261209 - Luphia) PATCH { name?, purpose?, homepage?, redirectUris?, scopes?, status?: "active" | "disabled" } → 更新 */
export const PATCH = handle(async (req: Request, { params }: Ctx) => {
  const { auth, body: b } = await approval(req);
  const { id } = await params;
  if (b.status !== undefined && b.status !== "active" && b.status !== "disabled") throw new HttpError(400, "status 錯誤");
  return Response.json(await updateAgent(auth, id, b));
});

/** Info: (20261209 - Luphia) POST { action: "rotate-secret" } → 新的 clientSecret（舊的立即失效） */
export const POST = handle(async (req: Request, { params }: Ctx) => {
  const { auth, body: b } = await approval(req);
  const { id } = await params;
  if (b.action !== "rotate-secret") throw new HttpError(400, "action 錯誤");
  return Response.json(await rotateAgentSecret(auth, id), { headers: { "cache-control": "no-store" } });
});

/** Info: (20261209 - Luphia) DELETE → 刪除 Agent：所有用戶的授權失效 */
export const DELETE = handle(async (req: Request, { params }: Ctx) => {
  const { auth } = await approval(req);
  const { id } = await params;
  await deleteAgent(auth, id);
  return Response.json({ ok: true });
});
