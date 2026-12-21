import { NextResponse, type NextRequest } from "next/server";
import { frozen } from "@/server/migration/control";

const allowed = new Set([
  "/api/rpc",
  "/api/rpc/peer",
  "/api/rpc/health",
  "/.well-known/cafeca-configuration",
  "/.well-known/oauth-authorization-server",
  "/api/migration/control",
  "/api/migration/enroll",
  "/api/migration/peer",
  "/api/migration/verify",
]);

// Info: (20261221 - Luphia) 連 GET 都可能建立登入挑戰或更新活動紀錄。停寫採白名單，僅保留唯讀查核、簽署的交接及健康頁。
export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (
    !frozen() ||
    allowed.has(path) ||
    (req.method === "GET" &&
      ["/admin/migration", "/admin/migration/check", "/api/admin/session", "/api/admin/migrations"].includes(path))
  )
    return NextResponse.next();
  const headers = { "cache-control": "no-store", "retry-after": "60" };
  if (path === "/" && (req.method === "GET" || req.method === "HEAD")) {
    return new Response("CAFECA 正在進行資料移交，登入和交易暫停。請稍後重試。", {
      headers: { ...headers, "content-type": "text/plain; charset=utf-8" },
    });
  }
  return NextResponse.json({ error: "MIGRATION_FROZEN" }, { status: 503, headers });
}

export const config = { matcher: ["/((?!_next/static/|_next/image|favicon.ico).*)"] };
