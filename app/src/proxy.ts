import { NextResponse, type NextRequest } from "next/server";
import { frozen } from "@/server/data-root";
import { allowLegacy } from "@/server/federation/vault";

const allowed = new Set([
  "/api/rpc",
  "/api/rpc/peer",
  "/api/rpc/health",
  "/.well-known/cafeca-configuration",
  "/.well-known/oauth-authorization-server",
]);

// Info: (20261229 - Luphia) 只允許靜態離線工具在網站停寫時載入，登入、交易和其他 API 繼續套用原限制。
const portable = new Set(["index.html", "portable.html", "manifest.webmanifest", "mark-192.png", "mark-512.png", "sw.js"].map(name => "/present/" + name));

// Info: (20261224 - Luphia) 站台鎖定時禁止建立登入挑戰及寫入活動紀錄。
export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if ((req.method === "GET" || req.method === "HEAD") && portable.has(path)) return NextResponse.next();
  const legacy = path === "/sdk/cafeca-connect.js" || (path.startsWith("/dl/") &&
    !["/dl/pair", "/dl/id", "/dl/ticket", "/dl/recover", "/dl/pay"].includes(path));
  if (legacy && !(await allowLegacy())) {
    return new Response("舊版網站登入與簽章通道已停止。請由原網站重新發起隱私登入。", {
      status: 410, headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" },
    });
  }
  if (!frozen() || allowed.has(path)) return NextResponse.next();
  const headers = { "cache-control": "no-store", "retry-after": "60" };
  if (path === "/" && (req.method === "GET" || req.method === "HEAD")) {
    return new Response("CAFECA 正在維護，登入和交易暫停。請稍後重試。", {
      status: 503, headers: { ...headers, "content-type": "text/plain; charset=utf-8" },
    });
  }
  return NextResponse.json({ error: "STORAGE_LOCKED" }, { status: 503, headers });
}

export const config = { matcher: ["/((?!_next/static/|_next/image|favicon.ico).*)"] };
