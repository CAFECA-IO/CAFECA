import { before, test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { keccak256, toHex, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { addr } from "@/test/sandbox";
import { dataset, deployment, folder, member, pair } from "@/test/migration";
import { chunkSize, jobRoot, mac, origin, paths, sha, ticket } from "./model";
import { candidate } from "./control";
import { headerHashOf, ZERO32 } from "../anchor/header";

let files: typeof import("./inventory");
let pkg: typeof import("./package");
let transport: typeof import("./transport");
let audit: string;
before(async () => {
  files = await import("./inventory");
  pkg = await import("./package");
  transport = await import("./transport");
  const { writeAudit } = await import("../audit");
  await writeAudit({ who: "synthetic", action: "staff.bootstrap" });
  audit = readFileSync(join(paths().original, files.auditFile), "utf8");
});

test("來源主機維運紀錄不遷移，同目錄的未知檔案或連結仍阻擋盤點", () => {
  const { src } = fixture();
  const log = join(src.original, "auto-redeploy");
  mkdirSync(log);
  writeFileSync(join(log, "build.log"), "local");
  writeFileSync(join(log, "lock"), "");
  const inventory = files.inspect(src.original, Date.now(), deployment);
  assert.ok(![...inventory.files.keys()].some((file) => file.includes("auto-redeploy")));
  symlinkSync(join(src.original, "store.json"), join(log, "app.log"));
  assert.throws(() => files.inspect(src.original, Date.now(), deployment), /INVALID_FILE/);
  const next = fixture().src.original;
  mkdirSync(join(next, "auto-redeploy"));
  writeFileSync(join(next, "auto-redeploy", "unexpected"), "important");
  assert.throws(() => files.inspect(next, Date.now(), deployment), /UNKNOWN_FILE/);
});

function fixture() {
  const src = folder();
  const dst = folder();
  const { source, target } = pair();
  const account = addr(70);
  const id = "a123456789abcdef";
  const dir = join(src.original, "kyc", account, id);
  const media = Buffer.alloc(chunkSize + 57, 0x37);
  const data = dataset();
  const c = {
    id,
    files: { front: "front.jpg", back: "back.jpg", face: "face.mp4" },
    hashes: { front: sha("front"), back: sha("back"), face: sha(media) },
  };
  data.kyc = { [account]: { cases: [c] } };
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(src.original, "audit"));
  writeFileSync(join(src.original, files.auditFile), audit);
  writeFileSync(join(src.original, "store.json"), JSON.stringify(data));
  writeFileSync(join(dir, "front.jpg"), "front");
  writeFileSync(join(dir, "back.jpg"), "back");
  writeFileSync(join(dir, "face.mp4"), media);
  writeFileSync(join(dir, "case.json"), JSON.stringify(c));
  const pull: import("./package").Pull = async (type, id) => pkg.readPart(src, source, type, id);
  return { src, dst, source, target, pull, dir, media };
}

test("目標占用報告不揭露人名與路徑，不修改原卷或略過空卷要求", () => {
  const { src } = fixture();
  const extra = join(src.original, "private-name");
  writeFileSync(extra, "sensitive");
  symlinkSync(extra, join(src.original, "other-private"));
  const report = files.targetContents(src.original);
  assert.equal(report.groups.staff, 1);
  assert.equal(report.areas.kyc, 1);
  assert.equal(report.areas.otherFiles, 1);
  assert.equal(report.areas.links, 1);
  assert.doesNotMatch(JSON.stringify(report), /private|sensitive|abc|0x/);
  assert.throws(() => files.requireEmpty(src.original), /TARGET_NOT_EMPTY/);
  assert.equal(readFileSync(extra, "utf8"), "sensitive");
});

test("先演練再移交，續傳重用驗過的分段，來源與目標的舊卷均保持不變", async () => {
  const { src, dst, source, target, pull, media } = fixture();
  const { digest, bundle } = await pkg.pack(src, source, "rehearsal", 2, "same", "source-session", deployment);
  assert.equal(bundle.summary.invalidated, 4);
  assert.equal(bundle.summary.files, 7);
  assert.equal(bundle.summary.audit, 1);
  assert.equal(bundle.files.find((f) => f.name.endsWith("face.mp4"))?.chunks.length, 2);
  assert.ok(!(await pull("manifest", digest)).includes("store.json"));
  let chunks = 0;
  const fetched = new Set<string>();
  await assert.rejects(
    pkg.restore(
      dst,
      target,
      "rehearsal",
      digest,
      async (type, id) => {
        if (type === "chunk") {
          if (++chunks === 4) throw new Error("interrupted");
          fetched.add(id);
        }
        return pull(type, id);
      },
      "same",
      "new-session",
    ),
    /interrupted/,
  );
  assert.deepEqual(readdirSync(join(dst.candidate, target.id)), []);
  const copy = await pkg.restore(
    dst,
    target,
    "rehearsal",
    digest,
    async (type, id) => {
      assert.ok(!fetched.has(id));
      return pull(type, id);
    },
    "same",
    "new-session",
  );
  assert.equal(copy.store.staff?.abc.active, true);
  assert.equal(copy.store.emailCodes?.sample.exp, 0);
  assert.deepEqual(copy.store.kycChallenges, {});
  assert.deepEqual(copy.store.staffInvites, {});
  assert.equal(copy.store.borgPairs?.a.status, "expired");
  assert.equal(copy.store.borgPairs?.a.codeHash, undefined);
  const face = bundle.files.find((f) => f.name.endsWith("face.mp4"))!;
  assert.deepEqual(readFileSync(join(copy.dir, face.name)), media);
  assert.ok(readFileSync(join(src.original, "store.json"), "utf8").includes("discard"));
  const final = await pkg.pack(src, source, "final", 7, "same", "source-session", deployment);
  await pkg.restore(
    dst,
    target,
    "final",
    final.digest,
    async (type, id) => {
      assert.ok(!face.chunks.includes(id));
      return pull(type, id);
    },
    "same",
    "new-session",
  );
  assert.equal(readFileSync(join(candidate(dst, target, "final"), ".snapshot"), "utf8"), final.digest);
  assert.ok(existsSync(join(copy.dir, "store.json")));
  assert.deepEqual(readdirSync(dst.original), []);
});

test("損壞的分段、變更密鑰、舊 session、過期作業和錯誤快照均無法發布", async () => {
  const { src, dst, source, target, pull } = fixture();
  const { digest } = await pkg.pack(src, source, "final", 2, "same", "session", deployment);
  await assert.rejects(pkg.restore(dst, target, "final", digest, pull, "different", "new"), /KEY_MISMATCH/);
  await assert.rejects(pkg.restore(dst, target, "final", digest, pull, "same", "session"), /KEY_MISMATCH/);
  await assert.rejects(pkg.restore(dst, target, "rehearsal", digest, pull, "same", "new"), /MANIFEST_MISMATCH/);
  await assert.rejects(
    pkg.restore(dst, target, "final", digest, async (t, id) => (t === "chunk" ? "broken" : pull(t, id)), "same", "new"),
    /INVALID_PACKAGE/,
  );
  await assert.rejects(
    pkg.restore(dst, target, "final", digest, pull, "same", "new", () => false),
    /STALE_REVISION/,
  );
  await assert.rejects(
    pkg.restore(dst, { ...target, expires: 1 }, "final", digest, pull, "same", "new"),
    /INVALID_PACKAGE/,
  );
  assert.ok(!existsSync(candidate(dst, target, "final")));
  assert.throws(() => pkg.readPart(src, source, "chunk", "../store.json"), /INVALID_DIGEST/);
  assert.ok(existsSync(join(jobRoot(src, source.id), "manifest", digest)));
});

test("即使清單能解密，也拒收路徑穿越、重複路徑、錯誤長度和降版", async () => {
  const { src, source, target } = fixture();
  const { bundle } = await pkg.pack(src, source, "final", 2, "same", "session", deployment);
  for (const name of [
    "../store.json",
    "/tmp/store.json",
    "kyc/../x",
    "store.json\u0000",
    "unknown.txt",
    "store.json",
  ]) {
    const b = structuredClone(bundle);
    b.files[0].name = name;
    const bytes = Buffer.from(JSON.stringify(b));
    const id = sha(bytes);
    const encrypted = await transport.seal(source, "manifest/" + id, bytes);
    await assert.rejects(pkg.manifest(target, id, encrypted, "final"), /INVALID_ENTRY|MANIFEST_MISMATCH/);
  }
  for (const b of [
    { ...bundle, schema: 0 },
    { ...bundle, summary: { ...bundle.summary, bytes: 4 } },
  ]) {
    const bytes = Buffer.from(JSON.stringify(b));
    const id = sha(bytes);
    await assert.rejects(
      pkg.manifest(target, id, await transport.seal(source, "manifest/" + id, bytes), "final"),
      /MANIFEST_MISMATCH/,
    );
  }
});

test("拒絕混入連結、未登記附件、稽核斷鏈、附件內容變更及已使用的目標", async () => {
  const f = fixture();
  files.requireEmpty(f.dst.original);
  assert.throws(() => files.requireEmpty(f.src.original), /TARGET_NOT_EMPTY/);
  symlinkSync(join(f.src.original, "store.json"), join(f.dir, "face.review.mp4"));
  assert.throws(() => files.inspect(f.src.original, 1, deployment), /LINK_FORBIDDEN/);
  const extra = fixture();
  writeFileSync(join(extra.dir, "face.webm"), "orphan");
  assert.throws(() => files.inspect(extra.src.original, 1, deployment), /UNREFERENCED_ATTACHMENT/);
  const broken = fixture();
  writeFileSync(join(broken.src.original, files.auditFile), audit.replace("synthetic", "wrong"));
  assert.throws(() => files.inspect(broken.src.original, 1, deployment), /AUDIT_MISMATCH/);
  const media = fixture();
  writeFileSync(join(media.dir, "back.jpg"), "forged");
  await assert.rejects(
    pkg.pack(media.src, media.source, "final", 2, "key", "session", deployment),
    /ATTACHMENT_MISMATCH/,
  );
});

test("Store 欄位、管理員、密鑰、案件、交易與存證序號都有明確的移交限制", () => {
  const raw = dataset();
  const base = {
    seqType: "test",
    seqId: 1,
    root: ZERO32,
    prevHeaderHash: ZERO32,
    meta: "0x",
    headerHash: headerHashOf("test", 1, ZERO32, ZERO32, "0x"),
  };
  assert.equal(files.transform({ ...raw, anchorOutbox: [base] }, 5).summary.pending, 1);
  for (const [patch, code] of [
    [{ future: {} }, /UNKNOWN_SCHEMA/],
    [{ staff: {} }, /NO_SOURCE_ADMIN/],
    [{ agents: { a: { operatorKey: "private" } } }, /OPERATOR_KEY_IN_STORE/],
    [{ anchorOutbox: [{ pendingTx: {} }] }, /PENDING_TRANSACTION/],
    [{ anchorOutbox: [{ ...base, seqId: 2 }] }, /ANCHOR_MISMATCH/],
    [{ borgSettings: { keys: { secret: { source: "sealed" } } } }, /SEALED_BORG_KEY/],
    [{ kyc: { a: { cases: [{ decidedBy: "prototype", status: "approved" }] } } }, /PROTOTYPE_KYC/],
  ] as const)
    assert.throws(() => files.transform({ ...raw, ...patch }, 5), code);
});

function oldChat() {
  const f = fixture();
  const storePath = join(f.src.original, "store.json");
  const from = addr(1);
  const to = addr(2);
  const id = ticket();
  const fromDevice = "0x" + "1".repeat(64);
  const envelopes = { [fromDevice]: { iv: "0x" + "34".repeat(12), ct: "0x" + "cd".repeat(64) } };
  const messages = [
    { id: ticket(), from, to, ts: 1, fromDevice, kind: "file", envelopes },
    { id: ticket(), from: "system", to, ts: 2, kind: "agent.intent", body: { item: "synthetic" } },
  ];
  const blob = Buffer.alloc(chunkSize + 16, 0x74);
  const item = { from, to, size: blob.length, createdAt: 1 };
  const store = { ...JSON.parse(readFileSync(storePath, "utf8")), chatBlobs: { [id]: item }, messages };
  const name = "chat-blobs/" + id + ".bin";
  const file = join(f.src.original, name);
  mkdirSync(join(f.src.original, "chat-blobs"));
  writeFileSync(file, blob);
  writeFileSync(storePath, JSON.stringify(store));
  return { ...f, storePath, store, id, file, name, blob, item, messages, envelopes, fromDevice };
}

test("DropHere 之前的訊息、系統通知與多分段附件密文原樣還原，件數與檔案摘要相符，回執不含內容", async () => {
  const { src, dst, source, target, pull, file, name, blob, store, id, fromDevice } = oldChat();
  const inv = files.inspect(src.original, Date.now(), deployment);
  assert.equal(inv.summary.legacyMessages, 2);
  assert.equal(inv.summary.legacyAttachments, 1);
  assert.equal(inv.summary.files, 8);
  assert.ok(!JSON.stringify(inv.summary).includes(id));
  for (const kind of ["rehearsal", "final"] as const) {
    const { digest, bundle } = await pkg.pack(src, source, kind, 2, "same", "old", deployment);
    const attachment = bundle.files.find((entry) => entry.name === name);
    assert.equal(attachment?.hash, sha(blob));
    assert.equal(attachment.size, blob.length);
    assert.equal(attachment.chunks.length, 2);
    const encrypted = await pull("manifest", digest);
    assert.ok(!encrypted.includes(id) && !encrypted.includes(fromDevice));
    const copy = await pkg.restore(dst, target, kind, digest, pull, "same", "new");
    assert.deepEqual(readFileSync(join(copy.dir, name)), blob);
    assert.deepEqual(copy.store.messages, store.messages);
    assert.deepEqual(copy.store.chatBlobs, store.chatBlobs);
    assert.equal(copy.bundle.summary.legacyAttachments, 1);
    assert.equal(copy.bundle.summary.legacyMessages, 2);
    assert.deepEqual(readFileSync(file), blob);
    assert.ok(!existsSync(join(dst.original, "chat-blobs")));
  }
});

test("舊附件索引和檔案逐一核對，拒絕缺檔、孤立檔、錯誤長度、巢狀路徑和連結", () => {
  const { src, file, blob, storePath, store } = oldChat();
  const run = () => files.inspect(src.original, Date.now(), deployment);
  writeFileSync(file, Buffer.from("short"));
  assert.throws(run, /CHAT_ATTACHMENT_SIZE/);
  unlinkSync(file);
  assert.throws(run, /CHAT_ATTACHMENT_MISSING/);
  symlinkSync(storePath, file);
  assert.throws(run, /LINK_FORBIDDEN/);
  unlinkSync(file);
  linkSync(join(src.original, "audit/audit.jsonl"), file);
  assert.throws(run, /INVALID_FILE/);
  unlinkSync(file);
  writeFileSync(file, blob);
  delete store.chatBlobs;
  writeFileSync(storePath, JSON.stringify(store));
  assert.throws(run, /CHAT_ATTACHMENT_ORPHAN/);
  unlinkSync(file);
  assert.equal(run().summary.legacyMessages, 2);
  mkdirSync(join(src.original, "chat-blobs", "nested"));
  assert.throws(run, /UNKNOWN_DIRECTORY/);
  const empty = fixture();
  mkdirSync(join(empty.src.original, "chat-blobs"));
  const plain = files.inspect(empty.src.original, Date.now(), deployment);
  assert.equal(plain.summary.legacyMessages, undefined);
  assert.equal(plain.summary.legacyAttachments, undefined);
});

test("舊聊天保留原有格式限制，拒絕未知類型、重複訊息和損壞的信封與附件索引", () => {
  const { store, id, messages, item, envelopes, fromDevice } = oldChat();
  const badMessage = (changes: object) => files.transform({ ...store, messages: [{ ...messages[0], ...changes }] }, 10);
  for (const changes of [
    { id: "x" },
    { to: "abc" },
    { kind: "unrecognized" },
    { body: "raw" },
    { envelopes: {} },
    { envelopes: { [fromDevice]: { ...envelopes[fromDevice], ct: "not-hex" } } },
    { envelopes: { invalid: envelopes[fromDevice] } },
  ])
    assert.throws(() => badMessage(changes), /CHAT_MESSAGE_INVALID/);
  assert.throws(() => files.transform({ ...store, messages: [messages[0], messages[0]] }, 10), /CHAT_MESSAGE_INVALID/);
  for (const changes of [
    { size: 0 },
    { size: 1.5 },
    { size: 10 * 1024 ** 2 + 65 },
    { createdAt: -1 },
    { from: "bad" },
  ]) {
    assert.throws(
      () => files.transform({ ...store, chatBlobs: { [id]: { ...item, ...changes } } }, 10),
      /CHAT_ATTACHMENT_INVALID/,
    );
  }
  assert.throws(() => files.transform({ ...store, chatBlobs: { bad: item } }, 10), /CHAT_ATTACHMENT_INVALID/);
  assert.throws(() => files.transform({ ...store, unexpected: {} }, 10), /UNKNOWN_SCHEMA/);
});

test("密文清單只接受原版 UUID 檔名和大小，不允許任意路徑、零長度或超限附件", async () => {
  const { src, source, target, name, id } = oldChat();
  assert.ok(files.permitted(name));
  for (const path of [
    "chat-blobs/../" + id + ".bin",
    name + ".tmp",
    name + "\\x",
    "chat-blobs/" + id + "/file.bin",
    "chat-blobs/x.bin",
    "chat-blobs/" + id + ".json",
  ]) {
    assert.equal(files.permitted(path), false);
  }
  const { bundle } = await pkg.pack(src, source, "rehearsal", 2, "same", "old", deployment);
  for (const size of [0, 10 * 1024 ** 2 + 65]) {
    const b = structuredClone(bundle);
    const file = b.files.find((entry) => entry.name === name)!;
    b.summary.bytes += size - file.size;
    file.size = size;
    file.chunks = Array.from({ length: Math.ceil(size / chunkSize) }, () => sha("synthetic"));
    const bytes = Buffer.from(JSON.stringify(b));
    const digest = sha(bytes);
    const sealed = await transport.seal(source, "manifest/" + digest, bytes);
    await assert.rejects(pkg.manifest(target, digest, sealed, "rehearsal"), /INVALID_ENTRY/);
  }
});

function oldOperators() {
  const f = oldChat();
  const id = ticket();
  const operatorKey = generatePrivateKey();
  const operator = privateKeyToAddress(operatorKey);
  const info = {
    owner: addr(22),
    name: "fixture",
    operator,
    salt: keccak256(toHex("agent|" + id)),
    channel: addr(23),
    createdAt: 1,
    log: [{ ts: 2, text: "test", tx: ZERO32 }],
  };
  const agent = { ...info, operatorKey };
  const record = { ...info, operatorKeyRef: origin + "#" + operator.toLowerCase() };
  const input = { ...f.store, agents: { [id]: agent } };
  const raw = JSON.stringify(input);
  writeFileSync(f.storePath, raw);
  const source = { ...f.source, rehearsalOnly: true as const };
  const target = { ...f.target, rehearsalOnly: true as const };
  return {
    ...f,
    source,
    target,
    ordinary: f.source,
    ordinaryTarget: f.target,
    id,
    input,
    raw,
    agent,
    record,
    operatorKey,
  };
}

test("僅限演練的快照逐筆核對原站付款代理，以公開參照還原且不傳輸私鑰", async () => {
  const { src, dst, source, target, pull, storePath, raw, id, record, operatorKey, ordinaryTarget } = oldOperators();
  const { storedKeyProof } = await import("./readiness");
  const inv = files.inspect(src.original, Date.now(), deployment, false, source);
  const proof = await storedKeyProof(source, inv.store);
  assert.equal(inv.summary.sourceOnlyOperators, 1);
  assert.deepEqual(inv.store.agents[id], record);
  assert.ok(!JSON.stringify(inv).includes(operatorKey.slice(2)));
  const { digest, bundle } = await pkg.pack(
    src,
    source,
    "rehearsal",
    2,
    "same",
    "old",
    deployment,
    Date.now(),
    undefined,
    proof,
  );
  assert.equal(bundle.storeKeys, proof);
  assert.equal(bundle.original, sha(JSON.stringify({ ...JSON.parse(raw), agents: { [id]: record } })));
  assert.notEqual(bundle.original, sha(raw));
  await assert.rejects(
    pkg.manifest(ordinaryTarget, digest, await pull("manifest", digest), "rehearsal"),
    /OPERATOR_REFERENCE_INVALID/,
  );
  assert.ok(!JSON.stringify(bundle).includes(operatorKey.slice(2)));
  assert.ok(!JSON.stringify(bundle.summary).includes(id));
  const item = bundle.files.find((entry) => entry.name === "store.json")!;
  for (const hash of item.chunks) {
    const clear = await transport.unseal(target, "chunk/" + hash, await pull("chunk", hash));
    assert.ok(!clear.includes(operatorKey.slice(2)));
  }
  const copy = await pkg.restore(dst, target, "rehearsal", digest, pull, "same", "new");
  const restored = readFileSync(join(copy.dir, "store.json"), "utf8");
  assert.deepEqual(JSON.parse(restored).agents, { [id]: record });
  assert.ok(!restored.includes(operatorKey.slice(2)));
  assert.equal(sha(readFileSync(storePath)), sha(raw));
  assert.equal(await storedKeyProof(target, copy.store), proof);
  assert.throws(() => files.inspect(copy.dir, bundle.at, undefined, true, ordinaryTarget), /OPERATOR_KEY_IN_STORE/);
  assert.throws(() => files.inspect(copy.dir, bundle.at, undefined, true), /OPERATOR_KEY_IN_STORE/);
  assert.equal(bundle.summary.legacyAttachments, 1);
  assert.equal(bundle.summary.legacyMessages, 2);
});

test("一般配對、最終快照、過期配對及跨站角色都不能使用原站私鑰或演練參照", async () => {
  const { src, source, target, ordinary, input, record, id } = oldOperators();
  assert.throws(() => files.transform(input, 5), /OPERATOR_KEY_IN_STORE/);
  assert.throws(() => files.transform(input, 5, { ...source, expires: 1 }), /OPERATOR_KEY_IN_STORE/);
  assert.throws(() => files.transform(input, 5, target), /OPERATOR_KEY_IN_STORE/);
  assert.throws(() => files.inspect(src.original, 5, deployment, false, target), /WRONG_ENVIRONMENT/);
  assert.throws(() => files.transform({ ...input, agents: { [id]: record } }, 5, ordinary), /OPERATOR_KEY_IN_STORE/);
  assert.throws(() => files.transform({ ...input, agents: { [id]: record } }, 5, source), /OPERATOR_RECORD_INVALID/);
  for (const kind of ["final", "rehearsal"] as const) {
    await assert.rejects(pkg.pack(src, ordinary, kind, 2, "same", "old", deployment), /OPERATOR_KEY_IN_STORE/);
  }
  await assert.rejects(pkg.pack(src, source, "final", 2, "same", "old", deployment), /REHEARSAL_ONLY/);
  await assert.rejects(pkg.manifest(target, sha("x"), "dummy", "final"), /REHEARSAL_ONLY/);
  assert.ok(!existsSync(jobRoot(src, source.id)));
});

test("不合法或重複的代理金鑰、地址、摘要、原始欄位及送驗設定在打包前被擋下", () => {
  const { source, target, input, id, agent, record, operatorKey } = oldOperators();
  const run = (value: object) => files.transform({ ...input, agents: { [id]: value } }, 10, source);
  for (const patch of [
    { operator: addr(24) },
    { operatorKey: ZERO32 },
    { operatorKey: "invalid" },
    { operatorKey: "" },
  ])
    assert.throws(() => run({ ...agent, ...patch }), /OPERATOR_KEY_MISMATCH/);
  for (const patch of [
    { salt: ZERO32 },
    { extra: operatorKey },
    { operatorKeyRef: record.operatorKeyRef },
    { log: [{ ts: 1, text: "ok", key: operatorKey }] },
    { owner: "a" },
    { channel: "unknown" },
  ])
    assert.throws(() => run({ ...agent, ...patch }), /OPERATOR_RECORD_INVALID/);
  const second = ticket();
  const duplicate = { ...agent, salt: keccak256(toHex("agent|" + second)) };
  assert.throws(
    () => files.transform({ ...input, agents: { [id]: agent, [second]: duplicate } }, 5, source),
    /OPERATOR_KEY_MISMATCH/,
  );
  assert.throws(() => run({ ...agent, name: operatorKey.slice(2).toUpperCase() }), /OPERATOR_KEY_REUSED/);
  assert.throws(() => files.transform({ ...input, otherSecret: operatorKey }, 5, source), /UNKNOWN_SCHEMA/);
  assert.throws(
    () => files.transform({ ...input, profiles: { nested: { name: operatorKey } } }, 5, source),
    /OPERATOR_KEY_REUSED/,
  );
  const bad = { ...record, operatorKeyRef: origin + "#" + addr(1) };
  assert.throws(() => files.transform({ ...input, agents: { [id]: bad } }, 5, target), /OPERATOR_REFERENCE_INVALID/);
  assert.throws(
    () =>
      files.transform({ ...input, agents: { [id]: record, [second]: { ...record, salt: duplicate.salt } } }, 5, target),
    /OPERATOR_REFERENCE_INVALID/,
  );
  const previous = process.env.PAYMASTER_SIGNER_KEY;
  try {
    process.env.PAYMASTER_SIGNER_KEY = operatorKey;
    assert.throws(() => run(agent), /OPERATOR_KEY_REUSED/);
  } finally {
    if (previous === undefined) delete process.env.PAYMASTER_SIGNER_KEY;
    else process.env.PAYMASTER_SIGNER_KEY = previous;
  }
});

test("預檢後更換代理身分或通道必須重驗，Borg 私鑰與未決交易的限制仍生效", async () => {
  const { src, source, storePath, input, id, agent } = oldOperators();
  const { storedKeyProof } = await import("./readiness");
  const proof = await storedKeyProof(source, files.inspect(src.original, Date.now(), deployment, false, source).store);
  const key = generatePrivateKey();
  for (const patch of [
    { channel: addr(25) },
    { owner: addr(26) },
    { operatorKey: key, operator: privateKeyToAddress(key) },
  ]) {
    writeFileSync(storePath, JSON.stringify({ ...input, agents: { [id]: { ...agent, ...patch } } }));
    await assert.rejects(
      pkg.pack(src, source, "rehearsal", 2, "same", "old", deployment, Date.now(), undefined, proof),
      /PREFLIGHT_CHANGED/,
    );
  }
  await assert.rejects(pkg.pack(src, source, "rehearsal", 2, "same", "old", deployment), /PREFLIGHT_CHANGED/);
  assert.ok(!existsSync(jobRoot(src, source.id)));
  assert.throws(
    () => files.transform({ ...input, borgSettings: { keys: { secret: { source: "sealed" } } } }, 5, source),
    /SEALED_BORG_KEY/,
  );
  assert.throws(
    () => files.transform({ ...input, anchorOutbox: [{ pendingTx: {} }] }, 5, source),
    /PENDING_TRANSACTION/,
  );
});

function sealFixture(key: Hex) {
  const iv = randomBytes(12);
  const data = process.env.CAFECA_RECORD_SECRET || process.env.SESSION_SECRET;
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(sha(data + ":borg-key-seal"), "hex"), iv);
  const bytes = Buffer.concat([cipher.update(key, "utf8"), cipher.final()]);
  return {
    source: "sealed" as const,
    createdAt: 1,
    createdBy: "synthetic",
    sealed: Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString("base64url"),
  };
}

