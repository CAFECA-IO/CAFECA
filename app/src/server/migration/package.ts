import "server-only";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statfsSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Deployment } from "@/lib/config";
import { atomic, candidate, checkSlot, directory, regular } from "./control";
import { jobRoot } from "./model";
import { contractFile, inspect, permitted } from "./inventory";
import { chatFileId, validChatSize } from "./legacy-chat";
import {
  check,
  chunkSize,
  maxBytes,
  maxFiles,
  origin,
  project,
  schema,
  sha,
  ticket,
  volume,
  type Kind,
  type Pair,
  type Paths,
  type Summary,
} from "./model";
import { seal, unseal } from "./transport";
import { storedKeyProof } from "./readiness";

export const manifestSize = 16 * 1024 ** 2;
export const encryptedLimit = (size: number) => 2 * size + 512;
type Entry = { name: string; size: number; hash: string; chunks: string[] };
export type Bundle = {
  schema: number;
  id: string;
  site: string;
  project: string;
  volume: string;
  snapshot: string;
  revision: number;
  at: number;
  kind: Kind;
  files: Entry[];
  summary: Summary;
  auditHead: string;
  keys: string;
  storeKeys: string;
  session: string;
  original: string;
};
export type Pull = (kind: "manifest" | "chunk", digest: string) => Promise<string>;
const hashPattern = /^[a-f0-9]{64}$/;
const partPath = (root: string, type: "manifest" | "chunk", hash: string) => {
  check(hashPattern.test(hash), "INVALID_DIGEST", 400);
  return join(root, type, hash);
};
export function readPart(dir: Paths, p: Pair, type: "manifest" | "chunk", hash: string) {
  const file = partPath(jobRoot(dir, p.id), type, hash);
  check(
    regular(file) && lstatSync(file).size <= encryptedLimit(type === "manifest" ? manifestSize : chunkSize),
    "PART_MISSING",
  );
  return readFileSync(file, "utf8");
}
export function diskSpace(path: string) {
  const disk = statfsSync(path);
  return disk.bavail * disk.bsize;
}

async function part(root: string, p: Pair, type: "manifest" | "chunk", data: Uint8Array) {
  const digest = sha(data);
  const output = partPath(root, type, digest);
  const purpose = type + "/" + digest;
  if (regular(output)) {
    const bytes = await unseal(p, purpose, readFileSync(output, "utf8"), data.length);
    check(sha(bytes) === digest, "PART_CONFLICT", 409);
  } else atomic(output, await seal(p, purpose, data));
  return digest;
}

async function* chunks(file: string, value?: string) {
  if (value !== undefined) {
    const bytes = Buffer.from(value);
    for (let i = 0; i < bytes.length; i += chunkSize) yield bytes.subarray(i, i + chunkSize);
    return;
  }
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    for (;;) {
      const buf = Buffer.alloc(chunkSize);
      const n = readSync(fd, buf, 0, chunkSize, null);
      if (!n) break;
      yield buf.subarray(0, n);
    }
  } finally {
    closeSync(fd);
  }
}

