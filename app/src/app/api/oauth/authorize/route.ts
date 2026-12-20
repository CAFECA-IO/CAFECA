import { approveAuthorize, checkAuthorize, publicAgent, type AuthorizeParams } from "@/server/agents";
import { Role, roleOf } from "@/server/entity";
import { publicOrigin } from "@/server/origin";
import { getSession, handle, requireSession } from "@/server/session";
import { read } from "@/server/store";
import { getAddress } from "viem";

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
  const p = paramsOf(new URL(req.url).searchParams);
  const { agent, error } = await checkAuthorize(p, `${publicOrigin(req)}/mcp`);
  const me = await getSession();
  const canApprove = !!me && (await roleOf(me, getAddress(agent.entity)).catch(() => Role.NONE)) === Role.ADMIN;
  return Response.json({ agent: publicAgent(await read(), agent), error, canApprove, signedIn: !!me });
});

export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const b = (await req.json().catch(() => ({}))) as { params?: Record<string, string>; approve?: boolean };
  const p = paramsOf(new URLSearchParams(b.params ?? {}));
  return Response.json(await approveAuthorize(me, p, `${publicOrigin(req)}/mcp`, !!b.approve));
});
