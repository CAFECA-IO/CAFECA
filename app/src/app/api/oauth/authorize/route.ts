import { actionOrigin, actionBody, insist } from "@/server/authorization";
import type { Proof } from "@/lib/authorization";
import { managementVersion, approveAuthorize, checkAuthorize, publicAgent, type AuthorizeParams } from "@/server/agents";
import { publicOrigin } from "@/server/origin";
import { getSession, handle, requireActor } from "@/server/session";
import { read } from "@/server/store";

/**
 * Info: (20261209 - Luphia)
 * 授權碼流程（/oauth/authorize 頁面使用）
 * GET  ?<授權請求參數> → Agent 資料、是否可核准（我是負責公司的管理者）、參數錯誤
 * POST { params, approve } → { redirect }：核准或拒絕後導回 Agent 的 redirect_uri
 * 這個流程讓公司管理者授權 MCP 用戶端（例如開發工具）以 Agent 的身分呼叫 /mcp；與用戶的授權無關。
 */
const paramsOf = (q: URLSearchParams): AuthorizeParams => ({
  client_id: q.get("client_id") ?? "",
  redirect_uri: q.get("redirect_uri") ?? "",
  response_type: q.get("response_type") ?? "",
  code_challenge: q.get("code_challenge") ?? "",
  code_challenge_method: q.get("code_challenge_method") ?? "",
  state: q.get("state") ?? undefined,
  scope: q.get("scope") ?? undefined,
  resource: q.get("resource") ?? undefined,
});

export const GET = handle(async (req: Request) => {
  const q = new URL(req.url).searchParams;
  insist(new Set(q.keys()).size === q.size, "授權參數不能重複");
  const p = paramsOf(q);
  const { agent, error } = await checkAuthorize(p, `${publicOrigin(req)}/mcp`);
  const me = await getSession();
  const s = await read();
  const canApprove = !!me && !error && s.entities?.[agent.entity]?.application?.applicant.toLowerCase() === me.toLowerCase();
  return Response.json({ agent: publicAgent(s, agent), version: managementVersion(s, agent.entity, agent), error, canApprove, signedIn: !!me },
    { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const actor = await requireActor();
  const b = await actionBody(req) as { params?: Record<string, string>; approve?: boolean; proof: Proof };
  insist(b.params && typeof b.params === "object" && Object.values(b.params).every(v => typeof v === "string") &&
    typeof b.approve === "boolean", "授權格式錯誤");
  const p = paramsOf(new URLSearchParams(b.params));
  const auth = { actor, origin: actionOrigin(req), proof: b.proof };
  return Response.json(await approveAuthorize(auth, p, `${publicOrigin(req)}/mcp`, b.approve), { headers: { "cache-control": "no-store" } });
});
