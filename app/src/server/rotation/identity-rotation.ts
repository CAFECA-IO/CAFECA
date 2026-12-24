import "server-only";
import { randomBytes, createHmac } from "node:crypto";
import { reencryptLink } from "../drophere";
import { documentIndex } from "../kyc";
import type { Store } from "../store";
import { canonical } from "@/lib/document";
import { openDocument, saveDocument } from "../document-storage";
import {
  BORG_SCOPE, indexTag, issuer, open, originAllowed, personFor, saveDirectory, seal, unlock, vaultKey, type Directory,
} from "../federation/vault";
import { check } from "./check";
import { expireCredentials } from "./snapshot";

export type RotationKeys = { vault: Buffer; record: string; session: string; document?: Buffer };
export type RotationInput = {
  source: RotationKeys;
  target: RotationKeys;
  documents: Iterable<string>;
  origins: string[];
};

// Info: (20261224 - Luphia) 只重包同一站台的加密資料。使用者、管理員、Passkey 與原始簽章不改寫。
type Projection = Pick<Store, "kyc" | "dropHere" | "federation" | "documents">;

function indexes(s: Store, d: Directory) {
  const ids = new Set(d.people.map((p) => p.index));
  for (const rec of Object.values(s.kyc)) {
    if (rec.idHash) ids.add(rec.idHash);
    for (const c of rec.cases ?? []) if (c.fields?.idNumberHash) ids.add(c.fields.idNumberHash);
  }
  return ids;
}

function checkKeys(a: RotationKeys, b: RotationKeys) {
  const normalize = (s: string) => /^(?:0x)?[0-9a-f]{64}$/i.test(s) ? s.toLowerCase().replace(/^0x/, "") : s;
  const values = (k: RotationKeys) => [k.record, k.vault.toString("hex"), k.session, ...(k.document ? [k.document.toString("hex")] : [])].map(normalize);
  const old = values(a);
  const next = values(b);
  for (const k of [a, b]) check(k.vault.length === 32 && k.record.length >= 24 && k.session.length >= 24 &&
    (!k.document || k.document.length === 32), "KEY_MISSING");
  check(!!a.document === !!b.document, "DOCUMENT_KEYS_REQUIRED");
  check(new Set(old).size === old.length && new Set(next).size === next.length &&
    next.every((v) => v.trim().length >= 32 && !/^0+$/.test(v) && !old.includes(v)), "KEY_REUSED");
}

function observedOrigins(s: Store, d: Directory) {
  return new Set([...d.clients.map((c) => c.origin), ...Object.values(s.relyingParties ?? {}).flatMap((r) => r.domains)]);
}

function blockers(s: Store) {
  const refs = Object.values(s.aiAgentConnections ?? {});
  return [
    ...(Object.keys(s.agents).length ? ["LEGACY_OPERATOR_UNSUPPORTED"] : []),
    ...(s.borgSettings?.sourceKeyRefs || Object.values(s.borgSettings?.keys ?? {}).some((r) => r.source !== "hsm") ?
      ["BORG_KEYS_REQUIRE_HSM"] : []),
    ...(new Set(refs.map((c) => c.agentId + "|" + c.sub)).size !== refs.length || refs.some((r) => !r.sub) ?
      ["AGENT_ALIAS_CONFLICT"] : []),
    ...(s.anchorOutbox?.some((j) => j.pendingTx) ? ["PENDING_TRANSACTION"] : []),
  ];
}

export function localRotationReport(s: Store) {
  let d: Directory | undefined;
  if (s.federation) {
    d = unlock(s, vaultKey(), process.env.CAFECA_RECORD_SECRET ?? "");
    check(d.issuer === issuer(), "ORIGIN_MISMATCH");
  }
  return {
    mode: d?.mode ?? "off", accounts: Object.keys(s.identities ?? {}).length, staff: Object.keys(s.staff ?? {}).length,
    subjects: d?.subjects.length, origins: d && observedOrigins(s, d).size, aliases: d?.aliases.length,
    indexes: d && indexes(s, d).size, documents: Object.keys(s.documents ?? {}).length,
    externalLinks: Object.keys(s.dropHere ?? {}).length, blockers: blockers(s),
  };
}