async function borgFixture() {
  const f = oldOperators();
  const { predictOwner } = await import("../borg/owner");
  const { rootKeyIdOf } = await import("../passkey-auth/identities");
  const factory = addr(31),
    protocol = addr(0xb046);
  const secret = generatePrivateKey(),
    issuer = generatePrivateKey(),
    relayer = generatePrivateKey();
  const keys = {
    secret: sealFixture(secret),
    issuer: { ...sealFixture(issuer), address: privateKeyToAddress(issuer) },
    relayer: { ...sealFixture(relayer), address: privateKeyToAddress(relayer) },
  };
  function ownerOf(account: Hex) {
    const { key } = member();
    const qx = key.qx as Hex,
      qy = key.qy as Hex,
      rpIdHash = keccak256(toHex("test"));
    const salt = ("0x" + mac(secret, "cafeca-borg-owner-salt|" + account)) as Hex;
    return {
      account,
      salt,
      qx,
      qy,
      rpIdHash,
      keyId: rootKeyIdOf(qx, qy),
      owner: predictOwner(factory, protocol, salt, qx, qy, rpIdHash),
      factory,
      chainId: 28222,
      createdAt: 1,
    };
  }
  const owner = ownerOf(addr(71)),
    other = ownerOf(addr(72));
  const borgOwners = { [owner.account]: owner, [other.account]: other };
  const settings = { keys, ownerFactory: factory };
  const store = { ...f.input, borgSettings: settings, borgOwners };
  const raw = JSON.stringify(store);
  writeFileSync(f.storePath, raw);
  const secrets = [
    secret.slice(2),
    issuer.slice(2),
    relayer.slice(2),
    f.operatorKey.slice(2),
    ...Object.values(keys).map((k) => k.sealed),
  ];
  const refs = {
    secret: origin + "#borg-owner-salt",
    issuer: origin + "#" + keys.issuer.address.toLowerCase(),
    relayer: origin + "#" + keys.relayer.address.toLowerCase(),
  };
  return { ...f, raw, store, settings, keys, secrets, refs, owner, other, issuer, protocol };
}

