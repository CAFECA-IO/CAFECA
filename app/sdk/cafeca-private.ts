import { createHash, randomBytes } from "node:crypto";
import { calculateJwkThumbprint, createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";

/**
 * Info: (20261222 - Luphia) 僅在機構後端執行。attempt 由該次瀏覽器的伺服器工作階段保管，
 * 回呼時以 state 在同一工作階段原子取出並刪除，禁止接受前端自行提供的 attempt 或發行者。
 */
export type Institution = { issuer: string; clientId: string; secret: string; redirect: string };
export type Permissions = { l2?: boolean; pairwise?: boolean; receipt?: boolean };
export type Attempt = {
  issuer: string; clientId: string; redirect: string; verifier: string; state: string; nonce: string; scope: string; expires: number;
  caseRef?: string;
};
const ref = () => randomBytes(32).toString("base64url");
const sha = (s: string) => createHash("sha256").update(s).digest();
const opaque = (v: unknown): v is string => typeof v === "string" && /^[\w-]{43}$/.test(v);
function requireValid(value: unknown): asserts value {
  if (!value) throw new Error("CAFECA 驗證未通過");
}
function onlyFields(data: unknown, names: string[]) {
  requireValid(data && typeof data === "object" && !Array.isArray(data) &&
    Object.keys(data).length === names.length && names.every((key) => Object.hasOwn(data, key)));
}
function checkConfig(config: Institution) {
  const { issuer, redirect, clientId, secret } = config;
  const u = new URL(redirect);
  requireValid(new URL(issuer).origin === issuer && issuer.startsWith("https://") &&
    u.protocol === "https:" && u.origin + u.pathname === redirect && /^cl_[\w-]{43}$/.test(clientId) && opaque(secret));
}

async function backend(c: Institution, path: string, form?: Record<string, string>) {
  checkConfig(c);
  const r = await fetch(c.issuer + "/api/federation/" + path, {
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000),
    ...(form && { method: "POST", headers: { authorization: "Basic " + Buffer.from(c.clientId + ":" + c.secret).toString("base64") },
      body: new URLSearchParams(form) }),
  });
  requireValid(r.ok && r.headers.get("content-type")?.startsWith("application/json"));
  return r.json();
}

export async function beginLogin(c: Institution, want: Permissions = {}) {
  const scope = ["openid", (want.l2 || want.pairwise) && "l2", want.pairwise && "pairwise_id", want.receipt && "receipt"].filter(Boolean).join(" ");
  return begin(c, scope);
}

// Info: (20261222 - Luphia) 限機構後端已驗證過的舊會員。每個舊會員保存獨立隨機案件代號，禁止由姓名或地址產生。
export const newContinuityCase = () => ref();
export function beginContinuity(c: Institution, caseRef: string, originalCredentialSignature: string) {
  requireValid(opaque(caseRef) && /^0x[0-9a-f]{130}$/i.test(originalCredentialSignature));
  const proof = sha("CAFECA/continuity/v1/" + originalCredentialSignature.toLowerCase()).toString("base64url");
  return begin(c, "openid continuity", { caseRef, proof });
}

async function begin(c: Institution, scope: string, link?: { caseRef: string; proof: string }) {
  const attempt: Attempt = {
    issuer: c.issuer, clientId: c.clientId, redirect: c.redirect, nonce: ref(), state: ref(), verifier: ref(), scope, expires: Date.now() + 300_000,
    caseRef: link?.caseRef,
  };
  const data = await backend(c, "par", {
    redirect_uri: c.redirect, client_id: c.clientId, response_type: "code", state: attempt.state, nonce: attempt.nonce, scope,
    code_challenge_method: "S256", code_challenge: sha(attempt.verifier).toString("base64url"), mode: "A",
    ...(link ? { action: "link", legacy_proof: link.proof, case_ref: link.caseRef } : { action: "login" }),
  });
  onlyFields(data, ["request_uri", "expires_in"]);
  requireValid(/^urn:ietf:params:oauth:request_uri:[\w-]{43}$/.test(data.request_uri) && Number.isSafeInteger(data.expires_in) &&
    data.expires_in > 0 && data.expires_in <= 240);
  return { attempt, url: c.issuer + "/authorize?" + new URLSearchParams({ client_id: c.clientId, request_uri: data.request_uri }) };
}

