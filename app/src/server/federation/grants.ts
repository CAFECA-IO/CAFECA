import "server-only";
import { privatePermission, recordTrial } from "@/server/activation/private";
import type { DeviceAssertion } from "../passkey-auth/device-login";
import { accessVersion, closing, recordSecurityEvent } from "../access";
import { read, update, type Store } from "../store";
import { authenticate, liveClient } from "./clients";
import { checkProduction, currentDevice, verifyHolder, type Checker, type Holder } from "./eligibility";
import { signIdToken } from "./tokens";
import {
  aliasFor, directory, ensure, equal, hash, opaque, open, saveDirectory, seal, subjectFor,
  type Client, type Directory, type Receipt,
} from "./vault";

export type Credentials = { id: string; secret: string };
export const uriPrefix = "urn:ietf:params:oauth:request_uri:";
type RequestData = {
  permission?: string;
  clientId: string; revision: number; nonce: string; state: string; pkce: string; scope: string; challenge: string;
};
type Code = RequestData & { who: Holder; time: number; grantVersion: number; version: number };
type Access = { permission?: string; who: Holder; clientId: string; revision: number; sub: string; receipt: string; scope: string; version: number };
const validRef = (s: string) => typeof s === "string" && /^[\w-]{43}$/.test(s);
const seconds = () => Math.floor(Date.now() / 1000);

function writeGrant(s: Store, kind: string, ref: string, value: unknown, exp: number) {
  const grants = s.federationGrants ??= {};
  const id = hash(kind + ":" + ref);
  for (const [k, v] of Object.entries(grants)) if (Number(v.split(".", 1)[0]) <= seconds()) delete grants[k];
  ensure(Object.keys(grants).length < 4096, "temporarily_unavailable", 503);
  ensure(!grants[id], "invalid_request");
  grants[id] = exp + "." + seal(value, id + "." + exp);
}

function grant<T>(s: Store, kind: string, ref: string, consume = false): T {
  ensure(validRef(ref), "invalid_grant");
  const id = hash(kind + ":" + ref);
  const row = s.federationGrants?.[id];
  ensure(row, "invalid_grant");
  const [exp, body] = row.split(".");
  ensure(Number(exp) > seconds(), "invalid_grant");
  const result = open<T>(body, id + "." + exp);
  if (consume) delete s.federationGrants![id];
  return result;
}

function matches(c: Client, request: { clientId: string; revision: number }) {
  ensure(c.id === request.clientId && c.revision === request.revision && c.login === "A", "invalid_grant");
}

function grantVersion(d: Directory, c: Client, who: Holder) {
  return d.subjects.find((v) => v.origin === c.origin && v.account === who.account.toLowerCase())?.grantVersion ?? 0;
}

function sameEvidence(before: Store, after: Store, who: Holder) {
  const records = (s: Store) => Object.entries(s.kyc).filter(([k]) => k.toLowerCase() === who.account.toLowerCase());
  return JSON.stringify(records(before)) === JSON.stringify(records(after));
}

function allowed(p: URLSearchParams, params: string[]) {
  for (const key of p.keys()) ensure(params.includes(key) && p.getAll(key).length === 1);
}

function canDisclose(s: Store, c: Client) {
  const rp = c.disclosureRp && s.relyingParties?.[c.disclosureRp];
  return !!rp && rp.active && !!rp.dpa && rp.domains.includes(c.origin);
}

export async function pushRequest(auth: Credentials, p: URLSearchParams) {
  allowed(p, ["client_id", "response_type", "state", "nonce", "scope", "redirect_uri", "code_challenge", "code_challenge_method",
    "mode", "action"]);
  const nonce = p.get("nonce") ?? "", state = p.get("state") ?? "", pkce = p.get("code_challenge") ?? "";
  const scopes = (p.get("scope") ?? "").split(" ");
  ensure((!p.has("client_id") || p.get("client_id") === auth.id) && p.get("response_type") === "code" &&
    p.get("code_challenge_method") === "S256" && validRef(pkce) && validRef(state) && validRef(nonce) && state !== nonce);
  ensure(scopes.includes("openid") && scopes.every((x) => ["openid", "l2", "pairwise_id", "receipt"].includes(x)) &&
    new Set(scopes).size === scopes.length && (!scopes.includes("pairwise_id") || scopes.includes("l2")), "invalid_scope");
  return update(async (s) => {
    const d = directory(s);
    const c = authenticate(d, auth.id, auth.secret);
    ensure(c.redirect === p.get("redirect_uri"), "invalid_redirect");
    ensure(!scopes.includes("receipt") || canDisclose(s, c), "invalid_scope");
    // Info: (20261224 - Luphia) 獨立查驗只在實驗目錄。禁止把敏感操作、帳號接續或其他模式降級成一般登入。
    ensure(c.login === "A" && p.get("mode") === "A" && p.get("action") === "login", "independent_proof_unavailable", 503);
    const ref = opaque();
    const scope = scopes.join(" ");
    const challenge = Buffer.from(hash(JSON.stringify(["cafeca-login", d.issuer, c.id, c.revision, c.redirect, "A", p.get("action"),
      scope, nonce, state, pkce, ref, opaque()])), "hex").toString("base64url");
    const permission = await privatePermission(s, c, scope);
    const req: RequestData = { permission, clientId: c.id, revision: c.revision, scope, state, nonce, pkce, challenge };
    writeGrant(s, "nonce", c.id + "|" + nonce, true, seconds() + 480);
    writeGrant(s, "request", ref, req, seconds() + 240);
    return { request_uri: uriPrefix + ref, expires_in: 240 };
  });
}

