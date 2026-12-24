import { test } from "node:test";
import assert from "node:assert/strict";
import { sandbox } from "../test/sandbox";
import { BORG_NODE, inspectNode } from "./borg-node";

sandbox({
  CAFECA_BORG_NODE: "1", RPC_URL: "https://stale.example", BORG_RPC_URL: "https://stale.example",
  BORG_CHAIN_ID: "8018", PUBLIC_RPC_URL: "https://stale.example", PUBLIC_ORIGIN: "https://wallet.example",
});

type Overrides = { chainId?: string; genesis?: string; timestamp?: number; metrics?: Record<string, unknown> };

function fakeNode(overrides: Overrides = {}, calls: string[] = []): typeof fetch {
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

test("跟隨節點須通過鏈 ID、創世、區塊時間、最終確認與對等連線檢查", async () => {
  const now = Math.floor(Date.now() / 1000);
  const check = async (overrides: Overrides, expected: string) =>
    assert.equal((await inspectNode(fakeNode(overrides))).status, expected);
  await check({}, "ready");
  await check({ genesis: "0x" + "0".repeat(64) }, "wrong-chain");
  await check({ chainId: "0x1" }, "wrong-chain");
  await check({ metrics: { chain_id: 31337 } }, "wrong-chain");
  await check({ metrics: { peers: 0 } }, "disconnected");
  await check({ metrics: { finalized: 41 } }, "syncing");
  await check({ metrics: { head_age_secs: 100 } }, "syncing");
  await check({ metrics: { head: 40, finalized: 40 } }, "syncing");
  await check({ timestamp: now - 90 }, "syncing");
  await check({ timestamp: now + 90 }, "syncing");
  await check({ metrics: { base: 43 } }, "unavailable");
  await check({ metrics: { peers: "1" } }, "unavailable");
  assert.equal((await inspectNode(async () => Response.json([]))).status, "unavailable");
  assert.equal((await inspectNode(async () => { throw new Error("node offline"); })).status, "unavailable");
});

test("專案節點覆蓋兩組舊網址及後台設定，私密登入不公布節點，示範版只公布本站代理，拒絕含寫入的批次", async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", fakeNode({}, calls));
  const { env } = await import("./env");
  const { borgConfigDetail } = await import("./borg/config");
  const { GET: config } = await import("../app/api/signin/config/route");
  const { GET: health } = await import("../app/api/rpc/health/route");
  const { POST } = await import("../app/api/rpc/route");
  const { publicClient } = await import("./chain");
  const { borgPublic } = await import("./borg/chain");
  const settings = await borgConfigDetail({ rpcUrl: "https://old.example", chainId: 31337 });
  assert.equal(env.rpcUrl, BORG_NODE.rpc);
  assert.deepEqual(settings.rpcUrl, { source: "env", value: BORG_NODE.rpc });
  assert.deepEqual(settings.chainId, { source: "env", value: 28222 });
  const doc = await (await config(new Request("https://wallet.example/"))).json();
  assert.deepEqual(doc, { protocol: "cafeca-private", enabled: false, versions: [] });
  const previous = { ...process.env };
  try {
    Object.assign(process.env, { CAFECA_MODE: "development", CAFECA_FEDERATION: "demo", PUBLIC_ORIGIN: "http://localhost:10002" });
    const demo = await (await config(new Request("http://localhost:10002/"))).json();
    assert.equal(demo.chain.rpc, "http://localhost:10002/api/rpc");
  } finally {
    for (const name of ["CAFECA_MODE", "CAFECA_FEDERATION"]) if (!(name in previous)) delete process.env[name];
    Object.assign(process.env, previous);
  }
  const read = { jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] };
  const send = (payload: unknown) => POST(new Request("https://wallet.example/api/rpc", { method: "POST", body: JSON.stringify(payload) }));
  for (const method of ["eth_sendRawTransaction", "borgchain_hostBlocks", "eth_sign"]) {
    assert.equal((await (await send([read, { ...read, method }])).json()).error.code, -32601);
  }
  for (const bad of [null, [], [null], Array(101).fill(read)]) assert.equal((await send(bad)).status, 400);
  assert.equal((await send({ ...read, params: ["x".repeat(2 * 1024 * 1024)] })).status, 413);
  assert.equal((await POST(new Request("https://wallet.example/api/rpc", { method: "POST", body: "{" }))).status, 400);
  assert.equal(calls.length, 0);
  const [status, response] = await Promise.all([health(), send(read)]);
  assert.equal(status.status, 200);
  assert.equal(status.headers.get("cache-control"), "no-store");
  const info = await status.json();
  assert.equal(info.status, "ready");
  assert.equal(info.historyBase, 12);
  const logs = (fromBlock: string) => ({ ...read, method: "eth_getLogs", params: [{ fromBlock }] });
  for (const from of ["earliest", "0x0", "0xc"])
    assert.equal((await (await send([read, logs(from)])).json()).error.code, -32001);
  assert.equal((await send(logs("0xd"))).status, 200);
  assert.equal(calls.filter((name) => name === "eth_getLogs").length, 1);
  assert.equal((await response.json()).result, "0x2a");
  assert.equal(await publicClient.getChainId(), 28222);
  assert.equal(await (await borgPublic()).getBlockNumber(), 42n);
  assert.equal(calls.filter((name) => name === "metrics").length, 1);
  assert.equal(calls.filter((name) => name === "eth_blockNumber").length, 2);
});
