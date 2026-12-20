import "server-only";
import { OAuthError } from "./agents";

const NO_STORE = { "cache-control": "no-store", pragma: "no-cache" };

/** Info: (20261209 - Luphia) 權杖端點的表單（也接受 JSON） */
export async function readForm(req: Request) {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const j = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    return new URLSearchParams(Object.entries(j).map(([k, v]) => [k, String(v)]));
  }
  return new URLSearchParams(await req.text());
}

export function clientCredentials(req: Request, form: URLSearchParams) {
  const h = req.headers.get("authorization");
  if (h?.toLowerCase().startsWith("basic ")) {
    const raw = Buffer.from(h.slice(6).trim(), "base64").toString("utf8");
    const i = raw.indexOf(":");
    if (i > 0) return { id: decodeURIComponent(raw.slice(0, i)), secret: decodeURIComponent(raw.slice(i + 1)) };
  }
  const id = form.get("client_id");
  const secret = form.get("client_secret");
  if (!id || !secret) throw new OAuthError("invalid_client", "需要 client_id 與 client_secret", 401);
  return { id, secret };
}

export function oauthError(e: unknown) {
  if (e instanceof OAuthError) {
    const headers: Record<string, string> = { ...NO_STORE };
    if (e.status === 401) headers["www-authenticate"] = 'Basic realm="cafeca"';
    return Response.json({ error: e.code, error_description: e.message }, { status: e.status, headers });
  }
  console.error("[oauth]", e);
  return Response.json({ error: "server_error", error_description: "伺服器錯誤" }, { status: 500, headers: NO_STORE });
}
