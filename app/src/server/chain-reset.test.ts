import { before, test } from "node:test";
import assert from "node:assert/strict";
import { keccak256, toBytes, type Hex } from "viem";
import { addr, sandbox } from "../test/sandbox";

const OLD = { chainId: 28222, deployed: true, keyring: addr(0xbeef), startBlock: 100, genesisHash: `0x${"11".repeat(32)}` };
const NEW = { ...OLD, startBlock: 235, genesisHash: `0x${"22".repeat(32)}` };
sandbox({ CAFECA_DEPLOYMENT: JSON.stringify(NEW), KYC_SIGNER_KEY: `0x${"01".repeat(32)}` });

let cfg!: typeof import("@/lib/config");
let kd!: typeof import("./passkey-auth/key-directory");
let hdr!: typeof import("./anchor/header");
let cp!: typeof import("./anchor/checkpoint");
let cr!: typeof import("./chain-reset");
let store!: typeof import("./store");
before(async () => {
  cfg = await import("@/lib/config");
  kd = await import("./passkey-auth/key-directory");
  hdr = await import("./anchor/header");
  cp = await import("./anchor/checkpoint");
  cr = await import("./chain-reset");
  store = await import("./store");
});

test("鏈重置（同 chainId、同 keyring 地址）：部署識別不同，舊的金鑰目錄與同步進度作廢", async () => {
  assert.notEqual(cfg.deploymentTag(OLD as never), cfg.deploymentTag(NEW as never));
  assert.equal(cfg.deploymentTag(), cfg.deploymentTag(NEW as never));
  await store.update((s) => {
    s.keyDirectory = { [addr(1).toLowerCase()]: { "0x01": { qx: "0x", qy: "0x", rpIdHash: "0x", keyClass: 2, addedAt: 1, syncedAt: 1 } } } as never;
    s.keyDirectoryDeployment = cfg.deploymentTag(OLD as never);
    s.keyDirectoryKeyring = OLD.keyring.toLowerCase(); // Info: (20261214 - Luphia) 舊版只比對這個：會誤判為同一個部署
    s.keyDirectorySync = { lastBlock: 9_999, at: 1 };
  });
  assert.deepEqual(kd.directoryOf(await store.read()), {});
  await store.update(kd.ensureCurrent);
  const s = await store.read();
  assert.equal(s.keyDirectoryDeployment, cfg.deploymentTag());
  assert.equal(s.keyDirectorySync, undefined);
  assert.deepEqual(s.keyDirectory, {});
});

/** Info: (20261214 - Luphia) 依合約規則產生一段 header 鏈 */
function chain(seqType: string, n: number) {
  const out: { seqType: string; seqId: number; root: Hex; meta: Hex; headerHash: Hex; prev: Hex }[] = [];
  let prev = hdr.ZERO32;
  for (let i = 1; i <= n; i++) {
    const root = keccak256(toBytes(`${seqType}:${i}`));
    const meta = i % 2 ? "0x" : (`0x${i.toString(16).padStart(2, "0")}` as Hex);
    const headerHash = hdr.headerHashOf(seqType, i, root, prev, meta);
    out.push({ seqType, seqId: i, root, meta, headerHash, prev });
    prev = headerHash;
  }
  return out;
}

test("存證歷史：驗證 header 鏈並算出接續點與 historyRoot；缺號或被改動時拒絕", () => {
  const h = chain("audit", 5);
  const recs = h.map((x) => ({ ...x, chainId: 28222, txHash: "0x", block: 1, anchoredAt: 1 }));
  const job = { id: "j", seqType: "audit", seqId: 6, root: keccak256(toBytes("audit:6")), meta: "0x", prevHeaderHash: h[4].headerHash, headerHash: "0x", createdAt: 1, attempts: 0, nextAttemptAt: 0 };
  const l = cp.localCheckpoint({ anchorRecords: recs, anchorOutbox: [job] }, "audit", 28222);
  assert.ok(l.ok);
  assert.equal(l.last, 5);
  assert.equal(l.headerHash, h[4].headerHash);
  assert.equal(l.historyRoot, hdr.historyRootOf(h.map((x) => x.headerHash)));
  assert.equal(l.pending, 1);

  // Info: (20261214 - Luphia) 其他 chainId 的紀錄不算
  assert.equal((cp.localCheckpoint({ anchorRecords: recs }, "audit", 1) as { last: number }).last, 0);
  // Info: (20261214 - Luphia) 缺第 3 筆
  assert.equal(cp.localCheckpoint({ anchorRecords: recs.filter((r) => r.seqId !== 3) }, "audit", 28222).ok, false);
  // Info: (20261214 - Luphia) 第 2 筆的 root 被改
  assert.equal(cp.localCheckpoint({ anchorRecords: recs.map((r) => (r.seqId === 2 ? { ...r, root: hdr.ZERO32 } : r)) }, "audit", 28222).ok, false);
  // Info: (20261214 - Luphia) 待送的工作沒有接在歷史之後
  assert.equal(cp.localCheckpoint({ anchorRecords: recs, anchorOutbox: [{ ...job, prevHeaderHash: hdr.ZERO32 }] }, "audit", 28222).ok, false);
});