test("BORG 三把原站金鑰及密文不進入摘要或快照。目標可重算兩份合約，且不必持有原站資料密鑰", async () => {
  const { src, dst, source, target, pull, storePath, raw, refs, secrets, ordinaryTarget, store, protocol, record, id } =
    await borgFixture();
  const { storedKeyProof, checkReferences } = await import("./readiness");
  const inv = files.inspect(src.original, Date.now(), deployment, false, source);
  const proof = await storedKeyProof(source, inv.store);
  const clean = (value: string) => assert.ok(!secrets.some((v) => value.includes(v)));
  clean(JSON.stringify(inv));
  assert.equal(inv.summary.sourceOnlyBorgKeys, 3);
  assert.equal(inv.summary.verifiedBorgOwners, 2);
  assert.equal(inv.summary.sourceOnlyOperators, 1);
  assert.deepEqual(inv.store.borgSettings, {
    ownerFactory: store.borgSettings.ownerFactory,
    chainId: 28222,
    protocol,
    sourceKeyRefs: refs,
  });
  assert.equal(
    inv.originalDigest,
    sha(JSON.stringify({ ...store, agents: { [id]: record }, borgSettings: inv.store.borgSettings })),
  );
  checkReferences(inv.store, deployment);
  const { digest, bundle } = await pkg.pack(
    src,
    source,
    "rehearsal",
    2,
    "same",
    "old",
    deployment,
    Date.now(),
    undefined,
    proof,
  );
  clean(JSON.stringify(bundle));
  assert.ok(!JSON.stringify(bundle).includes(refs.issuer));
  const entry = bundle.files.find((f) => f.name === "store.json")!;
  const chunks = await Promise.all(
    entry.chunks.map(async (hash) => transport.unseal(target, "chunk/" + hash, await pull("chunk", hash))),
  );
  clean(Buffer.concat(chunks).toString());
  await assert.rejects(
    pkg.manifest(ordinaryTarget, digest, await pull("manifest", digest), "rehearsal"),
    /OPERATOR_REFERENCE_INVALID|BORG_REFERENCE_INVALID/,
  );
  const previous = process.env.CAFECA_RECORD_SECRET;
  try {
    process.env.CAFECA_RECORD_SECRET = ticket();
    const restored = await pkg.restore(dst, target, "rehearsal", digest, pull, "same", "new");
    clean(readFileSync(join(restored.dir, "store.json"), "utf8"));
    assert.deepEqual(restored.store.borgSettings?.sourceKeyRefs, refs);
    assert.ok(!restored.store.borgSettings?.keys);
    assert.equal(await storedKeyProof(target, restored.store), proof);
    checkReferences(restored.store, deployment);
    assert.equal(sha(readFileSync(storePath)), sha(raw));
  } finally {
    if (previous === undefined) delete process.env.CAFECA_RECORD_SECRET;
    else process.env.CAFECA_RECORD_SECRET = previous;
  }
});

