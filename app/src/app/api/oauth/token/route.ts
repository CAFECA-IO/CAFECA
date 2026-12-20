import { authenticateClient, exchangeCode, issueTokens, OAuthError, refreshTokens } from "@/server/agents";
import { clientCredentials, oauthError, readForm } from "@/server/oauth-http";
import { publicOrigin } from "@/server/origin";

/**
 * Info: (20261209 - Luphia)
 * POST /api/oauth/token（application/x-www-form-urlencoded；OAuth 2.1）
 * - client_credentials：Agent 以自己的身分取得存取權杖（伺服器端 Agent 的建議作法）
 * - authorization_code：公司管理者在 /oauth/authorize 核准後的授權碼＋PKCE（code_verifier），另發 refresh_token
 * - refresh_token：換新的存取權杖，refresh_token 每次輪替
 * client 驗證一律需要 client_secret（client_secret_basic 或 client_secret_post）。
 */

export async function POST(req: Request) {
  try {
    const form = await readForm(req);
    const { id, secret } = clientCredentials(req, form);
    const agent = await authenticateClient(id, secret);
    const resource = `${publicOrigin(req)}/mcp`;
    const asked = form.get("resource");
    if (asked && asked !== resource) throw new OAuthError("invalid_target", `resource 只能是 ${resource}`);
    const scope = form.get("scope");
    if (scope && scope.split(" ").some((x) => x && x !== "agent")) throw new OAuthError("invalid_scope", "只支援 scope=agent");
    const grant = form.get("grant_type");
    let out;
    if (grant === "client_credentials") out = await issueTokens(agent, resource);
    else if (grant === "authorization_code") out = await exchangeCode(agent, form.get("code") ?? "", form.get("redirect_uri") ?? "", form.get("code_verifier") ?? "");
    else if (grant === "refresh_token") out = await refreshTokens(agent, form.get("refresh_token") ?? "");
    else throw new OAuthError("unsupported_grant_type", "grant_type 只支援 client_credentials、authorization_code、refresh_token");
    return Response.json(out, { headers: { "cache-control": "no-store", pragma: "no-cache" } });
  } catch (e) {
    return oauthError(e);
  }
}
