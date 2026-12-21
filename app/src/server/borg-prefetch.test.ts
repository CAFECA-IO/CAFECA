import { before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { epoch, genesis } from "../../scripts/borg-bootstrap.mjs";

// Info: (20261221 - Luphia) tsx 以 CommonJS 執行這個測試，DAG-CBOR 的依賴只提供 ES 模組。
let codec: typeof import("@ipld/dag-cbor");
let sync: typeof import("../../scripts/borg-prefetch.mjs");
before(async () => {
  codec = await import("@ipld/dag-cbor");
  sync = await import("../../scripts/borg-prefetch.mjs");
});

const env = { CAFECA_BORG_NODE: "1", CALOUD_ENV: "staging" };
const digest = (n: number) => n.toString(16).padStart(64, "0");
const pin = "100800:0x" + digest(100800);

test("production 忽略舊快照設定，獨立新卷從創世預取且重啟後不重跑", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cafeca-archive-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls: string[] = [];
  const warm = async (cp: string) => { calls.push(cp); };
  const config = { ...env, CALOUD_ENV: "production", BORG_CHECKPOINT: pin };
  await sync.bootstrapNode(config, dir, warm);
  await sync.bootstrapNode(config, dir, warm);
  assert.equal(readFileSync(join(dir, "checkpoint"), "utf8"), "genesis\n");
  assert.deepEqual(calls, ["genesis"]);
});

// Info: (20261221 - Luphia) 用 DAG-CBOR 的 CID 標籤建立兩種型別的連結，測試毋須連線或保留快照。
const cid = (n: number, header = false) => codec.decode(Buffer.from((header ? "d82a5826000190011b20" : "d82a58250001711220") + digest(n), "hex"));
const block = (number: number) => ({ number, hash: "0x" + digest(number), ipfs: { root: String(cid(number)) }, final: true });
const envelope = (height: number, parent = height - 1) => codec.encode({ v: 1, height, header: cid(height, true), parent: cid(parent) });

test("首次預取失敗仍交回節點驗證，同一卷重啟或人工指定起點不再預取", async (t) => {
  const { bootstrapNode } = sync;
  const dir = mkdtempSync(join(tmpdir(), "cafeca-prefetch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "prefetched");
  const calls: string[] = [];
  const warm = async (cp: string) => { calls.push(cp); throw new Error("offline"); };
  writeFileSync(join(dir, "checkpoint"), pin);
  await bootstrapNode({ ...env, CALOUD_ENV: "verify" }, dir, warm);
  await bootstrapNode({ ...env, BORG_BOOTNODE: "/dns4/example.invalid/tcp/4720" }, dir, warm);
  assert.equal(existsSync(file), false);
  await bootstrapNode(env, dir, warm);
  assert.equal(readFileSync(file, "utf8"), pin + "\n");
  await bootstrapNode(env, dir, warm);
  const manual = "115200:0x" + digest(115200);
  await bootstrapNode({ ...env, BORG_CHECKPOINT: manual }, dir, warm);
  assert.equal(readFileSync(file, "utf8"), manual + "\n");
  await bootstrapNode({ ...env, BORG_CHECKPOINT: "genesis" }, dir, warm);
  assert.deepEqual(calls, [pin]);
});

test("先核對自有節點的創世雜湊與進度，已跟上時不查索引，拒絕錯鏈及無效高度", async () => {
  const { prefetch } = sync;
  const fake = (hash = genesis, height: string | null = "0x189c0"): typeof fetch => async (url, init) => {
    assert.equal(init?.redirect, "error");
    if (url === "https://borg-explorer.caloud.tw/api/status")
      return Response.json({ chainId: 28222, genesis, epochSlots: epoch, head: { number: 100810 }, finalized: 100809 });
    assert.equal(url, "http://borg-node:8556");
    const { method } = JSON.parse(String(init?.body));
    const values: Record<string, unknown> = {
      net_peerCount: "0x1", eth_chainId: "0x6e3e", eth_getBlockByNumber: { hash }, eth_blockNumber: height,
    };
    assert.ok(Object.hasOwn(values, method));
    return Response.json({ id: 1, result: values[method] });
  };
  await prefetch(pin, fake());
  await assert.rejects(prefetch(pin, fake("0x" + digest(1))), /不符/);
  await assert.rejects(prefetch(pin, fake(genesis, null)), /不符/);
});

test("進行中的週期批次沿父連結回查，檢查分段交界、區塊雜湊及批次上限", async () => {
  const { loadTail } = sync;
  const at = async (h: number) => block(h);
  const available = new Map<string, Uint8Array>();
  for (let h = 1; h <= 65; h++) {
    available.set(String(cid(h)), envelope(h));
    available.set(String(cid(h, true)), new Uint8Array([h]));
  }
  for (const last of [1, 32, 33, 64, 65]) {
    const requested = new Set<string>();
    await loadTail(1, last, at, async (ids: string[]) => {
      assert.ok(ids.length > 0 && ids.length <= 64);
      return ids.map((id) => { requested.add(id); return available.get(id); });
    }, () => {});
    assert.equal(requested.size, last * 2);
  }
  const get = async (ids: string[]) => ids.map((id) => available.get(id));
  await assert.rejects(loadTail(1, epoch + 1, at, get), /不符/);
  await assert.rejects(loadTail(1, 1, async () => ({ ...block(1), final: false }), get), /不符/);
  await assert.rejects(loadTail(1, 1, async () => ({ ...block(1), hash: block(2).hash }), get), /不符/);
  available.set(String(cid(2)), envelope(2, 0));
  await assert.rejects(loadTail(1, 33, at, get), /不符/);
});

test("週期索引須完整且符合範圍，並行請求最多兩批，每批至多 64 個 CID", async () => {
  const { loadEpoch } = sync;
  const { encode } = codec;
  const info = { first: 1, last: epoch, epoch: 0, index: String(cid(0)), complete: true };
  const groups = Array.from({ length: Math.ceil(epoch / 1024) }, (_, i) => cid(epoch + 1 + i));
  const root = { v: 1, epoch: 0, first: 1, count: epoch, groups };
  const hash = block(epoch).hash;
  const unexpected = async () => { throw new Error("unexpected lookup"); };
  await assert.rejects(loadEpoch({ ...info, complete: false }, hash, unexpected), /不符/);
  await assert.rejects(loadEpoch(info, hash, async () => [encode({ ...root, groups: [] })]), /不符/);
  const first = Array.from({ length: 1024 }, (_, i) => cid(i + 1));
  const lookup = new Map(first.map((c, i) => [String(c), i + 1]));
  let active = 0;
  let peak = 0;
  let total = 0;
  await assert.rejects(loadEpoch(info, hash, async (ids: string[]) => {
    if (ids[0] === info.index) return [encode(root)];
    if (ids[0] === String(groups[0])) return [encode(first), encode([])];
    assert.ok(ids.length <= 64);
    total += ids.length;
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return ids.map((id) => lookup.has(id) ? envelope(lookup.get(id)!) : new Uint8Array([1]));
  }, () => {}), /不符/);
  assert.equal(peak, 2);
  assert.equal(total, 2048);
});
