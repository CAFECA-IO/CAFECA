import type { Hex } from "viem";
import { boundedJson } from "@/server/authorization";
import { BORG_NODE, projectRpcFetch } from "@/server/borg-node";
import { requireBorg } from "@/server/borg/config";
import { registerAgent, registrationRead } from "@/server/borg/registration";
import { requirePermit } from "@/server/borg/authority";
import { read } from "@/server/store";
import { exact } from "@/server/activation/trust";
import { HttpError } from "@/server/session";
import { requestBudget } from "@/server/borg/gateway";
import { clientIp } from "@/server/ratelimit";

const headers = { "cache-control": "no-store", "content-type": "application/json" };
const reads = new Set(["eth_chainId", "eth_blockNumber", "eth_getBlockByNumber", "eth_getTransactionReceipt",
  "eth_getTransactionCount", "eth_call"]);
const allow = requestBudget();

export async function POST(req: Request) {
  let id: number | string | null = null;
  const reject = (code: number, message: string) =>
    Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { headers });
  try {
    if (!allow(clientIp(req))) return reject(-32005, "request limit");
    const body = await boundedJson(req, 24_576);
    exact(body, "jsonrpc id method params");
    const { method, params } = body;
    if (body.jsonrpc !== "2.0" || typeof method !== "string" || !Array.isArray(params) ||
        !((typeof body.id === "string" && body.id.length <= 80) || Number.isSafeInteger(body.id)))
      return reject(-32600, "invalid request");
    id = body.id as string | number;
    if (!reads.has(method) && method !== "eth_sendRawTransaction") return reject(-32601, "method not allowed");
    const s = await read();
    requirePermit(s, "agents");
    if (!s.borgSettings?.enabled) return reject(-32002, "registration disabled");
    if (method === "eth_sendRawTransaction") {
      if (params.length !== 1 || typeof params[0] !== "string") return reject(-32602, "one transaction only");
      await requireBorg();
      const result = await registerAgent(params[0] as Hex);
      return Response.json({ jsonrpc: "2.0", id, result }, { headers });
    }
    if (!registrationRead(method, params, s)) return reject(-32602, "invalid registration query");
    const res = await projectRpcFetch(BORG_NODE.rpc, { method: "POST", headers,
      signal: AbortSignal.timeout(8000), body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
    return new Response(res.body, { headers, status: res.status });
  } catch (e) {
    if (e instanceof HttpError && e.message === "BORG_REGISTRATION_PENDING")
      return reject(-32010, "check original transaction receipt");
    return reject(-32002, "registration unavailable or invalid");
  }
}
