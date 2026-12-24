import "server-only";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { p256 } from "@noble/curves/p256";
import type { Hex } from "viem";
import { contractKeys, parseDeployment } from "@/lib/deployment";
import type { Deployment } from "@/lib/config";
import { verifyEntries, type AuditEntry } from "../audit";
import { historyRootOf, verifyHistory, ZERO32 } from "../anchor/header";
import { BORG_NODE } from "../borg-node";
import { rootKeyIdOf } from "../passkey-auth/identities";
import type { DirectoryKey, IdentityKey, Store } from "../store";
import { regular } from "./control";
import { prepareBorgReferences } from "./borg-references";
import { chatDirectory, chatFileId, checkChatFiles, validateLegacyChat } from "./legacy-chat";
import { prepareOperators } from "./legacy-operators";
import { check, maxBytes, maxFiles, sha, type Pair, type Summary } from "./model";

// Info: (20261221 - Luphia) Store 新增欄位時，型別檢查強制決定移交策略。從未知版本讀到額外欄位時禁止靜默捨棄。
const fields = {
  federation: "map",
  federationGrants: "expire",
  handles: "map",
  profiles: "map",
  retiredHandles: "map",
  handleFees: "map",
  agents: "map",
  visa: "list",
  visaChannels: "map",
  kyc: "map",
  kycChallenges: "expire",
  cardOrders: "map",
  pairings: "expire",
  tickets: "map",
  entities: "map",
  moeacaChallenges: "expire",
  messages: "list",
  chatBlobs: "map",
  dropHere: "map",
  dropHereRooms: "map",
  identitySync: "map",
  relyingParties: "map",
  disclosures: "map",
  termsConsents: "map",
  termsNotices: "map",
  auditAnchors: "list",
  keyDirectory: "map",
  identities: "map",
  identityKeys: "map",
  usedKeyChanges: "map",
  privateDevices: "map",
  privateRooms: "map",
  documents: "map",
  mandates: "map",
  corporateChecks: "expire",
  webSessions: "expire",
  usedLoginProofs: "expire",
  actionChallenges: "expire",
  accessVersions: "map",
  lostCredentials: "map",
  securityEvents: "map",
  keyDirectoryKeyring: "text",
  keyDirectoryDeployment: "text",
  keyDirectorySync: "map",
  anchorOutbox: "list",
  anchorRecords: "list",
  anchorCheckpoints: "list",
  reattestRuns: "map",
  accountActivity: "map",
  accountDeletions: "map",
  emails: "map",
  emailCodes: "expire",
  reservedHandles: "map",
  accountDeletionLog: "map",
  staff: "map",
  staffInvites: "expire",
  aiAgents: "map",
  aiAgentConnections: "map",
  aiAgentNotices: "map",
  aiAgentMessages: "map",
  aiAgentMsgSeq: "map",
  chatInvites: "map",
  chatContacts: "map",
  chatBlocks: "map",
  systemNotices: "map",
  aiAgentGrants: "expire",
  aiAgentReports: "list",
  borgOwners: "map",
  borgDrones: "map",
  borgRelays: "list",
  borgPairs: "map",
  borgPairCooldown: "map",
  borgSettings: "map",
  siteSettings: "map",
  borgMessages: "map",
} as const satisfies Record<keyof Store, "text" | "map" | "list" | "expire">;
type Key = keyof Store;
const count = (v: object | undefined) => Object.keys(v ?? {}).length;
const isMap = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);

