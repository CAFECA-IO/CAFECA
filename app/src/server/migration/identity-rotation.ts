import "server-only";
import { randomBytes, createHmac } from "node:crypto";
import { reencryptLink } from "../drophere";
import { documentIndex } from "../kyc";
import type { Store } from "../store";
import type { Mac } from "../keys";
import {
  BORG_SCOPE, historicalOrigins, indexTag, open, originAllowed, personFor, reserveLegacy, saveDirectory, seal, unlock, vaultKey, type Directory,
} from "../federation/vault";
import { check } from "./model";
import { expireCredentials } from "./inventory";
import { isolateBorgKeys } from "./borg-references";
import { isolateOperators } from "./legacy-operators";
import { serviceKeys } from "./continuity";

// Info: (20261222 - Luphia) 目前受支援部署均固定依賴舊 AttestationRegistry。新部署須先實作撤權與歷史覆蓋驗收，不能以環境開關略過。
export const finalTransferBlockers = [
  "GOVERNANCE_IMMUTABLE", "HISTORY_SCOPE_UNKNOWN", "OLD_AUTHORITY_UNVERIFIED",
  "WALLET_CONTINUITY_UNVERIFIED", "GUARDIAN_HANDOFF_REQUIRED", "SERVICE_ROTATION_REQUIRED",
] as const;
export function requireFinalTransfer() {
  check(!finalTransferBlockers.length, finalTransferBlockers[0], 409);
}

export type RotationKeys = { vault: Buffer; record: string; session: string };
export type RotationInput = {
  source: RotationKeys;
  target: RotationKeys;
  legacy: Mac | null;
  documents: Iterable<string>;
  origins: string[];
};

// Info: (20261222 - Luphia) 只轉換搬移所需的欄位，封存 BORG 私鑰、付款代理密鑰及外部服務設定不會進入身分轉換檔。
type Projection = Pick<Store, "kyc" | "dropHere" | "federation">;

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
  const old = [a.record, a.vault.toString("hex"), a.session].map(normalize);
  const next = [b.record, b.vault.toString("hex"), b.session].map(normalize);
  for (const k of [a, b]) check(k.vault.length === 32 && k.record.length >= 24 && k.session.length >= 24, "KEY_MISSING");
  check(!b.vault.equals(Buffer.alloc(32)) && new Set(next).size === 3 &&
    next.every((v) => v.trim().length >= 32 && !/^0+$/.test(v) && !old.includes(v)), "KEY_REUSED");
}

function observedOrigins(s: Store, d: Directory) {
  const known = historicalOrigins(s, d);
  const confirmedNew = new Set(d.clients.filter((c) => c.history === "new").map((c) => c.origin));
  for (const rp of Object.values(s.relyingParties ?? {})) {
    for (const origin of rp.domains) if (!confirmedNew.has(origin)) known.add(origin);
  }
  return known;
}

// Info: (20261222 - Luphia) 未知網站數保留 null。已知來源全部齊備也無法證明舊版免登記網站都已列入。
export function rotationReport(s: Store, d?: Directory) {
  const refs = Object.values(s.aiAgentConnections ?? {});
  const unique = new Set(refs.map((c) => c.agentId + "|" + c.sub));
  const count = d ? indexes(s, d).size : null;
  const known = d ? observedOrigins(s, d) : null;
  const historical = new Set(d?.people.filter((p) => p.historical).map((p) => p.id));
  const total = d?.mode === "capture" ? count : historical.size;
  const missing = d && known && total !== null ? total * known.size -
    d.aliases.filter((a) => historical.has(a.person) && known.has(a.origin) && a.source === "legacy").length : null;
  const agentConflicts = refs.length - unique.size + refs.filter((c) => !c.sub).length;
  const blockers = [
    ...(!d ? ["VAULT_UNVERIFIED"] : []), ...(missing ? ["ALIAS_GAPS"] : []),
    ...(agentConflicts ? ["AGENT_ALIAS_CONFLICT"] : []),
    ...(count ? ["DOCUMENT_REINDEX_REQUIRED"] : []),
    ...(Object.keys(s.dropHere ?? {}).length ? ["EXTERNAL_ACCESS_PENDING"] : []),
    ...(Object.keys(s.borgOwners ?? {}).length || s.borgSettings?.keys ? ["BORG_HANDOFF_UNVERIFIED"] : []),
    ...(Object.keys(s.agents).length || Object.keys(s.visaChannels).length ? ["PAYMENT_AUTHORITY_PENDING"] : []),
    ...(d?.clients.length || Object.keys(s.relyingParties ?? {}).length || Object.keys(s.aiAgents ?? {}).length
      ? ["CLIENT_KEYS_PENDING"] : []),
    ...finalTransferBlockers,
  ];
  return {
    mode: d?.mode ?? (s.federation ? "locked" : "off"),
    accounts: Object.keys(s.identities ?? {}).length, staff: Object.keys(s.staff ?? {}).length,
    subjects: d?.subjects.length ?? null, origins: known?.size ?? null, unknownOrigins: null,
    witnessed: d ? d.historicalCredentials?.length ?? 0 : null, linked: d ? d.customerLinks?.length ?? 0 : null,
    aliases: d?.aliases.filter((r) => r.origin !== BORG_SCOPE).length ?? null,
    missing, indexes: count, agentSubjects: refs.length,
    agentConflicts, legacyUntil: d?.legacyUntil ?? null,
    borgOwners: Object.keys(s.borgOwners ?? {}).length,
    borgReferences: d?.aliases.filter((a) => a.origin === BORG_SCOPE).length ?? null,
    externalLinks: Object.keys(s.dropHere ?? {}).length,
    blockers, ready: !blockers.length,
  };
}