test("historyRoot：單筆是自己、與順序無關的配對雜湊", () => {
  const [a, b, c] = chain("x", 3).map((x) => x.headerHash);
  assert.equal(hdr.historyRootOf([a]), a.toLowerCase());
  const ab = keccak256((a < b ? `${a}${b.slice(2)}` : `${b}${a.slice(2)}`) as Hex);
  const cc = keccak256(`${c}${c.slice(2)}` as Hex);
  assert.equal(hdr.historyRootOf([a, b, c]), keccak256((ab < cc ? `${ab}${cc.slice(2)}` : `${cc}${ab.slice(2)}`) as Hex));
});

test("重新簽發：只重現資料庫中仍有效的核准結果", () => {
  const now = Date.UTC(2026, 11, 13);
  const day = 86400_000;
  const kcase = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    purpose: "onboard",
    createdAt: now - 30 * day,
    processedAt: now - 30 * day,
    status: "approved",
    decidedBy: "auto",
    hashes: { front: "f", back: "b", face: "c" },
    fields: { nationality: "TW" },
    ...over,
  });
  const s = {
    kyc: {
      [addr(1)]: { level: 2, ts: 1, cases: [kcase("a1")] },
      [addr(2)]: { level: 2, ts: 1, cases: [kcase("a2", { decidedBy: "prototype" })] },
      [addr(3)]: { level: 2, ts: 1, reverify: { at: 1, reason: "原型期" }, cases: [kcase("a3")] },
      [addr(4)]: { level: 2, ts: 1, cases: [kcase("a4", { processedAt: now - 400 * day })] },
      [addr(5)]: { level: 0, ts: 1, cases: [kcase("a5", { status: "rejected" })] },
      [addr(6)]: { level: 2, ts: 1, cases: [kcase("a6")] },
    },
    identitySync: { lastBlock: 1, log: [{ account: addr(6), block: 1, action: "suspend", at: now - day }] },
    entities: {
      [addr(0xe1).toLowerCase()]: {
        entity: addr(0xe1),
        application: { status: "approved", path: "moeaca", gcis: { ubn: "12345678", name: "測試", responsible: "王", changeDate: "1" } },
        verified: { ubn: "12345678", name: "測試", responsible: "王", changeDate: "1", approvedAt: now - day },
      },
      [addr(0xe2).toLowerCase()]: {
        entity: addr(0xe2),
        application: { status: "approved", path: "moeaca", gcis: { ubn: "87654321", name: "測試2", responsible: "李", changeDate: "1" } },
        verified: { ubn: "87654321", name: "測試2", responsible: "李", changeDate: "1", approvedAt: now - day },
        monitor: { lastCheck: 1, status: "revoked" },
      },
    },
  } as never;
  const prod = cr.desiredAttestations(s, { now, allowPrototype: false });
  assert.deepEqual(prod.items.map((i) => i.account).sort(), [addr(1), addr(0xe1)].map((a) => a.toLowerCase()).map((a) => prod.items.find((i) => i.account.toLowerCase() === a)!.account).sort());
  const p1 = prod.items.find((i) => i.kind === "person")!;
  assert.equal(p1.level, 2);
  assert.equal(p1.expiry, Math.floor((now - 30 * day) / 1000) + 365 * 86400);
  assert.equal(prod.items.find((i) => i.kind === "entity")!.subjectType, 1);
  const why = Object.fromEntries(prod.skipped.map((x) => [x.account.toLowerCase(), x.why]));
  assert.match(why[addr(2)], /原型期/);
  assert.match(why[addr(3)], /重新驗證/);
  assert.match(why[addr(4)], /過期/);
  assert.match(why[addr(6)], /暫停/);
  assert.match(why[addr(0xe2)], /revoked/);
  assert.equal(why[addr(5)], undefined);
  // Info: (20261214 - Luphia) 簽章者仍是 PROTOTYPE 類別時，原型期放行的照原狀重新簽發
  assert.ok(cr.desiredAttestations(s, { now, allowPrototype: true }).items.some((i) => i.account.toLowerCase() === addr(2)));
});
