import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Hex } from "viem";
import { env } from "../env";
import { HttpError } from "../http-error";
import { pairwiseMac, type Mac } from "../keys";
import { read, type Store } from "../store";

export type Client = {
  id: string;
  name: string;
  origin: string;
  redirect: string;
  secretHash: string;
  revision: number;
  login: "A" | "B";
  history: "existing" | "new";
  evidence: string;
  disclosureRp?: string;
  verifiedAt: number;
  active: boolean;
};

export type Person = { id: string; index: string; historical: boolean };
export type Alias = { origin: string; person: string; value: Hex; source: "legacy" | "assigned" | "borg" };
export type Subject = { account: string; origin: string; sub: string; grantVersion?: number };
export type Receipt = {
  hash: string;
  clientId: string;
  sub: string;
  issuedAt: number;
  scopes: string;
  revokedAt?: number;
};
type LegacyCredential = { digest: string; origin: string; account: string; capturedAt: number };
type CustomerLink = { clientId: string; sub: string; caseHash: string; credentialHash: string; acceptedAt: number };

export type Directory = {
  issuer: string;
  mode: "capture" | "private";
  indexTag: string;
  legacyTag?: Hex;
  legacyUntil?: number;
  legacyOrigins: string[];
  privateSince?: number;
  clients: Client[];
  people: Person[];
  aliases: Alias[];
  subjects: Subject[];
  receipts: Receipt[];
  historicalCredentials?: LegacyCredential[];
  customerLinks?: CustomerLink[];
};

export const opaque = () => randomBytes(32).toString("base64url");
export const hash = (v: string) => createHash("sha256").update(v).digest("hex");
export const equal = (a: string, b: string) =>
  typeof a === "string" && typeof b === "string" && timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
export const BORG_SCOPE = "borg-owner";
const legacyWindow = 7 * 86400_000;

export function ensure(ok: unknown, code = "invalid_request", status = 400): asserts ok {
  if (!ok) throw new HttpError(status, code);
}

export function issuer() {
  const site = process.env.PUBLIC_ORIGIN?.replace(/\/+$/, "");
  ensure(site && new URL(site).origin === site &&
    (site.startsWith("https://") || (process.env.CAFECA_MODE !== "production" && /^http:\/\/localhost:\d+$/.test(site))),
    "invalid_issuer", 503);
  return site;
}

export const indexTag = (secret: string) =>
  createHmac("sha256", secret + ":kyc-record").update("CAFECA/identity-index/v1").digest("hex");

export function vaultKey(hex = process.env.CAFECA_IDENTITY_VAULT_KEY): Buffer {
  ensure(hex && /^[a-f0-9]{64}$/i.test(hex) && !/^0+$/.test(hex), "vault_unavailable", 503);
  return Buffer.from(hex, "hex");
}

export function seal(value: unknown, context: string, key = vaultKey()) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from("CAFECA/private/v1/" + context));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function open<T>(sealed: string, context: string, key = vaultKey()): T {
  try {
    const raw = Buffer.from(sealed, "base64url");
    ensure(raw.length > 28 && raw.toString("base64url") === sealed);
    const cipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    cipher.setAAD(Buffer.from("CAFECA/private/v1/" + context));
    cipher.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(raw.subarray(28)), cipher.final()]).toString("utf8")) as T;
  } catch {
    throw new HttpError(503, "vault_unavailable");
  }
}

export function originAllowed(value: string) {
  try {
    return new URL(value).origin === value && value.startsWith("https://");
  } catch {
    return false;
  }
}

function unique(values: string[]) {
  ensure(new Set(values).size === values.length, "alias_conflict", 409);
}

function directoryOrigins(d: Directory) {
  const known = new Set(d.legacyOrigins);
  for (const c of d.clients) if (c.history === "existing") known.add(c.origin);
  for (const a of d.aliases) if (a.origin !== BORG_SCOPE && a.source === "legacy") known.add(a.origin);
  for (const r of d.historicalCredentials ?? []) known.add(r.origin);
  return known;
}

