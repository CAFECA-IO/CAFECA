import "server-only";
import type { DeviceAssertion } from "../passkey-auth/device-login";
import { read, update, type Store } from "../store";
import { authenticate, liveClient } from "./clients";
import { checkProduction, currentDevice, verifyHolder, type Checker, type Holder } from "./eligibility";
import { signIdToken } from "./tokens";
import {
  aliasFor, directory, ensure, equal, hash, linkCustomer, opaque, open, saveDirectory, seal, subjectFor,
  type Client, type Directory, type Receipt,
} from "./vault";

export type Credentials = { id: string; secret: string };
export const uriPrefix = "urn:ietf:params:oauth:request_uri:";
type RequestData = {
  clientId: string; revision: number; nonce: string; state: string; pkce: string; scope: string; challenge: string;
  link?: { caseRef: string; credentialHash: string };
};
type Code = RequestData & { who: Holder; time: number; grantVersion: number };
type Access = { who: Holder; clientId: string; revision: number; sub: string; receipt: string; scope: string };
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
    "mode", "action", "case_ref", "legacy_proof"]);
  const nonce = p.get("nonce") ?? "", state = p.get("state") ?? "", pkce = p.get("code_challenge") ?? "";
  const scopes = (p.get("scope") ?? "").split(" ");
  ensure((!p.has("client_id") || p.get("client_id") === auth.id) && p.get("response_type") === "code" &&
    p.get("code_challenge_method") === "S256" && validRef(pkce) && validRef(state) && validRef(nonce) && state !== nonce);
  const linking = p.get("action") === "link";
  const caseRef = p.get("case_ref") ?? "", proof = p.get("legacy_proof") ?? "";
  ensure(linking ? p.get("scope") === "openid continuity" && validRef(caseRef) && validRef(proof) && caseRef !== proof :
    !p.has("case_ref") && !p.has("legacy_proof") && !scopes.includes("continuity"), "invalid_scope");
  const link = linking ? { caseRef, credentialHash: hash(proof) } : undefined;
  ensure(scopes.includes("openid") && scopes.every((x) => ["openid", "l2", "pairwise_id", "receipt", "continuity"].includes(x)) &&
    new Set(scopes).size === scopes.length && (!scopes.includes("pairwise_id") || scopes.includes("l2")), "invalid_scope");
  return update((s) => {
    const d = directory(s);
    const c = authenticate(d, auth.id, auth.secret);
    ensure(c.redirect === p.get("redirect_uri"), "invalid_redirect");
    ensure(!scopes.includes("receipt") || canDisclose(s, c), "invalid_scope");
    // Info: (20261222 - Luphia) B 的最低保證由機構及操作決定，尚未驗收前任何路徑均不得用 A 代替。
    ensure(["login", "sensitive", "link"].includes(p.get("action") ?? "") && ["A", "B"].includes(p.get("mode") ?? ""));
    ensure(c.login === "A" && p.get("mode") === "A" && (p.get("action") === "login" || linking), "independent_proof_unavailable", 503);
    ensure(!link || c.history === "existing", "invalid_scope");
    const ref = opaque();
    const scope = scopes.join(" ");
    const challenge = Buffer.from(hash(JSON.stringify(["cafeca-login", d.issuer, c.id, c.revision, c.redirect, "A", p.get("action"),
      scope, nonce, state, pkce, link, ref, opaque()])), "hex").toString("base64url");
    const req: RequestData = { clientId: c.id, revision: c.revision, scope, state, nonce, pkce, challenge, link };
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
  return { name: c.name, origin: c.origin, scope: req.scope, challenge: req.challenge };
}

export async function consent(p: {
  ref: string; clientId: string; approve: boolean; scope: string; assertion?: DeviceAssertion; selected?: string;
}) {
  return update((s) => {
    const req = grant<RequestData>(s, "request", p.ref, true);
    const d = directory(s);
    const c = liveClient(d, p.clientId);
    matches(c, req);
    ensure(p.scope === req.scope && typeof p.approve === "boolean");
    const callback = new URL(c.redirect);
    callback.searchParams.set("state", req.state);
    callback.searchParams.set("iss", d.issuer);
    if (p.approve) {
      ensure(p.assertion, "access_denied", 403);
      const who = verifyHolder(s, p.assertion, req.challenge, p.selected);
      const code = opaque();
      writeGrant(s, "code", code, { ...req, who, time: seconds(), grantVersion: grantVersion(d, c, who) }, seconds() + 60);
      callback.searchParams.set("code", code);
    } else callback.searchParams.set("error", "access_denied");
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
    ensure(grantVersion(d, c, r.who) === r.grantVersion, "invalid_grant");
    ensure(p.get("redirect_uri") === c.redirect &&
      equal(Buffer.from(hash(verifier), "hex").toString("base64url"), r.pkce), "invalid_grant");
    currentDevice(s, r.who);
    return r;
  });
  const scopes = req.scope.split(" ");
  const before = await read();
  const q = scopes.includes("l2") ? await check(before, req.who) : null;
  return update(async (s) => {
    const d = directory(s);
    const c = authenticate(d, auth.id, auth.secret);
    matches(c, req);
    currentDevice(s, req.who);
    ensure(grantVersion(d, c, req.who) === req.grantVersion && seconds() >= req.time &&
      seconds() - req.time < 60 && (!q || sameEvidence(before, s, req.who)), "invalid_grant");
    const subject = subjectFor(d, req.who.account, c.origin);
    const { sub } = subject;
    if (req.link) linkCustomer(d, c, subject, req.link.credentialHash, req.link.caseRef);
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
    const receipt: Receipt = { hash: hash(proof), clientId: c.id, sub, issuedAt: at, scopes: req.scope };
    d.receipts = d.receipts.filter((r) => r.issuedAt + 120 > at || r.scopes.split(" ").includes("receipt"));
    d.receipts.push(receipt);
    saveDirectory(s, d);
    const row: Access = { clientId: c.id, revision: c.revision, who: req.who, sub, receipt: receipt.hash, scope: req.scope };
    writeGrant(s, "access", access, row, exp);
    const jwt = await signIdToken({
      aud: c.id, sub, nonce: req.nonce, auth_time: req.time, exp, access,
      l2: q ? true : undefined, pairwise_id: pair, receipt: release ? proof : undefined, caseRef: req.link?.caseRef,
    });
    return { id_token: jwt, token_type: "Bearer", access_token: access, expires_in: exp - at, scope: req.scope };
  });
}

function validAccess(s: Store, auth: Credentials, sub: string, access: string) {
  const d = directory(s);
  const c = authenticate(d, auth.id, auth.secret);
  const row = grant<Access>(s, "access", access);
  matches(c, row);
  ensure(row.sub === sub && d.receipts.some((r) => r.hash === row.receipt && r.sub === sub && r.clientId === c.id && !r.revokedAt), "invalid_grant");
  currentDevice(s, row.who);
  return row;
}

export async function status(auth: Credentials, sub: string, access: string, check: Checker = checkProduction) {
  const s = await read();
  authenticate(directory(s), auth.id, auth.secret);
  try {
    const row = validAccess(s, auth, sub, access);
    const q = row.scope.split(" ").includes("l2") ? await check(s, row.who) : null;
    const after = await read();
    validAccess(after, auth, sub, access);
    ensure(!q || (q.expiresAt > seconds() && sameEvidence(s, after, row.who)));
    return { active: true, sub, ...(q && { l2: true }) };
  } catch {
    return { active: false };
  }
}

export function receiptHolder(d: Directory, rp: string, ref: string) {
  ensure(validRef(ref), "access_denied", 403);
  return resolveReceipt(d, rp, hash(ref));
}

export function resolveReceipt(d: Directory, rp: string, digest: string) {
  const receipt = d.receipts.find((r) => r.hash === digest && !r.revokedAt && r.scopes.split(" ").includes("receipt"));
  ensure(receipt, "access_denied", 403);
  const c = liveClient(d, receipt.clientId);
  const holder = d.subjects.find((v) => v.sub === receipt.sub && v.origin === c.origin);
  ensure(c.disclosureRp === rp && holder, "access_denied", 403);
  return { account: holder.account, origin: c.origin };
}

export async function permissions(account: string) {
  const s = await read();
  if (!s.federation && !process.env.CAFECA_FEDERATION) return [];
  const d = directory(s);
  const self = new Set(d.subjects.filter((v) => v.account === account.toLowerCase()).map((v) => v.sub));
  return d.clients.flatMap((c) => {
    const live = d.receipts.filter((r) => r.clientId === c.id && self.has(r.sub) && !r.revokedAt &&
      (r.issuedAt + 120 > seconds() || r.scopes.split(" ").includes("receipt")));
    return live.length ? [{ clientId: c.id, name: c.name, origin: c.origin, receipt: live.some((r) => r.scopes.includes("receipt")) }] : [];
  });
}

export async function revoke(account: string, clientId: string) {
  await update((s) => {
    const d = directory(s);
    const client = d.clients.find((c) => c.id === clientId);
    const subject = d.subjects.find((v) => v.account === account.toLowerCase() && v.origin === client?.origin);
    ensure(client && subject, "invalid_request");
    subject.grantVersion = (subject.grantVersion ?? 0) + 1;
    for (const r of d.receipts) if (r.clientId === clientId && r.sub === subject.sub) r.revokedAt ??= Date.now();
    saveDirectory(s, d);
  });
  return { ok: true };
}
