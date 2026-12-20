import { verifyDrone, type DroneAuth } from "@/server/borg/drone-auth";
import { droneInbox, droneReply } from "@/server/borg/drones";
import { pairCancel, pairOpen, pairWait, RpcError } from "@/server/borg/pairing";
import { HttpError } from "@/server/session";

/**
 * Info: (20261211 - Luphia)
 * drone 呼叫 CAFECA 的入口（ADR-15）：CAFECA 不連到 drone，由 drone 定期來取主人的訊息。
 * POST /api/borg/drone，本文為 JSON-RPC 2.0，加上 `auth`（drone.key 簽章，格式見 server/borg/drone-auth.ts）：
 *   cafeca_inbox { since?, wait?（≤25 秒）, limit? } → { messages: [{ id, seq, text, at }], next }
 *   cafeca_reply { text, kind?: "reply" | "alert", reply_to? } → { id, seq }
 *   cafeca_pair_open／cafeca_pair_wait／cafeca_pair_cancel：配對（Borg 配對規格第 2 版；不要求 drone 已是會員）
 * 收件匣只接受 CAFECA 簽發過主人身分憑證、而且鏈上主人仍是會員主人合約的 drone。
 */
type Req = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown>; auth?: DroneAuth };

const CODE: Record<number, number> = { 400: -32602, 401: -32001, 403: -32002, 404: -32004, 429: -32005, 503: -32000 };

export async function POST(req: Request) {
  let body: Req;
  try {
    body = await req.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON 格式錯誤" } }, { status: 400 });
  }
  const id = body.id ?? null;
  const p = body.params ?? {};
  try {
    if (body.jsonrpc !== "2.0" || typeof body.method !== "string") throw new HttpError(400, "不是有效的 JSON-RPC 請求");
    const drone = await verifyDrone(body.method, p, body.auth);
    let result: unknown;
    if (body.method === "cafeca_inbox") {
      result = await droneInbox(drone, Number(p.since ?? 0) || 0, Number(p.wait ?? 0) || 0, Number(p.limit ?? 50) || 50);
    } else if (body.method === "cafeca_reply") {
      result = await droneReply(drone, p);
    } else if (body.method === "cafeca_pair_open") {
      const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
      result = await pairOpen(drone, p, ip);
    } else if (body.method === "cafeca_pair_wait") {
      result = await pairWait(drone, p);
    } else if (body.method === "cafeca_pair_cancel") {
      result = await pairCancel(drone, p);
    } else {
      return Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: `不支援的方法：${body.method}` } });
    }
    return Response.json({ jsonrpc: "2.0", id, result }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof RpcError) return Response.json({ jsonrpc: "2.0", id, error: { code: e.code, message: e.message } });
    const status = e instanceof HttpError ? e.status : 500;
    if (status >= 500 && !(e instanceof HttpError)) console.error("[borg] drone", e);
    return Response.json({ jsonrpc: "2.0", id, error: { code: CODE[status] ?? -32000, message: e instanceof Error ? e.message : String(e) } });
  }
}