export async function rotateIdentityData(s: Store, input: RotationInput) {
  const { source, target, documents, origins } = input;
  checkKeys(source, target);
  const d = unlock(s, source.vault, source.record);
  check(d.issuer === issuer(), "ORIGIN_MISMATCH");
  const issues = blockers(s);
  check(!issues.length, issues[0]);
  const needed = indexes(s, d);
  const map = new Map<string, string>();
  const seen = new Set<string>();
  for (const doc of documents) {
    check(typeof doc === "string" && doc.trim() && doc.length <= 256, "DOCUMENT_INVALID");
    const old = documentIndex(doc, source.record);
    const value = documentIndex(doc, target.record);
    check(needed.has(old) && !map.has(old) && !seen.has(value) && !needed.has(value), "DOCUMENT_MISMATCH");
    map.set(old, value);
    seen.add(value);
  }
  check(map.size === needed.size, "DOCUMENT_EVIDENCE_MISSING");
  check(origins.length === new Set(origins).size && origins.every(originAllowed), "ORIGIN_INVALID");
  const known = observedOrigins(s, d);
  check([...known].every((origin) => origins.includes(origin)), "ORIGIN_INCOMPLETE");
  check(known.size === origins.length, "ORIGIN_UNKNOWN");
  for (const id of needed) personFor(d, id);
  for (const drone of Object.values(s.borgDrones ?? {})) {
    const rec = Object.entries(s.kyc).find(([a]) => a.toLowerCase() === drone.account.toLowerCase())?.[1];
    const id = rec?.idHash ?? rec?.cases?.filter((c) => c.status === "approved").at(-1)?.fields?.idNumberHash;
    const person = d.people.find((p) => p.index === id);
    check(person && d.aliases.some((a) => a.origin === BORG_SCOPE && a.person === person.id && a.value === drone.nullifier), "BORG_REFERENCE_INVALID");
  }
  const candidate = structuredClone(s);
  for (const rec of Object.values(candidate.kyc)) {
    if (rec.idHash) rec.idHash = map.get(rec.idHash)!;
    for (const c of rec.cases ?? []) if (c.fields?.idNumberHash) c.fields.idNumberHash = map.get(c.fields.idNumberHash)!;
  }
  for (const link of Object.values(candidate.dropHere ?? {})) link.secret = reencryptLink(link.secret, source.record, target.record);
  for (const p of d.people) p.index = map.get(p.index)!;
  for (const [id, record] of Object.entries(s.documents ?? {})) {
    check(source.document && target.document, "DOCUMENT_KEYS_REQUIRED");
    const original = openDocument(id, record, source.document);
    saveDocument(candidate, original, target.document);
    const next = candidate.documents![id];
    check(canonical(record.audience) === canonical(next.audience) &&
      canonical(original) === canonical(openDocument(id, next, target.document)), "DOCUMENT_MISMATCH");
  }
  for (const subject of d.subjects) {
    delete subject.pendingVersion;
    delete subject.pendingUntil;
  }
  d.receipts = d.receipts.filter((r) => r.scopes.split(" ").includes("receipt"));
  d.indexTag = indexTag(target.record);
  saveDirectory(candidate, d, target.vault);
  const reopened = unlock(candidate, target.vault, target.record);
  check(JSON.stringify(reopened) === JSON.stringify(d), "ROTATION_MISMATCH");
  const projection: Projection = { federation: candidate.federation, kyc: candidate.kyc, dropHere: candidate.dropHere, documents: candidate.documents };
  return { projection, verified: { indexes: map.size, subjects: d.subjects.length, aliases: d.aliases.length,
    receipts: d.receipts.length, files: Object.keys(candidate.documents ?? {}).length, links: Object.keys(candidate.dropHere ?? {}).length, knownOrigins: origins.length } };
}

// Info: (20261222 - Luphia) 只供隔離驗證，以隨機值測試轉換後即丟棄，不當成目標已具備新金鑰的證據。
export function temporaryKeys(): RotationKeys {
  return { vault: randomBytes(32), record: randomBytes(32).toString("hex"), session: randomBytes(32).toString("hex") };
}

// Info: (20261224 - Luphia) 密封包綁定整份原始快照與所有目標密鑰，防止換錯站台、工作階段或文件密鑰。
function snapshot(s: Store, target: RotationKeys) {
  return createHmac("sha256", target.vault).update("CAFECA/rotation-snapshot/v2")
    .update(JSON.stringify([issuer(), target.record, target.session, target.document?.toString("hex"), s])).digest("hex");
}

export function rotationPacket(s: Store, projection: Projection, target: RotationKeys) {
  return seal({ snapshot: snapshot(s, target), projection }, "rotation/v2", target.vault);
}

export function verifyRotationPacket(s: Store, packet: string, target: RotationKeys) {
  const result = open<{ snapshot: string; projection: Projection }>(packet, "rotation/v2", target.vault);
  check(result.snapshot === snapshot(s, target), "ROTATION_SNAPSHOT_CHANGED");
  const next = structuredClone(s);
  expireCredentials(next, Date.now());
  next.federation = result.projection.federation;
  next.kyc = result.projection.kyc;
  if (next.dropHere) next.dropHere = result.projection.dropHere;
  if (next.documents) next.documents = result.projection.documents;
  const d = unlock(next, target.vault, target.record);
  check(d.mode === "private" && d.issuer === issuer(), "ROTATION_MISMATCH");
  return next;
}