test("拒絕損壞、對調、混合、重複或被環境設定覆蓋的 BORG 金鑰，不洩露輸入", async () => {
  const { source, settings, keys, store, issuer } = await borgFixture();
  const run = (changes: object) =>
    files.transform({ ...store, borgSettings: { ...settings, keys: { ...keys, ...changes } } }, 5, source);
  for (const patch of [
    { issuer: { ...keys.issuer, address: addr(42) } },
    { relayer: { ...keys.relayer, sealed: keys.issuer.sealed } },
    { issuer: { ...keys.issuer, sealed: "broken" } },
    {
      secret: {
        ...keys.secret,
        sealed: (keys.secret.sealed.startsWith("A") ? "B" : "A") + keys.secret.sealed.slice(1),
      },
    },
    { relayer: { source: "hsm", label: "test" } },
    { issuer: { ...keys.issuer, secret: issuer } },
  ])
    assert.throws(() => run(patch), /BORG_KEY_MISMATCH|BORG_KEY_REUSED/);
  assert.throws(() => run({ unexpected: keys.secret }), /SEALED_BORG_KEY/);
  assert.throws(
    () => files.transform({ ...store, handles: { duplicate: keys.issuer.sealed } }, 5, source),
    /BORG_KEY_REUSED/,
  );
  assert.throws(
    () => files.transform({ ...store, profiles: { duplicate: issuer.toUpperCase() } }, 5, source),
    /BORG_KEY_REUSED/,
  );
  for (const [name, value, expected] of [
    ["BORG_SECRET", ticket(), /BORG_KEY_CONFLICT/],
    ["BORG_RELAYER_KEY", issuer, /BORG_KEY_CONFLICT/],
    ["BORG_ISSUER_KEY", issuer, /BORG_KEY_CONFLICT/],
    ["ANCHOR_PRIVATE_KEY", issuer, /BORG_KEY_REUSED/],
    ["CAFECA_MODE", "production", /SEALED_BORG_KEY/],
    ["CAFECA_RECORD_SECRET", ticket(), /BORG_KEY_MISMATCH/],
  ] as const) {
    const previous = process.env[name];
    try {
      process.env[name] = value;
      assert.throws(() => run({}), expected);
    } finally {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    }
  }
});