export async function verifyLogin(jwt: string, access: string, a: Attempt, keys: JSONWebKeySet & { cafeca_active_kid: string }) {
  const now = Math.floor(Date.now() / 1000);
  requireValid(opaque(access) && a.expires > Date.now() && opaque(a.nonce) && keys.keys.length === 1 &&
    opaque(keys.cafeca_active_kid) && keys.keys[0].kid === keys.cafeca_active_kid);
  const { payload: p, protectedHeader: h } = await jwtVerify(jwt, createLocalJWKSet(keys), {
    typ: "cafeca-id+jwt", algorithms: ["ES256"], issuer: a.issuer, audience: a.clientId, maxTokenAge: 120,
    requiredClaims: ["iat", "exp", "sub", "auth_time", "nonce", "mode", "action", "at_hash"],
  });
  const jwk = keys.keys.find((key) => key.kid === h.kid);
  requireValid(jwk && jwk.kty === "EC" && jwk.crv === "P-256" && jwk.use === "sig" && jwk.alg === "ES256" &&
    !jwk.d && h.kid === await calculateJwkThumbprint(jwk) &&
    Object.keys(h).every((k) => ["alg", "kid", "typ"].includes(k)));
  const scopes = a.scope.split(" ");
  const allowed = ["iss", "aud", "sub", "iat", "exp", "auth_time", "nonce", "mode", "action", "at_hash"];
  if (scopes.includes("continuity")) {
    requireValid(a.scope === "openid continuity" && opaque(a.caseRef) && p.action === "link" && p.case_ref === a.caseRef);
    allowed.push("case_ref");
  } else requireValid(!a.caseRef && p.action === "login");
  for (const key of ["l2", "pairwise_id", "receipt"]) if (scopes.includes(key)) allowed.push(key);
  requireValid(Object.keys(p).every((k) => allowed.includes(k)) && p.aud === a.clientId && p.nonce === a.nonce && opaque(p.sub) &&
    p.mode === "A" && p.at_hash === sha(access).subarray(0, 16).toString("base64url") &&
    typeof p.iat === "number" && typeof p.exp === "number" && typeof p.auth_time === "number" &&
    [p.iat, p.exp, p.auth_time].every(Number.isSafeInteger) && p.exp - p.iat <= 120 && p.iat <= now &&
    p.auth_time <= p.iat && p.auth_time > p.iat - 60 &&
    (!scopes.includes("l2") || p.l2 === true) &&
    (!scopes.includes("pairwise_id") || (p.l2 === true && typeof p.pairwise_id === "string" && /^0x[a-f0-9]{64}$/i.test(p.pairwise_id))) &&
    (!scopes.includes("receipt") || opaque(p.receipt)));
  return { issuer: a.issuer, sub: p.sub, expires: p.exp, l2: p.l2 === true, pairwise_id: p.pairwise_id as string | undefined,
    receipt: p.receipt as string | undefined, caseRef: a.caseRef };
}

export async function finishLogin(c: Institution, callbackUrl: string, take: (state: string) => Promise<Attempt | null>) {
  checkConfig(c);
  const u = new URL(callbackUrl);
  const p = u.searchParams;
  const state = p.get("state");
  requireValid(!u.username && !u.password && u.origin + u.pathname === c.redirect && !u.hash &&
    p.size === 3 && p.get("iss") === c.issuer && opaque(state));
  const a = await take(state);
  const code = p.get("code");
  requireValid(a && a.issuer === c.issuer && a.clientId === c.clientId && a.redirect === c.redirect && state === a.state &&
    a.expires > Date.now() && opaque(code));
  const t = await backend(c, "token", { code, code_verifier: a.verifier, redirect_uri: a.redirect, grant_type: "authorization_code" });
  onlyFields(t, ["id_token", "access_token", "token_type", "scope", "expires_in"]);
  requireValid(t.token_type === "Bearer" && t.scope === a.scope && opaque(t.access_token) &&
    Number.isSafeInteger(t.expires_in) && t.expires_in > 0 && t.expires_in <= 120);
  const verified = await verifyLogin(t.id_token, t.access_token, a, await backend(c, "jwks"));
  return { ...verified, access: t.access_token as string };
}

export async function currentL2(c: Institution, sub: string, access: string) {
  requireValid(opaque(sub) && opaque(access));
  const r = await backend(c, "status", { sub, access_token: access });
  if (r.active !== true || r.l2 !== true) return false;
  onlyFields(r, ["active", "l2", "sub"]);
  return r.active === true && r.sub === sub && r.l2 === true;
}
