import { before, test } from "node:test";
import assert from "node:assert/strict";
import { epoch, genesis } from "../../scripts/borg-bootstrap.mjs";

let monitor: typeof import("../../scripts/borg-watch.mjs");
let repair: typeof import("../../scripts/borg-repair.mjs");
before(async () => {
  monitor = await import("../../scripts/borg-watch.mjs");
  repair = await import("../../scripts/borg-repair.mjs");
});
const hash = "0x" + "a".repeat(64);
const floor = 162667;
const point = (i: number) => ({ height: floor + i, hash, tip: floor + i, peers: 1, ok: true });
const local = {
  source: "project", chainId: 28222, genesisHash: genesis, blockHash: hash, height: floor, finalized: floor,
  peers: 1, status: "ready", historyBase: 0, ageSeconds: 7,
};
const status = { chainId: 28222, genesis, finalized: floor, head: { number: floor }, epochSlots: epoch };
const ref = { number: floor, hash, final: true };

test("觀察器只讀本機健康與同高區塊，拒絕假鏈、截斷歷史和未確認結果", async () => {
  const sample = (d = local, s = status, b = ref) => monitor.sampleBorg(async (url, init) => {
    assert.equal(init?.redirect, "error");
    if (url === "http://127.0.0.1:10002/api/rpc/health") return Response.json(d);
    if (url === "https://borg-explorer.caloud.tw/api/status") return Response.json(s);
    assert.equal(url, "https://borg-explorer.caloud.tw/api/block/" + floor);
    return Response.json(b);
  });
  assert.deepEqual(await sample(), point(0));
  for (const override of [{ historyBase: 1 }, { genesisHash: hash }, { finalized: floor - 1 }, { source: "external" }])
    await assert.rejects(sample({ ...local, ...override }));
  await assert.rejects(sample(local, { ...status, genesis: hash }));
  await assert.rejects(sample(local, status, { ...ref, final: false }));
  await assert.rejects(sample(local, status, { ...ref, hash: genesis }));
  assert.equal((await sample({ ...local, peers: 0 })).ok, false);
});

test("斷線重撥、長停滯預取。正在追趕、參考鏈停止、觀測中斷或高度倒退時不打斷重播", () => {
  const { observeProgress, retryDelay } = monitor;
  const run = (n: number, sample: (i: number) => ReturnType<typeof point> | null) => {
    let state;
    for (let i = 0; i <= n; i++) state = observeProgress(state, sample(i), 30_000 * i);
    return state!;
  };
  const stalled = (i: number) => ({ ...point(0), ok: false, tip: floor + 8000 + i });
  const down = (i: number) => ({ ...stalled(i), peers: 0 });
  assert.equal(run(2, down).action, "wait");
  assert.equal(run(3, down).action, "follow");
  assert.equal(run(5, stalled).action, "wait");
  assert.equal(run(6, stalled).action, "refill");
  assert.equal(run(7, () => stalled(0)).action, "wait");
  assert.equal(run(7, i => ({ ...stalled(i), height: floor + i })).action, "wait");
  assert.equal(run(7, i => i === 4 ? null : stalled(i)).action, "wait");
  assert.equal(run(6, i => i === 6 ? { ...stalled(i), height: floor - 1 } : stalled(i)).action, "wait");
  assert.equal(run(10, point).healthySince, 0);
  assert.equal(run(10, i => i === 5 ? null : point(i)).healthySince, 180_000);
  assert.equal(run(10, () => point(0)).healthySince, 300_000);
  assert.deepEqual([0, 1, 5, 100].map(retryDelay), [120_000, 240_000, 3_600_000, 3_600_000]);
});

function fake(options: { wrong?: boolean; fail?: boolean; mismatch?: boolean; batches?: boolean } = {}) {
  let ms = 0, calls = 0;
  const commands: string[] = [];
  const request: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect, "error");
    if (url === "https://borg-explorer.caloud.tw/api/status") return Response.json(status);
    if (url === "https://borg-explorer.caloud.tw/api/block/" + floor) return Response.json(options.mismatch ? { ...ref, hash: genesis } : ref);
    assert.equal(url, "http://borg-node:8556");
    const { method, params } = JSON.parse(String(init?.body));
    if (method === "borgchain_getBlocks") {
      if (++calls <= 2 || options.fail) return Response.json({ id: 1, error: { message: "timed out" } });
      return Response.json({ id: 1, result: params[0] });
    }
    const values: Record<string, unknown> = {
      net_peerCount: "0x1", eth_chainId: "0x6e3e", eth_blockNumber: "0x" + floor.toString(16),
      eth_getBlockByNumber: params[0] === "0x0" ? { hash: options.wrong ? hash : genesis } : { hash },
    };
    assert.ok(Object.hasOwn(values, method));
    return Response.json({ id: 1, result: values[method] });
  };
  return {
    commands,
    run: () => repair.refill({
      request, command: (cmd: string) => commands.push(cmd), signal: new AbortController().signal,
      linked: () => false, info: () => {}, now: () => ms, pause: async (n: number) => { ms += n; }, floor,
      preload: async (_: string, get = fetch) => {
        if (!options.batches) return;
        await Promise.all(["a", "b"].map(async (id) => {
          const r = await get("http://borg-node:8556", {
            redirect: "error", signal: AbortSignal.timeout(5000), body: JSON.stringify({ method: "borgchain_getBlocks", params: [[id]] }),
          });
          assert.deepEqual((await r.json()).result, [id]);
        }));
      },
    }),
  };
}