test("原站核對推導金鑰，兩端重算主人合約。拒絕漏件、錯誤 salt、Passkey 或工廠", async () => {
  const { source, target, store, owner, other, keys } = await borgFixture();
  assert.throws(() => files.transform({ ...store, borgOwners: {} }, 5, source), /BORG_OWNER_MISMATCH/);
  const changed = {
    ...store,
    borgSettings: { ...store.borgSettings, keys: { ...keys, secret: sealFixture(generatePrivateKey()) } },
  };
  assert.throws(() => files.transform(changed, 5, source), /BORG_OWNER_MISMATCH/);
  const projected = files.transform(store, 5, source).store;
  for (const patch of [
    { account: other.account },
    { owner: other.owner },
    { salt: ZERO32 },
    { factory: addr(50) },
    { chainId: 1 },
    { qx: ZERO32 },
    { rpIdHash: ZERO32 },
    { keyId: ZERO32 },
  ]) {
    const borgOwners = { ...store.borgOwners, [owner.account]: { ...owner, ...patch } };
    assert.throws(() => files.transform({ ...store, borgOwners }, 5, source), /BORG_OWNER_MISMATCH/);
    assert.throws(() => files.transform({ ...projected, borgOwners }, 5, target), /BORG_OWNER_MISMATCH/);
  }
});

