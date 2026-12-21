import { before, test } from "node:test";
import assert from "node:assert/strict";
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
import { addr } from "@/test/sandbox";
import { dataset, deployment, folder, pair } from "@/test/migration";
import { chunkSize, jobRoot, paths, sha, ticket } from "./model";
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
