import { verifyDrone, type DroneAuth } from "@/server/borg/drone-auth";
import { droneInbox, droneReply } from "@/server/borg/drones";
import { pairCancel, pairOpen, pairWait, RpcError } from "@/server/borg/pairing";
import { HttpError } from "@/server/session";
import { acceptSignedRequest, requestBudget } from "@/server/borg/gateway";
import { clientIp } from "@/server/ratelimit";
import { boundedJson } from "@/server/authorization";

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

const allow = requestBudget();
const methods = new Set(["cafeca_inbox", "cafeca_reply", "cafeca_pair_open", "cafeca_pair_wait", "cafeca_pair_cancel"]);
const CODE: Record<number, number> = { 400: -32602, 401: -32001, 403: -32002, 404: -32004, 429: -32005, 503: -32000 };

export async function POST(req: Request) {
  const ip = clientIp(req);
  if (!allow(ip)) return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32005, message: "請稍後再試" } });
  let body: Req;
  try {
    body = await boundedJson(req, 32_768);
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON 格式錯誤" } }, { status: 400 });
  }
  const id = body.id ?? null;
  const p = body.params ?? {};
  try {
    if (body.jsonrpc !== "2.0" || typeof body.method !== "string" || !p || typeof p !== "object" || Array.isArray(p) ||
      !(id === null || Number.isSafeInteger(id) || (typeof id === "string" && id.length <= 80)))
      throw new HttpError(400, "不是有效的 JSON-RPC 請求");
    if (!methods.has(body.method)) return Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: "不支援的方法" } });
    const drone = await verifyDrone(body.method, p, body.auth);
    await acceptSignedRequest(body.method, drone, p, body.auth);
    let result: unknown;
    if (body.method === "cafeca_inbox") {
      result = await droneInbox(drone, Number(p.since ?? 0) || 0, Number(p.wait ?? 0) || 0, Number(p.limit ?? 50) || 50);
    } else if (body.method === "cafeca_reply") {
      result = await droneReply(drone, p);
    } else if (body.method === "cafeca_pair_open") {
      result = await pairOpen(drone, p, ip, body.auth);
    } else if (body.method === "cafeca_pair_wait") {
      result = await pairWait(drone, p);
    } else {
      result = await pairCancel(drone, p);
    }
    return Response.json({ jsonrpc: "2.0", id, result }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof RpcError) return Response.json({ jsonrpc: "2.0", id, error: { code: e.code, message: e.message } });
    const status = e instanceof HttpError ? e.status : 500;
    if (status >= 500 && !(e instanceof HttpError)) console.error("[borg] drone unavailable");
    return Response.json({ jsonrpc: "2.0", id, error: { code: CODE[status] ?? -32000, message: e instanceof HttpError && status < 500 ? e.message : "代理服務暫時無法使用" } });
  }
}