test("原站不得輸入 BORG 參照，目標不得解封。一般配對、過期、離線或正式移交均維持阻擋", async () => {
  const { src, source, target, ordinary, ordinaryTarget, store, keys, refs } = await borgFixture();
  const input = { ...store, agents: {} };
  const projected = files.transform(input, 5, source).store;
  for (const p of [undefined, ordinary, ordinaryTarget, { ...source, expires: 1 }]) {
    assert.throws(() => files.transform(input, 5, p), /SEALED_BORG_KEY/);
    assert.throws(() => files.transform(projected, 5, p), /SEALED_BORG_KEY/);
  }
  assert.throws(() => files.transform(input, 5, target), /SEALED_BORG_KEY/);
  assert.throws(() => files.transform(projected, 5, source), /SEALED_BORG_KEY/);
  const candidate = (changes: object) =>
    files.transform({ ...projected, borgSettings: { ...projected.borgSettings, ...changes } }, 5, target);
  assert.throws(() => candidate({ keys }), /SEALED_BORG_KEY/);
  for (const patch of [
    { issuer: refs.relayer },
    { secret: refs.issuer },
    { relayer: "https://invalid.example/" },
    { issuer: keys.issuer.sealed },
    { extra: 1 },
  ])
    assert.throws(() => candidate({ sourceKeyRefs: { ...refs, ...patch } }), /BORG_REFERENCE_INVALID/);
  await assert.rejects(pkg.pack(src, source, "final", 2, "same", "old", deployment), /REHEARSAL_ONLY/);
  await assert.rejects(pkg.pack(src, source, "rehearsal", 2, "same", "old", deployment), /PREFLIGHT_CHANGED/);
});