// Info: (20261221 - Luphia) 同一段存證可能曾寫入不同鏈，核對每個序號、鏈下佇列和接續點，不能以最後一筆取代全段驗證。
function anchors(s: Store) {
  const items = [...(s.anchorRecords ?? []), ...(s.anchorOutbox ?? [])];
  const types = new Set([...items, ...(s.anchorCheckpoints ?? [])].map((a) => a.seqType));
  for (const type of types) {
    const group = items.filter((a) => a.seqType === type);
    const proof = verifyHistory(type, group);
    check(proof.ok, "ANCHOR_MISMATCH");
    for (const a of group) {
      check(proof.headers[a.seqId - 1] === a.headerHash.toLowerCase(), "ANCHOR_MISMATCH");
      if ("prevHeaderHash" in a)
        check(a.prevHeaderHash.toLowerCase() === (proof.headers[a.seqId - 2] ?? ZERO32), "ANCHOR_MISMATCH");
    }
    for (const a of s.anchorCheckpoints ?? [])
      if (a.seqType === type)
        check(
          proof.headers[a.seqId - 1] === a.headerHash.toLowerCase() &&
            historyRootOf(proof.headers.slice(0, a.seqId)) === a.historyRoot.toLowerCase(),
          "ANCHOR_MISMATCH",
        );
  }
}

export function validateStore(raw: unknown): asserts raw is Store {
  check(isMap(raw), "STORE_INVALID");
  for (const [k, v] of Object.entries(raw as Store)) {
    check(Object.hasOwn(fields, k), "UNKNOWN_SCHEMA");
    const f = fields[k as Key];
    check(f === "text" ? typeof v === "string" : f === "list" ? Array.isArray(v) : isMap(v), "STORE_INVALID");
  }
  for (const key of [
    "handles",
    "profiles",
    "agents",
    "visa",
    "visaChannels",
    "kyc",
    "kycChallenges",
    "cardOrders",
    "pairings",
    "tickets",
  ])
    check(Object.hasOwn(raw as object, key), "STORE_INCOMPLETE");
}

// Info: (20261222 - Luphia) 隔離換鑰及整站移交共用短期授權失效規則，保留撤銷紀錄、通知與防重送資訊。
export function expireCredentials(s: Store, time: number) {
  let invalidated = 0;
  for (const k of Object.keys(fields) as Key[]) {
    if (fields[k] !== "expire" || !s[k]) continue;
    invalidated += count(s[k] as object);
    if (k === "emailCodes") {
      for (const c of Object.values(s.emailCodes ?? {})) {
        c.hash = "";
        c.exp = 0;
      }
    } else Object.assign(s, { [k]: {} });
  }
  for (const pair of Object.values(s.borgPairs ?? {})) {
    if (pair.status === "pending") {
      invalidated++;
      pair.status = "expired";
      pair.endedAt = time;
      pair.expiresAt = time;
      delete pair.codeHash;
    }
  }
  return invalidated;
}