// Info: (20261222 - Luphia) 收錄停用及移除前的舊來源。只有在舊通道關閉後才新增的調閱登記，才可另經審查列為新機構。
export function historicalOrigins(s: Store, d: Directory) {
  const known = directoryOrigins(d);
  const now = Date.now();
  for (const rp of Object.values(s.relyingParties ?? {})) {
    if (d.mode === "private" && d.privateSince && Number.isSafeInteger(rp.createdAt) &&
      rp.createdAt > d.privateSince && rp.createdAt <= now) continue;
    for (const origin of rp.domains) known.add(origin);
  }
  return known;
}

// Info: (20261222 - Luphia) 同一人可有不同帳戶。本人代號與登入代號的唯一性必須分開驗證。
export function validateDirectory(d: Directory) {
  ensure((d.mode === "capture" || d.mode === "private") && typeof d.issuer === "string" &&
    /^[a-f0-9]{64}$/.test(d.indexTag) && (!d.legacyTag || /^0x[0-9a-f]{64}$/.test(d.legacyTag)) &&
    (d.legacyTag ? Number.isSafeInteger(d.legacyUntil) && d.legacyUntil! > 0 : d.legacyUntil === undefined && d.mode !== "capture") &&
    [d.people, d.clients, d.aliases, d.subjects, d.receipts, d.legacyOrigins].every(Array.isArray) &&
    d.legacyOrigins.every(originAllowed) && (d.mode === "capture" ||
      (Number.isSafeInteger(d.privateSince) && d.privateSince! > 0)), "vault_invalid", 503);
  unique(d.legacyOrigins);
  const known = directoryOrigins(d);
  ensure(!d.clients.some((c) => c.history === "new" && known.has(c.origin)), "history_conflict", 409);
  const people = new Set(d.people.map((p) => p.id));
  unique(d.people.map((p) => p.id));
  unique(d.people.map((p) => p.index.toLowerCase()));
  unique(d.clients.map((c) => c.origin));
  unique(d.clients.map((c) => c.id));
  unique(d.aliases.map((a) => a.origin + "|" + a.person));
  unique(d.aliases.map((a) => a.value.toLowerCase()));
  unique(d.subjects.map((s) => s.origin + "|" + s.account));
  unique(d.subjects.map((s) => s.sub));
  unique(d.receipts.map((r) => r.hash));
  const credentials = d.historicalCredentials ?? [];
  const links = d.customerLinks ?? [];
  unique(credentials.map((r) => r.digest));
  unique(links.map((r) => r.clientId + "|" + r.caseHash));
  unique(links.map((r) => r.sub));
  for (const c of d.clients) ensure(/^cl_[\w-]{43}$/.test(c.id) && originAllowed(c.origin) &&
    /^\/[a-z\d_/-]*$/i.test(c.redirect.slice(c.origin.length)) && c.redirect.startsWith(c.origin) &&
    new URL(c.redirect).origin === c.origin && /^[a-f0-9]{64}$/.test(c.secretHash) &&
    Number.isSafeInteger(c.revision) && c.revision > 0 && Number.isSafeInteger(c.verifiedAt) &&
    typeof c.active === "boolean" && ["A", "B"].includes(c.login) && ["new", "existing"].includes(c.history) &&
    /^[\w.-]{6,80}$/.test(c.evidence), "vault_invalid", 503);
  for (const p of d.people) ensure(/^[0-9a-f]{64}$/.test(p.index) && /^[\w-]{43}$/.test(p.id) &&
    typeof p.historical === "boolean", "vault_invalid", 503);
  for (const a of d.aliases) ensure(people.has(a.person) && (a.origin === BORG_SCOPE || originAllowed(a.origin)) &&
    /^0x[0-9a-f]{64}$/i.test(a.value) && !/^0x0+$/.test(a.value) && (a.source === "legacy" ||
      (a.origin === BORG_SCOPE ? a.source === "borg" : a.source === "assigned")), "vault_invalid", 503);
  for (const s of d.subjects) ensure(/^0x[0-9a-f]{40}$/.test(s.account) && /^[\w-]{43}$/.test(s.sub) &&
    Number.isSafeInteger(s.grantVersion ?? 0) && (s.grantVersion ?? 0) >= 0 &&
    d.clients.some((c) => c.origin === s.origin), "vault_invalid", 503);
  const subjects = new Map(d.subjects.map((s) => [s.sub, s.origin]));
  const clients = new Map(d.clients.map((c) => [c.id, c.origin]));
  const issued = new Map(credentials.map((r) => [r.digest, r]));
  const owners = new Map(d.subjects.map((s) => [s.sub, s.account]));
  for (const r of credentials) ensure(originAllowed(r.origin) && /^[a-f0-9]{64}$/.test(r.digest) &&
    /^0x[a-f0-9]{40}$/.test(r.account) && Number.isSafeInteger(r.capturedAt), "vault_invalid", 503);
  for (const link of links) {
    const record = issued.get(link.credentialHash);
    ensure(record && record.origin === clients.get(link.clientId) && subjects.get(link.sub) === record.origin &&
      owners.get(link.sub) === record.account && /^[a-f0-9]{64}$/.test(link.caseHash) &&
      Number.isSafeInteger(link.acceptedAt) && link.acceptedAt >= record.capturedAt, "vault_invalid", 503);
  }
  for (const r of d.receipts) ensure(subjects.has(r.sub) && clients.get(r.clientId) === subjects.get(r.sub) &&
    /^[a-f0-9]{64}$/.test(r.hash) && Number.isSafeInteger(r.issuedAt) &&
    (r.revokedAt === undefined || (Number.isSafeInteger(r.revokedAt) && r.revokedAt > 0)) &&
    r.scopes.split(" ").every((s) => ["openid", "l2", "pairwise_id", "receipt", "continuity"].includes(s)), "vault_invalid", 503);
}