export async function preview(ref: string, clientId: string) {
  const s = await read();
  const req = grant<RequestData>(s, "request", ref);
  const c = liveClient(directory(s), clientId);
  matches(c, req);
  ensure(req.permission === await privatePermission(s, c, req.scope), "invalid_grant");
  return { name: c.name, origin: c.origin, scope: req.scope, challenge: req.challenge };
}

export async function consent(p: {
  ref: string; clientId: string; approve: boolean; scope: string; assertion?: DeviceAssertion; selected?: string;
}) {
  return update(async (s) => {
    const req = grant<RequestData>(s, "request", p.ref, true);
    const d = directory(s);
    const c = liveClient(d, p.clientId);
    matches(c, req);
    ensure(req.permission === await privatePermission(s, c, req.scope), "invalid_grant");
    ensure(p.scope === req.scope && typeof p.approve === "boolean");
    const callback = new URL(c.redirect);
    callback.searchParams.set("state", req.state);
    callback.searchParams.set("iss", d.issuer);
    if (p.approve) {
      ensure(p.assertion, "access_denied", 403);
      const who = verifyHolder(s, p.assertion, req.challenge, p.selected);
      ensure(req.permission === await privatePermission(s, c, req.scope, who.account), "access_denied", 403);
      const code = opaque();
      const version = accessVersion(s, who.account);
      const subject = subjectFor(d, who.account, c.origin);
      subject.pendingUntil = seconds() + 60;
      subject.pendingVersion = version;
      saveDirectory(s, d);
      writeGrant(s, "code", code, { ...req, who, time: seconds(), version, grantVersion: grantVersion(d, c, who) }, seconds() + 60);
      recordSecurityEvent(s, { address: who.account, keyId: who.keyId }, "federation.login", opaque());
      callback.searchParams.set("code", code);
    } else {
      recordTrial(s, c.id, req.scope);
      callback.searchParams.set("error", "access_denied");
    }
    return { redirect: callback.href };
  });
}

export async function redeem(auth: Credentials, p: URLSearchParams, check: Checker = checkProduction) {
  allowed(p, ["client_id", "grant_type", "redirect_uri", "code", "code_verifier"]);
  const verifier = p.get("code_verifier") ?? "";
  ensure((!p.has("client_id") || p.get("client_id") === auth.id) && p.get("grant_type") === "authorization_code" &&
    /^[A-Za-z0-9._~-]{43,128}$/.test(verifier), "invalid_grant");
  // Info: (20261222 - Luphia) 兌換權先落盤消耗，再查鏈與簽發。節點或簽發失敗須重新授權，不可重送舊碼。
  const req = await update((s) => {
    const d = directory(s);
    const c = authenticate(d, auth.id, auth.secret);
    const r = grant<Code>(s, "code", p.get("code") ?? "", true);
    matches(c, r);
    ensure(accessVersion(s, r.who.account) === r.version && grantVersion(d, c, r.who) === r.grantVersion, "invalid_grant");
    ensure(p.get("redirect_uri") === c.redirect &&
      equal(Buffer.from(hash(verifier), "hex").toString("base64url"), r.pkce), "invalid_grant");
    currentDevice(s, r.who);
    return r;
  });
  const scopes = req.scope.split(" ");
  const before = await read();
  ensure(req.permission === await privatePermission(before, liveClient(directory(before), req.clientId), req.scope, req.who.account), "invalid_grant");
  const q = scopes.includes("l2") ? await check(before, req.who) : null;
  return update(async (s) => {
    const d = directory(s);
    const c = authenticate(d, auth.id, auth.secret);
    matches(c, req);
    currentDevice(s, req.who);
    ensure(accessVersion(s, req.who.account) === req.version && grantVersion(d, c, req.who) === req.grantVersion && seconds() >= req.time &&
      seconds() - req.time < 60 && (!q || sameEvidence(before, s, req.who)), "invalid_grant");
    ensure(req.permission === await privatePermission(s, c, req.scope, req.who.account), "invalid_grant");
    const subject = subjectFor(d, req.who.account, c.origin);
    const { sub } = subject;
    const proof = opaque();
    const access = opaque();
    const at = seconds();
    const exp = Math.min(at + 120, q?.expiresAt ?? Infinity);
    ensure(exp > at, "access_denied", 403);
    const release = scopes.includes("receipt");
    ensure(!release || canDisclose(s, c), "invalid_scope");
    let pair: string | undefined;
    if (scopes.includes("pairwise_id")) {
      ensure(q?.index, "access_denied", 403);
      pair = await aliasFor(d, q.index, c.origin);
    }
    const receipt: Receipt = { permission: req.permission, hash: hash(proof), clientId: c.id, sub, issuedAt: at, scopes: req.scope, version: req.version };
    d.receipts = d.receipts.filter((r) => r.issuedAt + 120 > at || r.scopes.split(" ").includes("receipt"));
    d.receipts.push(receipt);
    saveDirectory(s, d);
    const row: Access = { permission: req.permission, clientId: c.id, revision: c.revision, who: req.who, sub, receipt: receipt.hash, scope: req.scope, version: req.version };
    writeGrant(s, "access", access, row, exp);
    const jwt = await signIdToken({
      aud: c.id, sub, nonce: req.nonce, auth_time: req.time, exp, access,
      l2: q ? true : undefined, pairwise_id: pair, receipt: release ? proof : undefined,
    });
    recordTrial(s, c.id, req.scope, req.who.account);
    return { id_token: jwt, token_type: "Bearer", access_token: access, expires_in: exp - at, scope: req.scope };
  });
}