export function transform(raw: unknown, time: number, pair?: Pair) {
  validateStore(raw);
  validateLegacyChat(raw);
  const s = structuredClone(raw);
  const verifiedBorgOwners = prepareBorgReferences(s, pair);
  const sourceOnlyOperators = prepareOperators(s, pair);
  // Info: (20261221 - Luphia) 在停用短期憑證之前計算來源摘要。原站保管的金鑰及其密文都已替換為公開參照。
  const originalDigest = sha(JSON.stringify(s));
  check(!s.anchorOutbox?.some((j) => !!j.pendingTx), "PENDING_TRANSACTION");
  anchors(s);
  check(
    !Object.values(s.kyc).some((k) => k.cases?.some((c) => c.decidedBy === "prototype" && c.status === "approved")),
    "PROTOTYPE_KYC",
  );
  check(!Object.values(s.entities ?? {}).some((e) => e.application?.moeaca?.testPki), "TEST_CREDENTIAL");
  const credentials = new Set<string>();
  for (const [id, st] of Object.entries(s.staff ?? {})) {
    check(
      st.id === id &&
        typeof st.active === "boolean" &&
        Array.isArray(st.passkeys) &&
        Array.isArray(st.roles) &&
        st.roles.every((r) => ["admin", "audit", "disclosure", "limits", "kyc"].includes(r)),
      "STAFF_INVALID",
    );
    for (const k of st.passkeys) {
      check(
        /^[\w-]{16,}$/.test(k.credentialId) &&
          !credentials.has(k.credentialId) &&
          /^0x[a-f0-9]{64}$/i.test(k.qx) &&
          /^0x[a-f0-9]{64}$/i.test(k.qy),
        "STAFF_INVALID",
      );
      credentials.add(k.credentialId);
      try {
        p256.ProjectivePoint.fromHex("04" + k.qx.slice(2) + k.qy.slice(2)).assertValidity();
      } catch {
        check(false, "STAFF_INVALID");
      }
    }
  }
  const admins = Object.values(s.staff ?? {}).filter(
    (st) => st.active && st.roles.includes("admin") && st.passkeys.length,
  );
  check(admins.length, "NO_SOURCE_ADMIN");
  const identities = Object.values(s.identities ?? {});
  for (const [id, item] of Object.entries(s.identities ?? {})) {
    check(
      ["legacy", "v2", "v3"].includes(item.factoryKind) &&
        /^0x[0-9a-f]{40}$/.test(id) &&
        item.id?.toLowerCase() === id &&
        ((item.source === "chain" && item.rootKeyId === "") || /^0x[0-9a-f]{64}$/i.test(item.rootKeyId)),
      "IDENTITY_INVALID",
    );
  }
  const groups: (Record<string, Record<string, DirectoryKey | IdentityKey>> | undefined)[] = [
    s.identityKeys,
    s.keyDirectory,
  ];
  for (const group of groups) {
    for (const [id, entries] of Object.entries(group ?? {})) {
      check(/^0x[0-9a-f]{40}$/.test(id), "IDENTITY_INVALID");
      for (const [keyId, k] of Object.entries(entries)) {
        check(
          /^0x[0-9a-f]{64}$/.test(keyId) &&
            [k.qx, k.qy, k.rpIdHash].every((h) => /^0x[0-9a-f]{64}$/i.test(h)) &&
            rootKeyIdOf(k.qx as Hex, k.qy as Hex) === keyId,
          "IDENTITY_KEY_INVALID",
        );
      }
    }
  }
  const keys = Object.values(s.identityKeys ?? {}).flatMap((group) => Object.values(group));
  for (const k of keys)
    check(k.qx && k.qy && k.rpIdHash && (!k.revokedAt || k.revokedAt >= k.addedAt), "IDENTITY_KEY_INVALID");
  const invalidated = expireCredentials(s, time);
  if (s.borgSettings) {
    check(!s.borgSettings.chainId || s.borgSettings.chainId === 28222, "WRONG_CHAIN");
    delete s.borgSettings.rpcUrl;
  }
  const summary: Summary = {
    accounts: identities.length,
    admins: admins.length,
    keys: keys.length,
    revoked: keys.filter((k) => k.revokedAt).length,
    tickets: count(s.tickets),
    kyc: count(s.kyc),
    entities: count(s.entities),
    pending: s.anchorOutbox?.length ?? 0,
    groups: count(s),
    files: 0,
    bytes: 0,
    audit: 0,
    invalidated,
    contracts: 0,
    ...(sourceOnlyOperators ? { sourceOnlyOperators } : {}),
    ...(verifiedBorgOwners ? { sourceOnlyBorgKeys: 3, verifiedBorgOwners } : {}),
    ...(s.messages || s.chatBlobs
      ? { legacyMessages: s.messages?.length ?? 0, legacyAttachments: count(s.chatBlobs) }
      : {}),
  };
  return { store: s, summary, originalDigest };
}

export const contractFile = "contracts-borgchain.json";
export const auditFile = "audit/audit.jsonl";
export const legacyFile = "kyc/review-log.jsonl";
export function permitted(name: string) {
  return (
    ["store.json", contractFile, auditFile, legacyFile].includes(name) ||
    !!chatFileId(name) ||
    /^kyc\/0x[a-f0-9]{40}\/[a-f0-9]{16,64}\/(case\.json|front\.jpg|back\.jpg|face\.(webm|mp4|review\.mp4))$/.test(
      name,
    ) ||
    /^entity\/0x[a-f0-9]{40}\/[a-f0-9]{16,64}\/(moeaca\.json|letter\.(pdf|png|jpg))$/.test(name)
  );
}

