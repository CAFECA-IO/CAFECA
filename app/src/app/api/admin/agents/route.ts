import { confirmAdminAction } from "@/server/activation/intent";
import { staffAgents, staffSetAgentStatus } from "@/server/agents";
import { requireStaff, whoOf } from "@/server/kyc-review";
import { handle, HttpError } from "@/server/session";

/**
 * Info: (20261209 - Luphia)
 * AI Agent 管理（admin）
 * GET → 所有 Agent、負責公司、連結人數、今日通知數、7 天內檢舉人數
 * POST { id, status: "active" | "suspended", reason } → 暫停或恢復
 */
export const GET = handle(async () => {
  await requireStaff("admin");
  return Response.json({ agents: await staffAgents() }, { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const { actor, payload } = await confirmAdminAction(req, "agents");
  const me = whoOf(actor);
  const b = payload as { id?: string; status?: string; reason?: string };
  if (b.status !== "active" && b.status !== "suspended") throw new HttpError(400, "status 錯誤");
  const reason = String(b.reason ?? "").trim();
  if (reason.length < 2) throw new HttpError(400, "請填寫原因");
  return Response.json(await staffSetAgentStatus(me, String(b.id ?? ""), b.status, reason));
});
