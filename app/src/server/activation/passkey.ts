import "server-only";
import { randomBytes } from "node:crypto";
import { p256 } from "@noble/curves/p256";
import { verifyAuthenticationResponse, verifyRegistrationResponse, type RegistrationResponseJSON } from "@simplewebauthn/server";
import { convertCOSEtoPKCS, cose, decodeCredentialPublicKey, isoCBOR } from "@simplewebauthn/server/helpers";
import type { Staff, Store } from "../store";
import { HttpError } from "../http-error";
import { guarded, hashOf, requireCondition, station } from "./trust";

export type StaffKey = Staff["passkeys"][number];
export type Assertion = {
  credentialId: string; authenticatorData: string; clientDataJSON: string; signature: string; userHandle?: string;
};
export const randomToken = () => randomBytes(32).toString("base64url");
const fail = () => new HttpError(401, "Passkey 驗證未通過，請確認裝置及網站來源");
export function siteOrigin(req: Request) {
  const origin = req.headers.get("origin");
  if (guarded()) requireCondition(process.env.CAFECA_STATION && process.env.CALOUD_ENV !== "verify",
    "此站尚未啟用管理員驗證", 403);
  const expected = guarded() ? station().origin : process.env.PUBLIC_ORIGIN?.replace(/\/+$/, "") ?? new URL(req.url).origin;
  const site = URL.parse(expected);
  requireCondition(origin && site && origin === site.origin && origin === expected &&
    (site.protocol === "https:" || (site.protocol === "http:" && site.hostname === "localhost")) &&
    (!req.headers.has("sec-fetch-site") || req.headers.get("sec-fetch-site") === "same-origin"), "請從本站操作", 403);
  return origin;
}

function validBytes(value: unknown, max = 4096): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max &&
    /^[\w-]+$/.test(value) && Buffer.from(value, "base64url").toString("base64url") === value;
}
function topLevel(encoded: string) {
  if (!validBytes(encoded, 5500)) throw fail();
  const data = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  if ((data.crossOrigin !== undefined && data.crossOrigin !== false) || data.topOrigin !== undefined) throw fail();
}

// Info: (20261225 - Luphia) 裝置須回傳完整 attestationObject，伺服器只採信核對過的 ES256 公鑰與憑證識別。
export async function registeredKey(response: RegistrationResponseJSON, origin: string, challenge: string, handle: string): Promise<StaffKey> {
  try {
    if (!validBytes(response.id, 1400) || response.id !== response.rawId || !validBytes(response.response.attestationObject, 43000)) throw fail();
    topLevel(response.response.clientDataJSON);
    const verified = await verifyRegistrationResponse({
      response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: new URL(origin).hostname,
      expectedType: "webauthn.create", supportedAlgorithmIDs: [-7], requireUserPresence: true, requireUserVerification: true,
    });
    if (!verified.verified || !verified.registrationInfo.userVerified) throw fail();
    const { credential } = verified.registrationInfo;
    const key = decodeCredentialPublicKey(credential.publicKey);
    const point = Buffer.from(convertCOSEtoPKCS(credential.publicKey));
    if (credential.id !== response.id || !cose.isCOSEPublicKeyEC2(key) || key.get(3) !== -7 || key.get(-1) !== 1 ||
      point.length !== 65 || point[0] !== 4) throw fail();
    p256.ProjectivePoint.fromHex(point).assertValidity();
    return {
      credentialId: credential.id, qx: "0x" + point.subarray(1, 33).toString("hex"), qy: "0x" + point.subarray(33).toString("hex"),
      publicKey: Buffer.from(credential.publicKey).toString("base64url"), handle, counter: credential.counter,
      label: "Passkey", addedAt: Date.now(),
    };
  } catch { throw fail(); }
}

