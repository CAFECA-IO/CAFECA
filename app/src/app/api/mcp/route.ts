import { callRateLimit, OAuthError, verifyAccessToken } from "@/server/agents";
import { callTool, INSTRUCTIONS, JsonRpcError, PROTOCOL_VERSIONS, SERVER_INFO, toolsList } from "@/server/mcp";
import { publicOrigin } from "@/server/origin";
import type { AiAgent } from "@/server/store";

/**
 * Info: (20261209 - Luphia)
 * /mcp（next.config rewrite 到這裡）：CAFECA 的 MCP 伺服器，Streamable HTTP 傳輸。
 * - 每個請求都要 Authorization: Bearer <存取權杖>（/api/oauth/token 取得）；沒有或無效時回 401，
 *   WWW-Authenticate 指向受保護資源中繼資料（RFC 9728），MCP 用戶端據此找到授權伺服器。
 * - 回應一律是 application/json（不使用 SSE），沒有伺服器狀態，不發 Mcp-Session-Id。
 * - 每個 Agent 每分鐘最多 120 次呼叫（AGENT_CALLS_PER_MINUTE），超過回 429 與 Retry-After。
 */

type RpcRequest = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

const json = (body: unknown, init: ResponseInit = {}) => Response.json(body, { ...init, headers: { "cache-control": "no-store", ...(init.headers ?? {}) } });

function unauthorized(req: Request, e?: OAuthError) {
  const meta = `${publicOrigin(req)}/.well-known/oauth-protected-resource/mcp`;
  const err = e ? `, error="${e.code}", error_description="${encodeURIComponent(e.message)}"` : "";
  return json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: e?.message ?? "需要存取權杖" } }, { status: 401, headers: { "www-authenticate": `Bearer resource_metadata="${meta}"${err}` } });
}

async function authenticate(req: Request): Promise<AiAgent | Response> {
  const h = req.headers.get("authorization") ?? "";
  if (!/^bearer /i.test(h)) return unauthorized(req);
  try {
    return await verifyAccessToken(h.slice(7).trim(), `${publicOrigin(req)}/mcp`);
  } catch (e) {
    if (e instanceof OAuthError) return unauthorized(req, e);
    throw e;
  }
}

async function dispatch(agent: AiAgent, origin: string, m: RpcRequest): Promise<unknown> {
  const p = m.params ?? {};
  switch (m.method) {
    case "initialize": {
      const asked = typeof p.protocolVersion === "string" ? p.protocolVersion : "";
      return {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      };
    }
    case "ping":
      return {};
    case "tools/list":
      return { tools: toolsList() };
    case "tools/call": {
      const name = typeof p.name === "string" ? p.name : "";
      const args = (p.arguments && typeof p.arguments === "object" ? p.arguments : {}) as Record<string, unknown>;
      return callTool(agent, origin, name, args);
    }
    case "resources/list":
      return { resources: [] };
    case "prompts/list":
      return { prompts: [] };
    default:
      throw new JsonRpcError(-32601, `不支援的方法：${m.method}`);
  }
}

async function handleOne(agent: AiAgent, origin: string, m: RpcRequest) {
  // Info: (20261209 - Luphia) 通知（沒有 id）不需要回應
  if (m.id === undefined || m.id === null) return null;
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string") return { jsonrpc: "2.0", id: m.id, error: { code: -32600, message: "不是有效的 JSON-RPC 請求" } };
  try {
    return { jsonrpc: "2.0", id: m.id, result: await dispatch(agent, origin, m) };
  } catch (e) {
    if (e instanceof JsonRpcError) return { jsonrpc: "2.0", id: m.id, error: { code: e.code, message: e.message } };
    console.error("[mcp]", e);
    return { jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "伺服器錯誤" } };
  }
}

export async function POST(req: Request) {
  const agent = await authenticate(req);
  if (agent instanceof Response) return agent;
  const wait = callRateLimit(agent.id);
  if (wait) return json({ jsonrpc: "2.0", id: null, error: { code: -32002, message: `呼叫太頻繁，請 ${wait} 秒後再試`, data: { retry_after_seconds: wait } } }, { status: 429, headers: { "retry-after": String(wait) } });

  let body: RpcRequest | RpcRequest[];
  try {
    body = await req.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON 格式錯誤" } }, { status: 400 });
  }
  const origin = publicOrigin(req);
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handleOne(agent, origin, m)))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202 });
  }
  const out = await handleOne(agent, origin, body);
  return out ? json(out) : new Response(null, { status: 202 });
}

/** Info: (20261209 - Luphia) 不提供伺服器主動推送的 SSE 串流 */
export async function GET(req: Request) {
  const agent = await authenticate(req);
  if (agent instanceof Response) return agent;
  return new Response(null, { status: 405, headers: { allow: "POST" } });
}

export async function DELETE() {
  return new Response(null, { status: 405, headers: { allow: "POST" } });
}