test("BORG 公開參照和主人合約綁定預檢，換鑰或移除主人後不能沿用原核准", async () => {
  const { src, source, target, store, storePath, settings, keys, other, refs } = await borgFixture();
  const { storedKeyProof } = await import("./readiness");
  const input = { ...store, agents: {} };
  const projected = files.transform(input, 5, source).store;
  const proof = await storedKeyProof(source, projected);
  const key = generatePrivateKey();
  const updated = {
    ...settings,
    keys: { ...keys, issuer: { ...sealFixture(key), address: privateKeyToAddress(key) } },
  };
  for (const patch of [{ borgSettings: updated }, { borgOwners: { [other.account]: other } }]) {
    writeFileSync(storePath, JSON.stringify({ ...input, ...patch }));
    await assert.rejects(
      pkg.pack(src, source, "rehearsal", 2, "same", "old", deployment, Date.now(), undefined, proof),
      /PREFLIGHT_CHANGED/,
    );
  }
  const incoming = {
    ...projected,
    borgSettings: { ...projected.borgSettings, sourceKeyRefs: { ...refs, issuer: origin + "#" + addr(51) } },
  };
  assert.notEqual(await storedKeyProof(target, files.transform(incoming, 5, target).store), proof);
  assert.ok(!existsSync(jobRoot(src, source.id)));
});

