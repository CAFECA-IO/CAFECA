import { companyAgents, registerAgent } from "@/server/agents";
import type { AgentSettings } from "@/lib/agent-consent";
import type { Proof } from "@/lib/authorization";
import { actionOrigin, actionBody } from "@/server/authorization";
import { handle, HttpError, requireActor, requireSession } from "@/server/session";

/**
 * Info: (20261209 - Luphia)
 * 公司帳戶的 AI Agent（只限法人帳戶的管理者）
 * GET ?entity=<法人地址> → 公司是否可登記、Agent 清單
 * POST { entity, name, purpose, homepage?, redirectUris?, scopes } → 登記；回應含 clientSecret（只顯示這一次）
 */
export const GET = handle(async (req: Request) => {
  const me = await requireSession();
  const entity = new URL(req.url).searchParams.get("entity") ?? "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(entity)) throw new HttpError(400, "entity 錯誤");
  return Response.json(await companyAgents(me, entity), { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const actor = await requireActor();
  const b = await actionBody(req) as AgentSettings & { entity?: string; proof: Proof };
  if (typeof b.entity !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(b.entity)) throw new HttpError(400, "entity 錯誤");
  return Response.json(await registerAgent({ actor, origin: actionOrigin(req), proof: b.proof }, b.entity, b), { headers: { "cache-control": "no-store" } });
});
