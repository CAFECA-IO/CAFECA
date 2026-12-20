import { projectNodeEnabled, projectRpcFetch } from "@/server/borg-node";
import { env } from "@/server/env";

/**
 * Info: (20261220 - Luphia)
 * 瀏覽器使用唯讀代理，專案節點的交易、P2P 與管理功能不對外。
 * 同時是 /.well-known/cafeca-configuration 公布給依賴方的公開 RPC：只允許讀取類方法，開放 CORS。
 */
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST,OPTIONS", "access-control-allow-headers": "content-type" };

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

const ALLOWED = new Set([
  "eth_chainId",
  "eth_blockNumber",
  "eth_call",
  "eth_getBalance",
  "eth_getCode",
  "eth_getLogs",
  "eth_getTransactionReceipt",
  "eth_getTransactionByHash",
  "eth_getBlockByNumber",
  "eth_gasPrice",
  "eth_estimateGas",
  "net_version",
]);

const headers = { ...CORS, "cache-control": "no-store" };
const reject = (status: number, code: number, message: string, id: unknown = null) =>
  Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { status, headers });

export async function POST(req: Request) {
  const limit = 2 * 1024 * 1024;
  if (Number(req.headers.get("content-length")) > limit) return reject(413, -32600, "request too large");
  const reader = req.body?.getReader();
  if (!reader) return reject(400, -32700, "invalid JSON");
  let body;
  try {
    // Info: (20261220 - Luphia) 分段上傳也套用相同上限，在轉交節點前驗完全部方法。
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        void reader.cancel().catch(() => undefined);
        return reject(413, -32600, "request too large");
      }
      text += decoder.decode(value, { stream: true });
    }
    body = JSON.parse(text + decoder.decode());
  } catch { return reject(400, -32700, "invalid JSON"); }
  finally { reader.releaseLock(); }
  const list = Array.isArray(body) ? body : [body];
  if (!list.length || list.length > 100) return reject(400, -32600, "invalid batch size");
  for (const item of list) {
    if (!item || typeof item.method !== "string" || Array.isArray(item)) return reject(400, -32600, "invalid request");
    if (!ALLOWED.has(item.method)) return reject(200, -32601, "method not allowed", item.id ?? null);
  }
  try {
    const send = projectNodeEnabled() ? projectRpcFetch : fetch;
    const res = await send(env.rpcUrl, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), cache: "no-store", signal: AbortSignal.timeout(30_000),
    });
    return new Response(res.body, { status: res.status, headers: { ...headers, "content-type": "application/json" } });
  } catch {
    return reject(503, -32000, "BorgChain RPC 暫時無法使用，請稍後再試");
  }
}
