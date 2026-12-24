import { connectAgent, myAgentConnections } from "@/server/agents";
import { handle, requireActor, requireSession } from "@/server/session";
import { actionBody, actionOrigin } from "@/server/authorization";
import type { AgentOptions } from "@/lib/agent-consent";
import type { Proof } from "@/lib/authorization";

/**
 * Info: (20261209 - Luphia)
 * 我連結的 AI Agent
 * GET → 每個 Agent 的權限、到期、最近動作
 * POST { agentId, scopes, shareHandle?, emailImportant?, days?: 30|90|365|null, ref?, proof } → 連結（或更新權限）
 */
export const GET = handle(async () => {
  const me = await requireSession();
  return Response.json({ connections: await myAgentConnections(me) }, { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const actor = await requireActor();
  const b = await actionBody(req) as AgentOptions & { proof: Proof };
  return Response.json(await connectAgent(actor, b, actionOrigin(req), b.proof));
});