function addressFiles(root: string, s: Store, list: Map<string, string | undefined>) {
  const known = new Set<string>();
  for (const [account, k] of Object.entries(s.kyc))
    for (const c of k.cases ?? []) {
      const dir = `kyc/${account.toLowerCase()}/${c.id}/`;
      const path = dir + "case.json";
      check(permitted(path) && list.has(path) && !known.has(path), "CASE_MISSING");
      known.add(path);
      const meta = readJson(join(root, path));
      check(meta.id === c.id, "CASE_MISMATCH");
      if (c.purgedAt)
        check(
          !meta.ocr && !meta.embeddings && !meta.code && !list.has(dir + "face.review.mp4"),
          "PURGED_MEDIA_PRESENT",
        );
      else known.add(dir + "face.review.mp4");
      check(
        c.files.front === "front.jpg" && c.files.back === "back.jpg" && /^face\.(mp4|webm)$/.test(c.files.face),
        "ATTACHMENT_MISMATCH",
      );
      for (const side of ["front", "back", "face"] as const) {
        const name = dir + c.files[side];
        check(permitted(name) && (c.purgedAt ? !list.has(name) : list.has(name)), "ATTACHMENT_MISMATCH");
        if (!c.purgedAt) {
          check(/^[0-9a-f]{64}$/.test(c.hashes[side]), "ATTACHMENT_MISMATCH");
          list.set(name, c.hashes[side]);
          known.add(name);
        }
      }
    }
  for (const e of Object.values(s.entities ?? {})) {
    const a = e.application;
    if (a?.letter || a?.path === "moeaca") {
      const path = `entity/${e.entity.toLowerCase()}/${a.id}/${a.path === "moeaca" ? "moeaca.json" : a.letter}`;
      check(permitted(path) && list.has(path), "ENTITY_ATTACHMENT_MISSING");
      known.add(path);
    }
  }
  for (const name of list.keys())
    if ((name.startsWith("kyc/") && name !== legacyFile) || name.startsWith("entity/"))
      check(known.has(name), "UNREFERENCED_ATTACHMENT");
}
export function readJson(file: string) {
  check(regular(file) && lstatSync(file).size <= 128 * 1024 ** 2, "REQUIRED_FILE_MISSING");
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    check(false, "INVALID_JSON");
  }
}

export function verifySettings(text: string) {
  const { data, checksum } = JSON.parse(text);
  check(
    data &&
      sha(JSON.stringify(data)) === checksum &&
      Number.isSafeInteger(data.current?.revision) &&
      data.current.revision > 0 &&
      Array.isArray(data.previous) &&
      data.previous.length <= 10,
    "CONTRACT_CHECKSUM",
  );
  for (const v of data.previous) parseDeployment(v.deployment, 28222);
  const deployment = parseDeployment(data.current.deployment, 28222);
  check(
    deployment.deployed && deployment.genesisHash === BORG_NODE.genesis && deployment.startBlock === 235,
    "DEPLOYMENT_MISMATCH",
  );
  return deployment;
}

export function settingsFor(d: Deployment, at: number) {
  const deployment = parseDeployment(d, 28222);
  check(!deployment.genesisHash || deployment.genesisHash === BORG_NODE.genesis, "DEPLOYMENT_MISMATCH");
  deployment.genesisHash = BORG_NODE.genesis;
  const data = { current: { revision: 1, deployment, who: "migration", at, reason: "來源站有效部署" }, previous: [] };
  return JSON.stringify({ data, checksum: sha(JSON.stringify(data)) });
}

