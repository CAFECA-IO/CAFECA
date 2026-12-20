import { connectAgent, myAgentConnections } from "@/server/agents";
import { handle, requireSession } from "@/server/session";

/**
 * Info: (20261209 - Luphia)
 * 我連結的 AI Agent
 * GET → 每個 Agent 的權限、到期、最近動作
 * POST { agentId, scopes, shareHandle?, emailImportant?, days?: 30|90|365|null, ref? } → 連結（或更新權限）
 */
export const GET = handle(async () => {
  const me = await requireSession();
  return Response.json({ connections: await myAgentConnections(me) }, { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const b = (await req.json().catch(() => ({}))) as { agentId?: string; scopes?: string[]; shareHandle?: boolean; emailImportant?: boolean; days?: number | null; ref?: string };
  return Response.json(
    await connectAgent(me, { agentId: String(b.agentId ?? ""), scopes: Array.isArray(b.scopes) ? b.scopes.map(String) : [], shareHandle: b.shareHandle, emailImportant: b.emailImportant, days: b.days ?? null, ref: b.ref }),
  );
});