function publicKey(key: StaffKey) {
  if (key.publicKey) return Buffer.from(key.publicKey, "base64url");
  // Info: (20261225 - Luphia) 僅供已存在的 P-256 人員憑證登入。不得透過此路徑登記公鑰。
  return isoCBOR.encode(new Map<number, number | Uint8Array<ArrayBuffer>>([
    [1, 2], [3, -7], [-1, 1], [-2, Buffer.from(key.qx.slice(2), "hex")], [-3, Buffer.from(key.qy.slice(2), "hex")],
  ]));
}

export async function verifyStaffProof(key: StaffKey, a: Assertion, origin: string, challenge: string) {
  try {
    if (a.credentialId !== key.credentialId || !validBytes(a.credentialId, 1400) || !validBytes(a.authenticatorData) ||
      !validBytes(a.signature, 160) || (a.userHandle != null && key.handle && a.userHandle !== key.handle)) throw fail();
    topLevel(a.clientDataJSON);
    const auth = Buffer.from(a.authenticatorData, "base64url");
    if (auth.length < 37 || (auth[32] & 0x40) || (auth[32] & 0x05) !== 5 || ((auth[32] & 16) && !(auth[32] & 8))) throw fail();
    const result = await verifyAuthenticationResponse({
      response: {
        id: key.credentialId, rawId: key.credentialId, type: "public-key", clientExtensionResults: {},
        response: { clientDataJSON: a.clientDataJSON, authenticatorData: a.authenticatorData, signature: a.signature },
      },
      credential: { id: key.credentialId, publicKey: publicKey(key), counter: key.counter ?? 0 },
      expectedOrigin: origin, expectedRPID: new URL(origin).hostname, expectedType: "webauthn.get",
      expectedChallenge: challenge, requireUserVerification: true,
    });
    if (!result.verified || !result.authenticationInfo.userVerified) throw fail();
    key.counter = result.authenticationInfo.newCounter;
    key.lastUsedAt = Date.now();
  } catch { throw fail(); }
}

export function uniqueKey(s: Store, key: StaffKey) {
  const same = (k: { credentialId?: string; qx: string; qy: string }) => k.credentialId === key.credentialId ||
    (k.qx.toLowerCase() === key.qx && k.qy.toLowerCase() === key.qy);
  requireCondition(!Object.values(s.staff ?? {}).some(st => st.passkeys.some(same)) &&
    !Object.values(s.identityKeys ?? {}).some(keys => Object.values(keys).some(same)), "請建立獨立的管理用 Passkey", 409);
}

type Pending = { at: number; action: string; id: string; challenge: string; origin: string; version: number };
const state = globalThis as typeof globalThis & { __staffProofs?: Map<string, Pending> };
const proofs = state.__staffProofs ??= new Map();

export function proofIssued(nonce: string) {
  const proof = proofs.get(hashOf(nonce));
  requireCondition(proof, "請重新確認此項操作", 409);
  return proof.at;
}

export function staffChallenge(origin: string, action: string, id: string | undefined,
  version: number | undefined, at: number, nonce: string) {
  return Buffer.from(hashOf(["staff", origin, action, id, version, at, nonce]), "hex").toString("base64url");
}

export function newProof(origin: string, action: string, staff?: Staff) {
  const nonce = randomToken(), at = Date.now();
  for (const [key, item] of proofs) if (item.at + 300_000 <= at) proofs.delete(key);
  requireCondition(proofs.size < 512, "請稍後重試", 429);
  const challenge = staffChallenge(origin, action, staff?.id, staff?.sessionVersion, at, nonce);
  proofs.set(hashOf(nonce), { at, action, id: staff?.id ?? "", challenge, origin, version: staff?.sessionVersion ?? 0 });
  return { nonce, challenge };
}

export function takeProof(nonce: string, origin: string, action: string, staff?: Staff) {
  const id = hashOf(nonce);
  const p = proofs.get(id);
  proofs.delete(id);
  requireCondition(p && p.at <= Date.now() && p.at + 300_000 > Date.now() && p.origin === origin &&
    p.action === action && p.id === (staff?.id ?? "") && p.version === (staff?.sessionVersion ?? 0), "請重新確認此項操作", 409);
  return p.challenge;
}