// Info: (20261221 - Luphia) 排除可重建索引及圖磚快取，未知業務檔案必須人工對照版本。只走白名單，拒絕連結。
export function inspect(root: string, at: number, fallback?: Deployment, candidate = false, pair?: Pair) {
  check(!pair || pair.side === (candidate ? "target" : "source"), "WRONG_ENVIRONMENT", 403);
  const files = new Map<string, string | undefined>();
  let size = 0;
  function visit(path: string, depth: number) {
    const location = join(root, path);
    check(depth <= 3 && lstatSync(location).isDirectory(), "INVALID_DIRECTORY");
    for (const item of readdirSync(location, { withFileTypes: true })) {
      check(!item.isSymbolicLink(), "LINK_FORBIDDEN");
      const name = path ? path + "/" + item.name : item.name;
      if (!path && item.isDirectory() && ["index", "map-tiles"].includes(name)) continue;
      // Info: (20261221 - Luphia) 原站健康檢查會在 data 下寫入主機專屬紀錄。僅略過既知維運檔，拒絕額外檔案或連結。
      if (!candidate && name === "auto-redeploy" && item.isDirectory()) {
        for (const file of readdirSync(location + "/auto-redeploy")) {
          check(
            /^(?:(?:auto-redeploy|app|build)\.log|lock|(?:repairs|index-progress)\.json|alert-(?:node|funds|giveup|fail-\d+))$/.test(
              file,
            ) && regular(join(location, name, file)),
            "UNKNOWN_FILE",
          );
        }
        continue;
      }
      if (item.isDirectory()) {
        check(
          name === chatDirectory || /^(kyc|entity|audit)(\/0x[0-9a-f]{40}(\/[0-9a-f]{16,64})?)?$/.test(name),
          "UNKNOWN_DIRECTORY",
        );
        visit(name, depth + 1);
      } else {
        check(item.isFile() && regular(join(root, name)), "INVALID_FILE");
        if (name === ".migration-fence" || (candidate && [".verified", ".snapshot"].includes(name))) continue;
        check(permitted(name), "UNKNOWN_FILE");
        size += lstatSync(join(root, name)).size;
        check(files.size < maxFiles && size <= maxBytes, "SIZE_LIMIT");
        files.set(name, undefined);
      }
    }
  }
  visit("", 0);
  const original = readJson(join(root, "store.json"));
  const { store, summary, originalDigest } = transform(original, at, pair);
  addressFiles(root, store, files);
  checkChatFiles(root, store, files);
  const settings = files.has(contractFile)
    ? readFileSync(join(root, contractFile), "utf8")
    : fallback && settingsFor(fallback, at);
  check(settings, "DEPLOYMENT_MISSING");
  const deployment = verifySettings(settings);
  if (fallback)
    check(
      sha(JSON.stringify(deployment)) ===
        sha(JSON.stringify(parseDeployment({ ...fallback, genesisHash: BORG_NODE.genesis }, 28222))),
      "DEPLOYMENT_MISMATCH",
    );
  summary.contracts = contractKeys.filter((k) => deployment[k]).length;
  files.set(contractFile, undefined);
  const audit = (files.has(auditFile) ? readFileSync(join(root, auditFile), "utf8") : "")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as AuditEntry);
  const proof = verifyEntries(audit);
  check(proof.ok && proof.count > 0, "AUDIT_MISMATCH");
  for (const anchor of store.auditAnchors ?? [])
    check(anchor.count > 0 && audit[anchor.count - 1]?.hash === anchor.head, "AUDIT_ANCHOR_MISMATCH");
  if (files.has(legacyFile))
    for (const line of readFileSync(join(root, legacyFile), "utf8").split("\n").filter(Boolean))
      check(isMap(JSON.parse(line)), "LEGACY_AUDIT_INVALID");
  summary.audit = proof.count;
  summary.files = files.size;
  summary.bytes = size;
  return { files, summary, proof, store, originalDigest, settings, deployment };
}