test("並行逾時共用重撥，重取相同的 CID，最終只恢復 8555", async () => {
  const { run, commands } = fake({ batches: true });
  assert.equal(await run(), floor);
  assert.deepEqual(commands, ["refill", "refill", "follow"]);
});

test("錯鏈、同高不符與持續逾時停止修復。重撥至多 14 次", async () => {
  for (const o of [{ wrong: true }, { mismatch: true }, { fail: true, batches: true }]) {
    const { run, commands } = fake(o);
    await assert.rejects(run(), /WRONG_CHAIN|BLOCK_MISMATCH|DIAL_LIMIT/);
    assert.equal(commands.at(-1), "follow");
    assert.equal(commands.length, o.fail ? 16 : 2);
  }
});

test("專用網的兩個節點須在相同創世與高度取得同一區塊，任一節點異常就重計五分鐘", async () => {
  const pin = "0x" + "6".repeat(64);
  const chainId = 0xcafeca;
  const d = { ...local, chainId, genesisHash: pin, height: 8, finalized: 8 };
  const s = { chain_id: chainId, finalized: 9, head: 9, peers: 1, base: 0, head_age_secs: 1 };
  const batch = [
    { id: 3, result: { number: "0x8", hash } }, { id: 1, result: "0xcafeca" },
    { id: 2, result: { number: "0x0", hash: pin } },
  ];
  const read = (reader = d, producer = s, reply: unknown = batch) => monitor.sampleDedicated(async (url, init) => {
    assert.equal(init?.redirect, "error");
    if (url === "http://127.0.0.1:10002/api/rpc/health") return Response.json(reader);
    if (url === "http://borg-producer:9017/health") return Response.json(producer);
    assert.equal(url, "http://borg-producer:8555");
    const calls = JSON.parse(String(init?.body));
    assert.deepEqual(calls.map((c: { method: string }) => c.method),
      ["eth_chainId", "eth_getBlockByNumber", "eth_getBlockByNumber"]);
    assert.deepEqual(calls.map((c: { params: unknown[] }) => c.params), [[], ["0x0", false], ["0x8", false]]);
    return Response.json(reply);
  });
  const sample = await read();
  assert.deepEqual(sample, { chainId, genesisHash: pin, height: 8, hash, peers: 1, tip: 9, ok: true });
  for (const delta of [{ chainId: 28222 }, { genesisHash: genesis }, { historyBase: 1 }, { peers: 0 }, { finalized: 7 }])
    await assert.rejects(read({ ...d, ...delta }), /NODE_UNCONFIRMED/);
  for (const delta of [{ peers: 0 }, { head_age_secs: 61 }, { head: 12, finalized: 12 }, { head: 8 }, { chain_id: 28222 }])
    await assert.rejects(read(d, { ...s, ...delta }), /REFERENCE_UNCONFIRMED/);
  for (const values of [batch.slice(1), [...batch, batch[0]], [batch[1], batch[1], batch[2]],
    [{ id: 3, result: { number: "0x8", hash: pin } }, batch[1], batch[2]],
    [batch[0], batch[1], { id: 2, result: { number: "0x0", hash } }]])
    await assert.rejects(read(d, s, values), /REFERENCE_UNCONFIRMED/);
  const first = monitor.observeProgress(undefined, sample, 10_000);
  const next = { ...sample, height: 9 };
  assert.equal(monitor.observeProgress(first, next, 22_000).healthySince, 10_000);
  assert.equal(monitor.observeProgress(first, { ...next, genesisHash: hash }, 22_000).healthySince, 22_000);
  assert.equal(monitor.observeProgress(first, { ...next, chainId: 28222 }, 22_000).healthySince, 22_000);
  const gap = monitor.observeProgress(first, null, 22_000);
  assert.equal(monitor.observeProgress(gap, next, 34_000).healthySince, 34_000);
});
