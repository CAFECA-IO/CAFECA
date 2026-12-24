import "server-only";
import { calculateJwkThumbprint, importJWK, jwtVerify } from "jose";
import { disclosureSigner, loginSigner, type P256Signer } from "../keys";
import { ensure, hash, issuer } from "./vault";

async function signingKey(signer: P256Signer) {
  const { x, y } = await signer.publicXY();
  const publicKey = { kty: "EC", crv: "P-256", x: Buffer.from(x).toString("base64url"), y: Buffer.from(y).toString("base64url") };
  return { ...publicKey, kid: await calculateJwkThumbprint(publicKey), alg: "ES256", use: "sig" };
}

async function loginKeys() {
  const signer = loginSigner();
  ensure(signer, "temporarily_unavailable", 503);
  const current = await signingKey(signer);
  const next = loginSigner(true);
  const keys = next ? [current, await signingKey(next)] : [current];
  const disclosure = disclosureSigner();
  const other = disclosure && await signingKey(disclosure);
  ensure(new Set(keys.map((k) => k.kid)).size === keys.length && !keys.some((k) => k.kid === other?.kid), "key_reused", 503);
  return { signer, keys };
}

export async function jwks() {
  const { keys } = await loginKeys();
  return { keys: [keys[0]], cafeca_active_kid: keys[0].kid, cafeca_next_keys: keys.slice(1) };
}

export function discovery() {
  const site = issuer();
  return {
    issuer: site, authorization_endpoint: site + "/authorize", token_endpoint: site + "/api/federation/token",
    pushed_authorization_request_endpoint: site + "/api/federation/par", require_pushed_authorization_requests: true,
    jwks_uri: site + "/api/federation/jwks", cafeca_status_endpoint: site + "/api/federation/status",
    cafeca_disclosure_jwks_uri: site + "/api/federation/disclosure-keys",
    response_types_supported: ["code"], grant_types_supported: ["authorization_code"],
    id_token_signing_alg_values_supported: ["ES256"], subject_types_supported: ["pairwise"],
    token_endpoint_auth_methods_supported: ["client_secret_basic"], code_challenge_methods_supported: ["S256"],
    scopes_supported: ["openid", "l2", "pairwise_id", "receipt", "continuity"], cafeca_modes_supported: ["A"],
  };
}

export type TokenData = {
  aud: string; sub: string; nonce: string; l2?: true; pairwise_id?: string; receipt?: string;
  auth_time: number; exp: number; access: string; caseRef?: string;
};

export async function signIdToken(p: TokenData) {
  const { signer, keys: [jwk] } = await loginKeys();
  const now = Math.floor(Date.now() / 1000);
  ensure(p.exp > now && p.exp <= now + 120, "invalid_grant");
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const protectedHeader = b64({ alg: "ES256", kid: jwk.kid, typ: "cafeca-id+jwt" });
  // Info: (20261222 - Luphia) 僅列舉允許的欄位，不展開個人、錢包、鏈上狀態或授權物件。
  const payload = b64({
    iss: issuer(), aud: p.aud, sub: p.sub, nonce: p.nonce, auth_time: p.auth_time, iat: now, exp: p.exp,
    mode: "A", action: p.caseRef ? "link" : "login", case_ref: p.caseRef, l2: p.l2, pairwise_id: p.pairwise_id, receipt: p.receipt,
    at_hash: Buffer.from(hash(p.access).slice(0, 32), "hex").toString("base64url"),
  });
  const input = protectedHeader + "." + payload;
  const sig = await signer.signSha256(Buffer.from(input));
  const jwt = input + "." + Buffer.from(sig).toString("base64url");
  await jwtVerify(jwt, await importJWK(jwk), { algorithms: ["ES256"], typ: "cafeca-id+jwt", issuer: issuer(), audience: p.aud });
  return jwt;
}
