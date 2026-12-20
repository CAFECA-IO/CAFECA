import { authenticateClient, revokeToken } from "@/server/agents";
import { clientCredentials, oauthError, readForm } from "@/server/oauth-http";

/** Info: (20261209 - Luphia) POST /api/oauth/revoke（RFC 7009）：撤銷 refresh_token；存取權杖為短效 JWT，自然過期 */
export async function POST(req: Request) {
  try {
    const form = await readForm(req);
    const { id, secret } = clientCredentials(req, form);
    const agent = await authenticateClient(id, secret);
    await revokeToken(agent, form.get("token") ?? "");
    return new Response(null, { status: 200, headers: { "cache-control": "no-store" } });
  } catch (e) {
    return oauthError(e);
  }
}