export function saveDirectory(s: Store, d: Directory, key = vaultKey()) {
  validateDirectory(d);
  s.federation = { v: 1, sealed: seal(d, "directory", key) };
}

export function unlock(s: Store, key: Buffer, record: string) {
  ensure(s.federation?.v === 1, "vault_unavailable", 503);
  const d = open<Directory>(s.federation.sealed, "directory", key);
  ensure(d.indexTag === indexTag(record), "index_key_changed", 503);
  validateDirectory(d);
  return d;
}

export function directory(s: Store) {
  const d = unlock(s, vaultKey(), env.recordSecret());
  ensure(d.issuer === issuer() && d.mode === process.env.CAFECA_FEDERATION, "vault_scope_changed", 503);
  return d;
}

export async function allowLegacy() {
  if (process.env.CAFECA_FEDERATION && process.env.CAFECA_FEDERATION !== "capture") return false;
  try {
    const s = await read();
    if (!process.env.CAFECA_FEDERATION) return !s.federation;
    const d = directory(s);
    return d.mode === "capture" && legacyOpen(d);
  } catch {
    return false;
  }
}

export function personFor(d: Directory, index: string, historical = false) {
  const prev = d.people.find((p) => p.index === index);
  if (prev) {
    if (historical) prev.historical = true;
    return prev;
  }
  ensure(!d.people.some((p) => p.index.toLowerCase() === index.toLowerCase()), "index_conflict", 409);
  const person = { id: opaque(), index, historical: historical || d.mode === "capture" };
  d.people.push(person);
  return person;
}

export function subjectFor(d: Directory, account: string, origin: string) {
  const id = account.toLowerCase();
  const old = d.subjects.find((s) => s.account === id && s.origin === origin);
  if (old) return old;
  const subject = { account: id, origin, sub: opaque() };
  d.subjects.push(subject);
  return subject;
}