export function localRotationReport(s: Store) {
  try {
    return rotationReport(s, unlock(s, vaultKey(), process.env.CAFECA_RECORD_SECRET || process.env.SESSION_SECRET || ""));
  } catch {
    return rotationReport(s);
  }
}

export async function rotateIdentityData(s: Store, input: RotationInput) {
  const { source, target, legacy, documents, origins } = input;
  checkKeys(source, target);
  const d = unlock(s, source.vault, source.record);
  check(!rotationReport(s, d).agentConflicts, "AGENT_ALIAS_CONFLICT");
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
  check(!d.clients.some((c) => c.history === "new" && origins.includes(c.origin)), "ORIGIN_CONFLICT");
  for (const id of needed) personFor(d, id, d.mode === "capture");
  const historical = d.people.filter((p) => p.historical);
  check(historical.length * (origins.length + 1) <= 100_000, "ROTATION_BATCH_LIMIT");
  await reserveLegacy(d, [...origins, BORG_SCOPE], legacy);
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
  delete d.legacyTag;
  delete d.legacyUntil;
  d.legacyOrigins = [...origins].sort();
  if (d.mode === "capture") d.privateSince = Date.now();
  d.mode = "private";
  d.indexTag = indexTag(target.record);
  saveDirectory(candidate, d, target.vault);
  const reopened = unlock(candidate, target.vault, target.record);
  check(JSON.stringify(reopened) === JSON.stringify(d), "ROTATION_MISMATCH");
  const projection: Projection = { federation: candidate.federation, kyc: candidate.kyc, dropHere: candidate.dropHere };
  return { projection, verified: { indexes: map.size, subjects: d.subjects.length, aliases: d.aliases.length,
    receipts: d.receipts.length, links: Object.keys(candidate.dropHere ?? {}).length, knownOrigins: origins.length },
    fullTransfer: false as const };
}

// Info: (20261222 - Luphia) 只供隔離驗證，以隨機值測試轉換後即丟棄，不當成目標已具備新金鑰的證據。
export function temporaryKeys(): RotationKeys {
  return { vault: randomBytes(32), record: randomBytes(32).toString("hex"), session: randomBytes(32).toString("hex") };
}

// Info: (20261222 - Luphia) 只在隔離副本套用，目標快照不同就停止。密封包沒有原站私鑰、證件明碼或舊工作階段。
function snapshot(s: Store, key: Buffer) {
  const { federationGrants, ...retained } = s;
  void federationGrants;
  return createHmac("sha256", key).update("CAFECA/rotation-snapshot/v1").update(JSON.stringify(retained)).digest("hex");
}

export function rotationPacket(s: Store, projection: Projection, target: RotationKeys) {
  return seal({ snapshot: snapshot(s, target.vault), projection }, "rotation", target.vault);
}

export function verifyRotationPacket(s: Store, packet: string, target: RotationKeys) {
  const result = open<{ snapshot: string; projection: Projection }>(packet, "rotation", target.vault);
  check(result.snapshot === snapshot(s, target.vault), "ROTATION_SNAPSHOT_CHANGED");
  const next = structuredClone(s);
  const protectedValues = [target.session, target.record, target.vault.toString("hex")];
  for (const name of [...serviceKeys, "ANCHOR_PRIVATE_KEY", "CAFECA_RECORD_SECRET", "SESSION_SECRET", "LOGIN_SIGNING_KEY",
    "NEXT_LOGIN_SIGNING_KEY", "KYC_SIGNER_KEY", "NEXT_KYC_SIGNER_KEY", "DISCLOSURE_SIGNING_KEY", "KYC_PAIRWISE_KEY",
    "AGENT_PAIRWISE_KEY", "CAFECA_IDENTITY_VAULT_KEY", "CRON_SECRET"]) {
    if (process.env[name]) protectedValues.push(process.env[name]!);
  }
  isolateBorgKeys(next, protectedValues);
  isolateOperators(next, protectedValues);
  expireCredentials(next, Date.now());
  next.federation = result.projection.federation;
  next.kyc = result.projection.kyc;
  if (next.dropHere) next.dropHere = result.projection.dropHere;
  const d = unlock(next, target.vault, target.record);
  check(d.mode === "private" && !d.legacyTag, "ROTATION_MISMATCH");
  return next;
}
