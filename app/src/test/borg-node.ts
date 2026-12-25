import assert from "node:assert/strict";
import { BORG_NODE } from "../server/borg-node";

export type Overrides = { chainId?: string; genesis?: string; timestamp?: number; metrics?: Record<string, unknown> };

export function fakeNode(overrides: Overrides = {}, calls: string[] = []): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    assert.equal(init?.redirect, "error");
    if (url === BORG_NODE.metrics) {
      calls.push("metrics");
      return Response.json({ chain_id: 28222, base: 12, peers: 1, head: 42, finalized: 42, head_age_secs: 3, ...overrides.metrics });
    }
    assert.equal(url, BORG_NODE.rpc);
    const req = JSON.parse(String(init?.body));
    const answer = ({ id, method, params }: { id: number; method: string; params: unknown[] }) => {
      calls.push(method);
      const result = method === "eth_chainId" ? (overrides.chainId ?? "0x6e3e")
        : method === "eth_getBlockByNumber" ? params[0] === "0x0"
          ? { number: "0x0", hash: overrides.genesis ?? BORG_NODE.genesis }
          : { number: "0x2a", hash: "0x" + "f".repeat(64), timestamp: "0x" + (overrides.timestamp ?? Math.floor(Date.now() / 1000) - 3).toString(16) }
        : "0x2a";
      return { jsonrpc: "2.0", id, result };
    };
    return Response.json(Array.isArray(req) ? req.map(answer).reverse() : answer(req));
  };
}
