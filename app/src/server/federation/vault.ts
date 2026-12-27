import "server-only";
import { directoryValue } from "@/server/activation/directory-material";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Hex } from "viem";
import { env } from "../env";
import { HttpError } from "../http-error";
import { read, type Store } from "../store";

export type Client = {
  id: string;
  name: string;
  origin: string;
  redirect: string;
  secretHash: string;
  revision: number;
  login: "A";
  evidence: string;
  disclosureRp?: string;
  verifiedAt: number;
  active: boolean;
};

export type Person = { id: string; index: string };
export type Alias = { origin: string; person: string; value: Hex; source: "assigned" | "borg" };
export type Subject = { account: string; origin: string; sub: string; grantVersion?: number; pendingUntil?: number; pendingVersion?: number };
export type Receipt = {
  permission?: string;
  hash: string;
  clientId: string;
  sub: string;
  issuedAt: number;
  scopes: string;
  version: number;
  revokedAt?: number;
};

export type Directory = {
  issuer: string;
  mode: "private";
  indexTag: string;
  clients: Client[];
  people: Person[];
  aliases: Alias[];
  subjects: Subject[];
  receipts: Receipt[];
};

export const opaque = () => randomBytes(32).toString("base64url");
export const hash = (v: string) => createHash("sha256").update(v).digest("hex");
export const equal = (a: string, b: string) =>
  typeof a === "string" && typeof b === "string" && timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
export const BORG_SCOPE = "borg-owner";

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

