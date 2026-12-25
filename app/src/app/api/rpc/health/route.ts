import { chainWindow, nodeStatus } from "@/server/borg-node";

/** Info: (20261220 - Luphia) 節點同步不阻擋登入。只提供鏈的公開狀態，無內網網址、密鑰或節點識別碼。 */
export async function GET() {
  const status = await nodeStatus();
  const { ready, seconds } = chainWindow(status);
  return Response.json({ ...status, stable: ready, stableSeconds: seconds }, {
    status: status.status === "ready" || status.status === "unmanaged" ? 200 : 503,
    headers: { "cache-control": "no-store" },
  });
}
