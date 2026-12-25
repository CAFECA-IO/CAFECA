import assert from "node:assert/strict";
import { basename } from "node:path";

// Info: (20261225 - Luphia) 限在合成站台的 standalone 子程序提供固定的節點回應，其他伺服器端外連一律拒絕。
assert.ok(basename(process.cwd()).startsWith("cafeca-test-") && process.env.PUBLIC_ORIGIN === "https://pilot.example" &&
  process.env.HOSTNAME === "127.0.0.1" && process.env.CAFECA_BACKGROUND_JOBS === "off");
globalThis.fetch = async (input, init) => {
  if (String(input) === "http://borg-node:9017/health") return Response.json({
    chain_id: 28222, peers: 1, head: 42, finalized: 42, head_age_secs: 3, base: 0,
  });
  assert.equal(String(input), "http://borg-node:8555");
  const queries = JSON.parse(String(init.body));
  const now = Math.floor(Date.now() / 1000);
  return Response.json(queries.map(({ id, method, params }) => {
    const result = method === "eth_chainId" ? "0x6e3e" : method === "eth_blockNumber" ? "0x2a" :
      method === "eth_getBlockByNumber" ? params[0] === "0x0" ?
        { number: "0x0", hash: "0x57cf525af680a42954a35840de02baafba1521e5a4136a17f1f857108d22bc6c" } :
        { number: "0x2a", hash: "0x" + "f".repeat(64), timestamp: "0x" + (now - 3).toString(16) } : undefined;
    assert.ok(result);
    return { id, jsonrpc: "2.0", result };
  }));
};