// Info: (20261222 - Luphia) 限原站過渡期成功簽發的舊憑證，留存不可直接兌換的摘要。預留代號不產生此紀錄。
export function captureCredential(d: Directory, origin: string, account: string, signature: Hex) {
  ensure(d.mode === "capture" && legacyOpen(d) && originAllowed(origin) && /^0x[0-9a-f]{130}$/i.test(signature), "access_denied", 403);
  const proof = Buffer.from(hash("CAFECA/continuity/v1/" + signature.toLowerCase()), "hex").toString("base64url");
  const digest = hash(proof);
  const records = d.historicalCredentials ??= [];
  const existing = records.find((r) => r.digest === digest);
  const id = account.toLowerCase();
  if (existing) ensure(existing.account === id && existing.origin === origin, "alias_conflict", 409);
  else records.push({ digest, origin, account: id, capturedAt: Date.now() });
}

// Info: (20261222 - Luphia) 僅在原 Passkey 授權、機構驗證與 PKCE 兌換都通過後連結。禁止一對多與跨機構改指。
export function linkCustomer(d: Directory, c: Client, subject: Subject, credentialHash: string, caseRef: string) {
  const receipt = d.historicalCredentials?.find((r) => r.digest === credentialHash);
  ensure(d.mode === "private" && c.history === "existing" && receipt && c.origin === receipt.origin &&
    receipt.account === subject.account && subject.origin === c.origin, "invalid_grant");
  const caseHash = hash(caseRef);
  const links = d.customerLinks ??= [];
  const found = links.find((item) => item.sub === subject.sub || (item.clientId === c.id && item.caseHash === caseHash));
  if (found) {
    ensure(found.clientId === c.id && found.caseHash === caseHash && found.sub === subject.sub &&
      found.credentialHash === credentialHash, "invalid_grant");
    return;
  }
  links.push({ clientId: c.id, sub: subject.sub, caseHash, credentialHash, acceptedAt: Date.now() });
}

const legacyProbe = "CAFECA/pairwise-key-check/v1";
export const legacyOpen = (d: Directory) => !!d.legacyTag && (d.legacyUntil ?? 0) > Date.now();
export async function checkLegacyKey(d: Directory, mac: Mac | null) {
  ensure(mac && d.legacyTag && d.legacyTag === await mac.hmacHex(legacyProbe), "legacy_key_changed", 409);
}

export async function rememberLegacy(d: Directory, index: string, origin: string, mac: Mac, expected?: string) {
  ensure(legacyOpen(d), "history_unverified", 409);
  ensure(d.legacyTag && d.legacyTag === await mac.hmacHex(legacyProbe), "legacy_key_changed", 409);
  ensure(originAllowed(origin) || origin === BORG_SCOPE, "invalid_origin");
  const person = personFor(d, index, true);
  const value = await mac.hmacHex(index + "|" + origin);
  const saved = d.aliases.find((a) => a.origin === origin && a.person === person.id);
  ensure((!saved || saved.value === value) && (expected === undefined || equal(value, expected)), "alias_conflict", 409);
  if (!saved) d.aliases.push({ origin, person: person.id, value, source: "legacy" });
  return value;
}

// Info: (20261222 - Luphia) 離線補齊舊代號。每批只核對一次舊金鑰，最後仍由完整目錄檢查重複值及關係。
export async function reserveLegacy(d: Directory, origins: string[], mac: Mac | null) {
  const lookup = new Set(d.aliases.map((a) => a.origin + "|" + a.person));
  let verified = false;
  for (const person of d.people) {
    if (!person.historical) continue;
    for (const origin of origins) {
      if (lookup.has(origin + "|" + person.id)) continue;
      ensure(legacyOpen(d) && mac, "HISTORY_EVIDENCE_MISSING", 409);
      if (!verified) {
        await checkLegacyKey(d, mac);
        verified = true;
      }
      const value = await mac.hmacHex(person.index + "|" + origin);
      d.aliases.push({ origin, person: person.id, value, source: "legacy" });
    }
  }
}