// Info: (20261221 - Luphia) 每份清單指定有序的分段摘要。只有同一個單次配對才可在演練與最終快照之間重用已驗證的密文。
export async function pack(
  dir: Paths,
  p: Pair,
  kind: Kind,
  revision: number,
  keys: string,
  session: string,
  fallback?: Deployment,
  at = Date.now(),
  active = () => true,
  expectedStoreKeys?: string,
) {
  check(p.side === "source" && p.expires > at, "INVALID_SOURCE");
  check(!p.rehearsalOnly || kind === "rehearsal", "REHEARSAL_ONLY", 403);
  const inv = inspect(dir.original, at, fallback, false, p);
  const storeKeys = await storedKeyProof(p, inv.store);
  if (expectedStoreKeys !== undefined || inv.summary.sourceOnlyOperators || inv.summary.sourceOnlyBorgKeys) {
    check(expectedStoreKeys === storeKeys, "PREFLIGHT_CHANGED", 409);
  }
  const root = jobRoot(dir, p.id);
  directory(root);
  check(diskSpace(root) >= inv.summary.bytes * 1.5, "SPACE_INSUFFICIENT");
  const files: Entry[] = [];
  const summary = { ...inv.summary, bytes: 0 };
  const bundle: Bundle = {
    schema,
    id: p.id,
    site: origin,
    project,
    volume,
    revision,
    at,
    snapshot: ticket(),
    kind,
    files,
    summary,
    auditHead: inv.proof.head,
    session,
    keys,
    storeKeys,
    original: inv.originalDigest,
  };
  for (const [name, expected] of [...inv.files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const value = name === contractFile ? inv.settings : name === "store.json" ? JSON.stringify(inv.store) : undefined;
    const entry: Entry = { name, size: 0, hash: "", chunks: [] };
    const hash = createHash("sha256");
    for await (const bytes of chunks(join(dir.original, name), value)) {
      check(p.expires > Date.now(), "PAIR_EXPIRED");
      check(active(), "STALE_REVISION", 409);
      summary.bytes += bytes.length;
      check(summary.bytes <= maxBytes, "SIZE_LIMIT");
      entry.size += bytes.length;
      hash.update(bytes);
      entry.chunks.push(await part(root, p, "chunk", bytes));
    }
    entry.hash = hash.digest("hex");
    if (expected) check(expected === entry.hash, "ATTACHMENT_MISMATCH");
    const chatId = chatFileId(name);
    if (chatId) check(inv.store.chatBlobs?.[chatId]?.size === entry.size, "CHAT_ATTACHMENT_SIZE");
    files.push(entry);
  }
  const data = Buffer.from(JSON.stringify(bundle));
  check(data.length <= manifestSize, "MANIFEST_TOO_LARGE");
  return { digest: await part(root, p, "manifest", data), bundle };
}

export async function manifest(p: Pair, digest: string, encrypted: string, kind: Kind) {
  check(!p.rehearsalOnly || kind === "rehearsal", "REHEARSAL_ONLY", 403);
  check(hashPattern.test(digest), "INVALID_DIGEST");
  const data = await unseal(p, "manifest/" + digest, encrypted, manifestSize);
  check(sha(data) === digest, "MANIFEST_MISMATCH");
  const m = JSON.parse(data.toString("utf8")) as Bundle;
  const operators = m.summary?.sourceOnlyOperators;
  check(
    operators === undefined ||
      (p.rehearsalOnly && kind === "rehearsal" && Number.isSafeInteger(operators) && operators > 0),
    "OPERATOR_REFERENCE_INVALID",
  );
  const borg = m.summary?.sourceOnlyBorgKeys;
  const owners = m.summary?.verifiedBorgOwners;
  check(
    (borg === undefined && owners === undefined) ||
      (p.rehearsalOnly &&
        kind === "rehearsal" &&
        borg === 3 &&
        owners !== undefined &&
        Number.isSafeInteger(owners) &&
        owners > 0),
    "BORG_REFERENCE_INVALID",
  );
  check(
    m.schema === schema &&
      m.project === project &&
      m.volume === volume &&
      m.site === origin &&
      m.id === p.id &&
      m.kind === kind &&
      Number.isSafeInteger(m.at) &&
      m.at <= Date.now() + 60_000 &&
      m.at < p.expires &&
      Date.now() < p.expires &&
      Number.isSafeInteger(m.revision) &&
      m.revision > 0 &&
      hashPattern.test(m.original) &&
      hashPattern.test(m.storeKeys) &&
      Array.isArray(m.files) &&
      m.files.length === m.summary.files &&
      m.files.length <= maxFiles,
    "MANIFEST_MISMATCH",
  );
  const names = new Set<string>();
  let expected = 0;
  for (const entry of m.files) {
    check(
      typeof entry.name === "string" &&
        permitted(entry.name) &&
        !names.has(entry.name) &&
        Number.isSafeInteger(entry.size) &&
        entry.size >= 0 &&
        (!chatFileId(entry.name) || validChatSize(entry.size)) &&
        hashPattern.test(entry.hash) &&
        Array.isArray(entry.chunks) &&
        entry.chunks.length === Math.ceil(entry.size / chunkSize) &&
        entry.chunks.every((id) => hashPattern.test(id)),
      "INVALID_ENTRY",
    );
    names.add(entry.name);
    expected += entry.size;
    check(expected <= maxBytes, "SIZE_LIMIT");
  }
  check(names.has(contractFile) && names.has("store.json") && m.summary.bytes === expected, "MANIFEST_MISMATCH");
  return m;
}

function ensureChild(root: string, name: string) {
  let parent = root;
  for (const segment of name.split("/").slice(0, -1)) {
    parent = join(parent, segment);
    if (!lstatSync(parent, { throwIfNoEntry: false })) mkdirSync(parent, { mode: 0o700 });
    check(lstatSync(parent).isDirectory(), "LINK_FORBIDDEN");
  }
  return join(root, name);
}

export async function restore(
  dir: Paths,
  p: Pair,
  kind: Kind,
  digest: string,
  get: Pull,
  keys: string,
  session: string,
  active = () => true,
) {
  check(p.side === "target", "WRONG_ENVIRONMENT");
  const root = jobRoot(dir, p.id);
  const encrypted = await get("manifest", digest);
  const m = await manifest(p, digest, encrypted, kind);
  check(m.keys === keys && m.session !== session, "KEY_MISMATCH");
  directory(dir.candidate);
  directory(root);
  const dest = candidate(dir, p, kind);
  const parent = dirname(dest);
  checkSlot(dir, p);
  directory(parent);
  const cache = join(root, "cache");
  directory(cache);
  check(
    diskSpace(dir.candidate) > m.summary.bytes * 1.2 && diskSpace(root) > m.summary.bytes * 1.5,
    "SPACE_INSUFFICIENT",
  );
  const temp = join(parent, "." + kind + "-" + ticket());
  mkdirSync(temp, { mode: 0o700 });
  try {
    return await unpack();
  } finally {
    // Info: (20261221 - Luphia) 只清除此輪自行建立的未發布明文，保留已核對的加密快取供續傳。
    if (lstatSync(temp, { throwIfNoEntry: false })?.isDirectory()) rmSync(temp, { recursive: true });
  }
  async function unpack() {
    for (const entry of m.files) {
      const output = ensureChild(temp, entry.name);
      const fd = openSync(output, "wx", 0o600);
      let size = 0;
      const hash = createHash("sha256");
      try {
        for (const id of entry.chunks) {
          check(p.expires > Date.now(), "PAIR_EXPIRED");
          check(active(), "STALE_REVISION", 409);
          const file = join(cache, id);
          const cached = regular(file);
          const text = cached ? readFileSync(file, "utf8") : await get("chunk", id);
          const bytes = await unseal(p, "chunk/" + id, text, chunkSize);
          check(sha(bytes) === id && bytes.length === Math.min(chunkSize, entry.size - size), "CHUNK_MISMATCH");
          if (!cached) atomic(file, text);
          hash.update(bytes);
          let written = 0;
          while (written < bytes.length) {
            const n = writeSync(fd, bytes, written, bytes.length - written);
            check(n > 0, "WRITE_FAILED");
            written += n;
          }
          size += bytes.length;
        }
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      check(size === entry.size && hash.digest("hex") === entry.hash, "FILE_MISMATCH");
    }
    const inventory = inspect(temp, m.at, undefined, true, p);
    check(m.storeKeys === (await storedKeyProof(p, inventory.store)), "KEY_MISMATCH");
    check(
      inventory.proof.head === m.auditHead &&
        inventory.summary.files === m.summary.files &&
        sha(JSON.stringify({ ...inventory.summary, invalidated: m.summary.invalidated })) ===
          sha(JSON.stringify(m.summary)),
      "INVENTORY_MISMATCH",
    );
    // Info: (20261221 - Luphia) 只發布完整目錄。重試前一輪的候選卷保留供對帳，絕不就地合併或覆寫正在營運的資料。
    check(active(), "STALE_REVISION", 409);
    atomic(join(temp, ".snapshot"), digest);
    if (lstatSync(dest, { throwIfNoEntry: false })) {
      check(lstatSync(dest).isDirectory() && regular(join(dest, ".snapshot")), "TARGET_NOT_EMPTY", 409);
      renameSync(dest, join(parent, ".prior-" + ticket()));
    }
    renameSync(temp, dest);
    atomic(partPath(root, "manifest", digest), encrypted);
    return { dir: dest, bundle: m, deployment: inventory.deployment, store: inventory.store };
  }
}