async function validAccess(s: Store, auth: Credentials, sub: string, access: string) {
  const d = directory(s);
  const c = authenticate(d, auth.id, auth.secret);
  const row = grant<Access>(s, "access", access);
  matches(c, row);
  ensure(row.permission === await privatePermission(s, c, row.scope, row.who.account), "invalid_grant");
  ensure(accessVersion(s, row.who.account) === row.version && row.sub === sub && d.receipts.some((r) => r.hash === row.receipt && r.sub === sub && r.clientId === c.id && !r.revokedAt), "invalid_grant");
  currentDevice(s, row.who);
  return row;
}

export async function status(auth: Credentials, sub: string, access: string, check: Checker = checkProduction) {
  const s = await read();
  authenticate(directory(s), auth.id, auth.secret);
  try {
    const row = await validAccess(s, auth, sub, access);
    const q = row.scope.split(" ").includes("l2") ? await check(s, row.who) : null;
    const after = await read();
    await validAccess(after, auth, sub, access);
    ensure(!q || (q.expiresAt > seconds() && sameEvidence(s, after, row.who)));
    return { active: true, sub, ...(q && { l2: true }) };
  } catch {
    return { active: false };
  }
}

export function receiptHolder(s: Store, rp: string, ref: string) {
  ensure(validRef(ref), "access_denied", 403);
  return resolveReceipt(s, rp, hash(ref));
}

export async function resolveReceipt(s: Store, rp: string, digest: string) {
  const d = directory(s);
  const receipt = d.receipts.find((r) => r.hash === digest && !r.revokedAt && r.scopes.split(" ").includes("receipt"));
  ensure(receipt, "access_denied", 403);
  const c = liveClient(d, receipt.clientId);
  const holder = d.subjects.find((v) => v.sub === receipt.sub && v.origin === c.origin);
  ensure(c.disclosureRp === rp && holder && receipt.version === accessVersion(s, holder.account) &&
    !s.identities?.[holder.account]?.closedAt && !closing(s, holder.account) && s.accountDeletions?.[holder.account]?.status !== "deleted", "access_denied", 403);
  ensure(receipt.permission === await privatePermission(s, c, receipt.scopes, holder.account), "access_denied", 403);
  return { account: holder.account, origin: c.origin };
}

export async function permissions(account: string) {
  const s = await read();
  if (!s.federation && process.env.CAFECA_FEDERATION !== "private") return [];
  const d = directory(s);
  const version = accessVersion(s, account);
  return d.clients.flatMap((c) => {
    const subject = d.subjects.find((v) => v.account === account.toLowerCase() && v.origin === c.origin);
    if (!subject || !c.active) return [];
    const pending = subject.pendingVersion === version && (subject.pendingUntil ?? 0) > seconds();
    const live = d.receipts.filter((r) => r.clientId === c.id && r.sub === subject.sub && !r.revokedAt &&
      r.version === version && (r.issuedAt + 120 > seconds() || r.scopes.split(" ").includes("receipt")));
    return pending || live.length ? [{ clientId: c.id, name: c.name, origin: c.origin, receipt: live.some((r) => r.scopes.includes("receipt")) }] : [];
  });
}

// Info: (20261224 - Luphia) 與 Passkey 核准共用同一次寫入。撤銷本站待兌換授權碼與所有收據，保留穩定的登入代號。
export function revoke(s: Store, account: string, clientId: string) {
  const d = directory(s);
  const client = d.clients.find((c) => c.id === clientId);
  const subject = d.subjects.find((v) => v.account === account.toLowerCase() && v.origin === client?.origin);
  ensure(client && subject, "invalid_request");
  subject.grantVersion = (subject.grantVersion ?? 0) + 1;
  delete subject.pendingUntil;
  delete subject.pendingVersion;
  for (const r of d.receipts) if (r.clientId === clientId && r.sub === subject.sub) r.revokedAt ??= Date.now();
  saveDirectory(s, d);
  return { ok: true };
}