// Info: (20261222 - Luphia) 過渡期間新增但從未向機構出示的身分，也要在停用舊介面前納入。
async function collectHistory(s: Store, d: Directory, mac: Mac | null) {
  for (const rec of Object.values(s.kyc)) {
    if (rec.idHash) personFor(d, rec.idHash, true);
    for (const c of rec.cases ?? []) if (c.fields?.idNumberHash) personFor(d, c.fields.idNumberHash, true);
  }
  for (const drone of Object.values(s.borgDrones ?? {})) {
    const rec = Object.entries(s.kyc).find(([id]) => id.toLowerCase() === drone.account.toLowerCase())?.[1];
    const index = rec?.idHash ?? rec?.cases?.filter((c) => c.status === "approved").at(-1)?.fields?.idNumberHash;
    ensure(index && drone.nullifier, "borg_reference_unverified", 409);
    const person = personFor(d, index, true);
    const alias = d.aliases.find((a) => a.origin === BORG_SCOPE && a.person === person.id);
    if (alias) ensure(equal(alias.value, drone.nullifier), "borg_reference_unverified", 409);
    else {
      ensure(mac, "borg_reference_unverified", 409);
      await rememberLegacy(d, index, BORG_SCOPE, mac, drone.nullifier);
    }
  }
}

export async function finishCapture(s: Store, mac = pairwiseMac()) {
  const d = directory(s);
  ensure(d.mode === "capture", "CAPTURE_REQUIRED", 409);
  await checkLegacyKey(d, mac);
  await collectHistory(s, d, mac);
  d.legacyOrigins = [...historicalOrigins(s, d)].sort();
  d.privateSince = Date.now();
  d.mode = "private";
  saveDirectory(s, d);
  s.federationGrants = {};
}

// Info: (20261222 - Luphia) 須由離線操作明確初始化。一般請求遇到遺失或無法解密的對照檔時，禁止重建。
export async function initialize(s: Store, mode: Directory["mode"], mac = pairwiseMac()) {
  ensure(!s.federation && !Object.keys(s.federationGrants ?? {}).length, "vault_exists", 409);
  ensure(mode === "capture" || mode === "private");
  const key = vaultKey();
  ensure(![env.recordSecret(), env.sessionSecret(), process.env.KYC_PAIRWISE_KEY, process.env.LOGIN_SIGNING_KEY,
    process.env.DISCLOSURE_SIGNING_KEY].some((v) => v?.toLowerCase().replace(/^0x/, "") === key.toString("hex")), "key_reused", 409);
  const now = Date.now();
  const until = process.env.CAFECA_LEGACY_UNTIL ? Date.parse(process.env.CAFECA_LEGACY_UNTIL) : now + legacyWindow;
  if (mac) ensure(until > now && until <= now + legacyWindow, "invalid_legacy_deadline");
  const d: Directory = {
    issuer: issuer(), mode, indexTag: indexTag(env.recordSecret()), legacyTag: await mac?.hmacHex(legacyProbe),
    legacyUntil: mac ? until : undefined,
    legacyOrigins: [...new Set(Object.values(s.relyingParties ?? {}).flatMap((rp) => rp.domains))].sort(),
    privateSince: mode === "private" ? now : undefined,
    clients: [], people: [], aliases: [], subjects: [], receipts: [],
  };
  await collectHistory(s, d, mac);
  if (mode === "capture") ensure(d.legacyTag, "legacy_key_missing", 503);
  saveDirectory(s, d, key);
  return d;
}

export async function aliasFor(d: Directory, index: string, origin: string) {
  const client = d.clients.find((c) => c.origin === origin);
  ensure(origin === BORG_SCOPE || client?.active, "invalid_client", 401);
  const person = personFor(d, index);
  const saved = d.aliases.find((a) => a.origin === origin && a.person === person.id);
  if (saved) return saved.value;
  if (person.historical && client?.history !== "new") {
    const mac = pairwiseMac();
    ensure(d.legacyTag && mac, "history_unverified", 409);
    return rememberLegacy(d, index, origin, mac);
  }
  const value: Hex = ("0x" + randomBytes(32).toString("hex")) as Hex;
  d.aliases.push({ origin, person: person.id, value, source: origin === BORG_SCOPE ? "borg" : "assigned" });
  return value;
}
