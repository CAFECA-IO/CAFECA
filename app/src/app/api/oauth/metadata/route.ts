import { publicOrigin } from "@/server/origin";

/**
 * Info: (20261209 - Luphia)
 * GET /.well-known/oauth-authorization-server（next.config rewrite 到這裡；RFC 8414）
 * AI Agent 的 OAuth 2.1 授權伺服器中繼資料。Agent 由公司帳戶在 CAFECA 登記，取得 client_id 與 client_secret。
 */
export function GET(req: Request) {
  const o = publicOrigin(req);
  return Response.json(
    {
      issuer: o,
      authorization_endpoint: `${o}/oauth/authorize`,
      token_endpoint: `${o}/api/oauth/token`,
      revocation_endpoint: `${o}/api/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["client_credentials", "authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      revocation_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      scopes_supported: ["agent"],
      authorization_response_iss_parameter_supported: true,
      service_documentation: `${o}/agent-docs`,
    },
    { headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=300" } },
  );
}