// Info: (20261221 - Luphia) 只回覆固定類別與件數，帳號、未知欄位、檔名和檔案內容不進入維運報告。
export function targetContents(root: string) {
  check(lstatSync(root).isDirectory(), "INVALID_DIRECTORY");
  const groups: Record<string, number> = {};
  const areas: Record<string, number> = {};
  for (const name of readdirSync(root)) {
    const path = join(root, name);
    const entry = lstatSync(path);
    if (name === "store.json") {
      const values = readJson(path);
      validateStore(values);
      for (const [key, value] of Object.entries(values)) {
        const size = typeof value === "string" ? 1 : Object.keys(value).length;
        if (size && Object.hasOwn(fields, key)) groups[key] = size;
      }
      areas.store = 1;
    } else if (
      entry.isDirectory() &&
      ["audit", "kyc", "entity", chatDirectory, "index", "map-tiles", "lost+found"].includes(name)
    ) {
      areas[name] = readdirSync(path).length;
    } else if (entry.isFile() && name === contractFile) areas.contracts = 1;
    else if (entry.isFile() && name === ".migration-fence") areas.fence = 1;
    else if (entry.isFile() && name === "store.json.tmp") areas.pendingStore = 1;
    else if (entry.isSymbolicLink()) areas.links = (areas.links ?? 0) + 1;
    else if (entry.isDirectory()) areas.otherDirectories = (areas.otherDirectories ?? 0) + 1;
    else areas.otherFiles = (areas.otherFiles ?? 0) + 1;
  }
  return { groups, areas };
}

// Info: (20261221 - Luphia) 未開站的目標也可能留下登入稽核。只接受完整且可逐筆核對的匿名失敗紀錄。
export function targetAudit(root: string) {
  const dir = join(root, "audit");
  const path = join(root, auditFile);
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
  const files = readdirSync(dir);
  if (!files.length) return;
  check(files.length === 1 && regular(path) && lstatSync(path).size <= 4 * 1024 ** 2, "TARGET_NOT_EMPTY", 409);
  const data = readFileSync(path);
  const lines = data.toString("utf8").split("\n");
  check(lines.pop() === "" && lines.length > 0 && lines.length <= 10_000, "AUDIT_MISMATCH", 409);
  let bootstrap = 0;
  let login = 0;
  try {
    const entries = lines.map((line) => {
      const row = JSON.parse(line) as AuditEntry;
      check(JSON.stringify(row) === line && new Date(row.at).toISOString() === row.at, "AUDIT_MISMATCH");
      if (row.who === "anonymous") {
        if (row.action === "staff.bootstrap.fail" && Object.keys(row).length === 6) bootstrap++;
        if (
          row.action === "staff.login.fail" &&
          row.reason === "這把 Passkey 不是管理後台人員的 Passkey" &&
          Object.keys(row).length === 7
        )
          login++;
      }
      return row;
    });
    check(verifyEntries(entries).ok, "AUDIT_MISMATCH");
  } catch {
    check(false, "AUDIT_MISMATCH", 409);
  }
  const other = lines.length - bootstrap - login;
  return { count: lines.length, bootstrap, login, other, digest: sha(data), eligible: other === 0 };
}

export function requireEmpty(root: string, preservedAudit?: string) {
  let verified = false;
  check(lstatSync(root).isDirectory(), "TARGET_NOT_EMPTY", 409);
  for (const name of readdirSync(root)) {
    const file = join(root, name);
    if (["index", "map-tiles"].includes(name) && lstatSync(file).isDirectory()) continue;
    if (name === ".migration-fence" && regular(file)) continue;
    if (name === "audit" && preservedAudit) {
      const report = targetAudit(root);
      check(report?.eligible && report.digest === preservedAudit, "TARGET_AUDIT_CHANGED", 409);
      verified = true;
      continue;
    }
    if (name === "store.json") {
      const store = readJson(file);
      validateStore(store);
      check(
        Object.values(store).every((v) => (isMap(v) ? !count(v as object) : Array.isArray(v) && !v.length)),
        "TARGET_NOT_EMPTY",
        409,
      );
      continue;
    }
    if (["audit", "kyc", "entity"].includes(name) && lstatSync(file).isDirectory() && !readdirSync(file).length)
      continue;
    check(false, "TARGET_NOT_EMPTY", 409);
  }
  check(!preservedAudit || verified, "TARGET_AUDIT_CHANGED", 409);
}