test("原站保管時，預檢和還原都拒絕夾帶 BORG 服務金鑰，保留公開工廠與其他服務欄位", async () => {
  const { rehearsalMaterial } = await import("./continuity");
  const { checkReferences } = await import("./readiness");
  const { source, store, settings } = await borgFixture();
  const e = {
    NODE_ENV: "test" as const,
    BORG_OWNER_FACTORY: settings.ownerFactory,
    BORG_SECRET: "",
    BORG_RELAYER_KEY: "",
    BORG_ISSUER_KEY: "",
    SESSION_SECRET: ticket(),
  };
  const service = rehearsalMaterial(e, true);
  assert.deepEqual(service, { BORG_OWNER_FACTORY: settings.ownerFactory, CAFECA_RECORD_SECRET: e.SESSION_SECRET });
  const projected = files.transform(store, 5, source).store;
  checkReferences(projected, deployment, undefined, service);
  for (const role of ["BORG_SECRET", "BORG_RELAYER_KEY", "BORG_ISSUER_KEY"] as const) {
    const key = generatePrivateKey();
    assert.throws(() => rehearsalMaterial({ ...e, [role]: key }, true), /BORG_KEY_CONFLICT/);
    assert.throws(
      () => checkReferences(projected, deployment, undefined, { ...service, [role]: key }),
      /BORG_KEY_CONFLICT/,
    );
    assert.ok(rehearsalMaterial({ ...e, [role]: key })[role] === key);
  }
});

test("只接受限本次演練的三把 BORG 參照和正確主人件數，拒絕清單不符或不完整", async () => {
  const { src, dst, source, target, ordinaryTarget, store, storePath, pull } = await borgFixture();
  const { storedKeyProof } = await import("./readiness");
  writeFileSync(storePath, JSON.stringify({ ...store, agents: {} }));
  const inv = files.inspect(src.original, Date.now(), deployment, false, source);
  const proof = await storedKeyProof(source, inv.store);
  const { bundle, digest } = await pkg.pack(
    src,
    source,
    "rehearsal",
    2,
    "same",
    "old",
    deployment,
    Date.now(),
    undefined,
    proof,
  );
  await assert.rejects(
    pkg.manifest(ordinaryTarget, digest, await pull("manifest", digest), "rehearsal"),
    /BORG_REFERENCE_INVALID/,
  );
  for (const delta of [
    { sourceOnlyBorgKeys: 1 },
    { sourceOnlyBorgKeys: undefined },
    { verifiedBorgOwners: 0 },
    { verifiedBorgOwners: undefined },
    { verifiedBorgOwners: 3 },
  ]) {
    const bytes = Buffer.from(JSON.stringify({ ...bundle, summary: { ...bundle.summary, ...delta } }));
    const hash = sha(bytes);
    const text = await transport.seal(source, "manifest/" + hash, bytes);
    await assert.rejects(
      pkg.restore(
        dst,
        target,
        "rehearsal",
        hash,
        async (type, id) => (type === "manifest" ? text : pull(type, id)),
        "same",
        "new",
      ),
      delta.verifiedBorgOwners === 3 ? /INVENTORY_MISMATCH/ : /BORG_REFERENCE_INVALID/,
    );
    assert.ok(!existsSync(candidate(dst, target, "rehearsal")));
  }
});

test("獨立換鑰驗收也只保留付款及 BORG 公開參照，核對來源與重算原地址", async () => {
  const { store, refs, secrets, record, id } = await borgFixture();
  const { initialize } = await import("../federation/vault");
  const { rotateIdentityData, rotationPacket, verifyRotationPacket, temporaryKeys } = await import("./identity-rotation");
  const vault = randomBytes(32);
  const prev = process.env.CAFECA_IDENTITY_VAULT_KEY;
  try {
    process.env.CAFECA_IDENTITY_VAULT_KEY = vault.toString("hex");
    const session = process.env.SESSION_SECRET!;
    const source = { vault, session, record: process.env.CAFECA_RECORD_SECRET || session };
    const target = temporaryKeys();
    await initialize(store, "private", null);
    const raw = JSON.stringify(store);
    const result = await rotateIdentityData(store, { source, target, documents: [], origins: [], legacy: null });
    const packet = rotationPacket(store, result.projection, target);
    const isolated = verifyRotationPacket(store, packet, target);
    assert.deepEqual(isolated.borgSettings?.sourceKeyRefs, refs);
    assert.deepEqual(isolated.agents, { [id]: record });
    assert.deepEqual(isolated.borgOwners, store.borgOwners);
    assert.equal(JSON.stringify(store), raw);
    for (const item of [packet, JSON.stringify(result), JSON.stringify(isolated)]) {
      assert.ok(secrets.every((secret) => !item.includes(secret)));
    }
    const changed = structuredClone(store);
    changed.borgOwners[addr(71)].salt = ZERO32;
    const invalid = rotationPacket(changed, result.projection, target);
    assert.throws(() => verifyRotationPacket(changed, invalid, target), /BORG_OWNER_MISMATCH/);
  } finally {
    if (prev === undefined) delete process.env.CAFECA_IDENTITY_VAULT_KEY;
    else process.env.CAFECA_IDENTITY_VAULT_KEY = prev;
  }
});