export function vaultKey(hex = directoryValue("CAFECA_IDENTITY_VAULT_KEY")): Buffer {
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

// Info: (20261224 - Luphia) 每一組機構來源與帳戶有獨立的登入代號。自然人的同人代號另行保存，禁止跨機構合併。
export function validateDirectory(d: Directory) {
  ensure(d.mode === "private" && typeof d.issuer === "string" && /^[a-f0-9]{64}$/.test(d.indexTag) &&
    [d.people, d.clients, d.aliases, d.subjects, d.receipts].every(Array.isArray) &&
    Object.keys(d).every((k) => ["mode", "issuer", "indexTag", "people", "clients", "aliases", "subjects", "receipts"].includes(k)),
  "vault_invalid", 503);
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
  for (const c of d.clients) ensure(/^cl_[\w-]{43}$/.test(c.id) && originAllowed(c.origin) &&
    /^\/[a-z\d_/-]*$/i.test(c.redirect.slice(c.origin.length)) && c.redirect.startsWith(c.origin) &&
    new URL(c.redirect).origin === c.origin && /^[a-f0-9]{64}$/.test(c.secretHash) &&
    Number.isSafeInteger(c.revision) && c.revision > 0 && Number.isSafeInteger(c.verifiedAt) &&
    typeof c.active === "boolean" && c.login === "A" &&
    /^[\w.-]{6,80}$/.test(c.evidence), "vault_invalid", 503);
  for (const p of d.people) ensure(/^[0-9a-f]{64}$/.test(p.index) && /^[\w-]{43}$/.test(p.id), "vault_invalid", 503);
  for (const a of d.aliases) ensure(people.has(a.person) && (a.origin === BORG_SCOPE || originAllowed(a.origin)) &&
    /^0x[0-9a-f]{64}$/i.test(a.value) && !/^0x0+$/.test(a.value) &&
    (a.origin === BORG_SCOPE ? a.source === "borg" : a.source === "assigned" && d.clients.some((c) => c.origin === a.origin)), "vault_invalid", 503);
  for (const s of d.subjects) ensure(/^0x[0-9a-f]{40}$/.test(s.account) && /^[\w-]{43}$/.test(s.sub) &&
    Number.isSafeInteger(s.grantVersion ?? 0) && (s.grantVersion ?? 0) >= 0 &&
    Number.isSafeInteger(s.pendingUntil ?? 0) && Number.isSafeInteger(s.pendingVersion ?? 0) &&
    d.clients.some((c) => c.origin === s.origin), "vault_invalid", 503);
  const subjects = new Map(d.subjects.map((s) => [s.sub, s.origin]));
  const clients = new Map(d.clients.map((c) => [c.id, c.origin]));
  for (const r of d.receipts) ensure(subjects.has(r.sub) && clients.get(r.clientId) === subjects.get(r.sub) &&
    (r.permission === undefined || /^[a-f0-9]{64}$/.test(r.permission)) && /^[a-f0-9]{64}$/.test(r.hash) && Number.isSafeInteger(r.issuedAt) &&
    (r.revokedAt === undefined || (Number.isSafeInteger(r.revokedAt) && r.revokedAt > 0)) &&
    Number.isSafeInteger(r.version) && r.version >= 0 &&
    r.scopes.split(" ").every((s) => ["openid", "l2", "pairwise_id", "receipt"].includes(s)), "vault_invalid", 503);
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

// Info: (20261224 - Luphia) 公開地址協定僅保留給顯式選用的 localhost 範例。缺少私密模式設定或讀取失敗一律不降級。
export function localDemo() {
  return process.env.CAFECA_MODE === "development" && process.env.CAFECA_FEDERATION === "demo" &&
    !process.env.CALOUD_ENV && !process.env.CAFECA_IDENTITY_VAULT_KEY && /^http:\/\/localhost:\d+$/.test(process.env.PUBLIC_ORIGIN ?? "");
}

export async function allowLegacy() {
  if (!localDemo()) return false;
  try {
    const s = await read();
    return !s.federation && !Object.keys(s.federationGrants ?? {}).length;
  } catch {
    return false;
  }
}

export function personFor(d: Directory, index: string) {
  const prev = d.people.find((p) => p.index === index);
  if (prev) return prev;
  ensure(/^[0-9a-f]{64}$/.test(index), "index_conflict", 409);
  const person = { id: opaque(), index };
  d.people.push(person);
  return person;
}

export function subjectFor(d: Directory, account: string, origin: string): Subject {
  const id = account.toLowerCase();
  const old = d.subjects.find((s) => s.account === id && s.origin === origin);
  if (old) return old;
  const subject = { account: id, origin, sub: opaque() };
  d.subjects.push(subject);
  return subject;
}

export function hasLegacyPairwiseKey() {
  return !!(process.env.KYC_PAIRWISE_KEY || process.env.NEXT_KYC_PAIRWISE_KEY ||
    process.env.PKCS11_PAIRWISE_LABEL || process.env.PKCS11_NEXT_PAIRWISE_LABEL);
}

// Info: (20261224 - Luphia) 僅由維護程序對離線副本初始化。一般請求遇到遺失或無法解密的目錄時禁止重建。
export async function initialize(s: Store, mode: "private") {
  ensure(!s.federation && !Object.keys(s.federationGrants ?? {}).length, "vault_exists", 409);
  ensure(mode === "private" && process.env.CAFECA_FEDERATION === mode, "vault_scope_changed", 503);
  ensure(!hasLegacyPairwiseKey(), "legacy_key_retired", 409);
  ensure(!Object.keys(s.borgDrones ?? {}).length, "borg_reference_unverified", 409);
  const key = vaultKey();
  ensure(![env.recordSecret(), env.sessionSecret(), directoryValue("LOGIN_SIGNING_KEY"), process.env.DISCLOSURE_SIGNING_KEY]
    .some((v) => v?.toLowerCase().replace(/^0x/, "") === key.toString("hex")), "key_reused", 409);
  const d: Directory = {
    issuer: issuer(), mode, indexTag: indexTag(env.recordSecret()),
    clients: [], people: [], aliases: [], subjects: [], receipts: [],
  };
  saveDirectory(s, d, key);
  return d;
}

export async function aliasFor(d: Directory, index: string, origin: string) {
  const client = d.clients.find((c) => c.origin === origin);
  ensure(origin === BORG_SCOPE || client?.active, "invalid_client", 401);
  const person = personFor(d, index);
  const saved = d.aliases.find((a) => a.origin === origin && a.person === person.id);
  if (saved) return saved.value;
  const value: Hex = ("0x" + randomBytes(32).toString("hex")) as Hex;
  d.aliases.push({ origin, person: person.id, value, source: origin === BORG_SCOPE ? "borg" : "assigned" });
  return value;
}
