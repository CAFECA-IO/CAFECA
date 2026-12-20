import "server-only";

/**
 * Info: (20261209 - Luphia)
 * 對外網址：PUBLIC_ORIGIN 優先；沒有設定時依反向代理的 X-Forwarded-Host／X-Forwarded-Proto 推算，
 * 避免部署在代理後方時公布成 http://localhost:10002。
 */
export function publicOrigin(req: Request): string {
  if (process.env.PUBLIC_ORIGIN) return process.env.PUBLIC_ORIGIN.replace(/\/+$/, "");
  const h = req.headers;
  const host = h.get("x-forwarded-host")?.split(",")[0].trim() || h.get("host");
  const proto = h.get("x-forwarded-proto")?.split(",")[0].trim() || new URL(req.url).protocol.replace(":", "");
  return host ? `${proto}://${host}` : new URL(req.url).origin;
}
