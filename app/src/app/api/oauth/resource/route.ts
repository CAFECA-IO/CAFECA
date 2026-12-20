import { publicOrigin } from "@/server/origin";

/**
 * Info: (20261209 - Luphia)
 * GET /.well-known/oauth-protected-resource（以及 …/mcp；RFC 9728）
 * MCP 伺服器（受保護資源）的中繼資料：MCP 用戶端收到 401 後由此找到授權伺服器。
 */
export function GET(req: Request) {
  const o = publicOrigin(req);
  return Response.json(
    {
      resource: `${o}/mcp`,
      authorization_servers: [o],
      scopes_supported: ["agent"],
      bearer_methods_supported: ["header"],
      resource_name: "CAFECA",
      resource_documentation: `${o}/agent-docs`,
    },
    { headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=300" } },
  );
}
