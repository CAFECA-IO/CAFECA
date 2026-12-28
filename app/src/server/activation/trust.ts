import "server-only";
import { createHash, createPublicKey, verify } from "node:crypto";
import { HttpError } from "../http-error";

export const hashOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const digestPattern = /^[a-f0-9]{64}$/;
export const signedBytes = (purpose: string, body: unknown) =>
  Buffer.from(JSON.stringify(["CAFECA/activation/2", purpose, body]));
export function webDeployment() {
  const mode = process.env.CAFECA_DEPLOYMENT_MODE;
  requireCondition(!mode || mode === "web-v1", "DEPLOYMENT_MODE_INVALID");
  return mode === "web-v1";
}
export const guarded = () => !!(process.env.CALOUD_ENV || process.env.CAFECA_STATION || process.env.CAFECA_MODE === "production");

// Info: (20261227 - Luphia) 工單與公開鏈上查核只用公開材料。避免工作容器取得網站、紀錄或目錄包裝金鑰。
export const publicWorkerEnvironment = () => !Object.entries(process.env).some(([name, value]) =>
  value && /PRIVATE_KEY|SIGNING_KEY|SESSION_SECRET|VAULT_KEY|PKCS11|SIGNER_KEY|CRON_SECRET|RECORD_SECRET|PILOT_WRAP_KEY|CAFECA_NODE_WRAP|CAFECA_(?:SEAT|READER|DEPLOY_WALLET|REWARD)_WRAP/.test(name));

export function requireCondition(ok: unknown, message = "ACTIVATION_INVALID", status = 422): asserts ok {
  if (!ok) throw new HttpError(status, message);
}

export function exact(value: unknown, fields: string): asserts value is Record<string, unknown> {
  const keys = fields.split(" ");
  requireCondition(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k)), "UNEXPECTED_FIELDS");
}

export function canonicalKey(x: unknown): asserts x is string {
  requireCondition(typeof x === "string" && /^[\w-]{43}$/.test(x) && Buffer.from(x, "base64url").toString("base64url") === x &&
    !Buffer.from(x, "base64url").equals(Buffer.alloc(32)), "TRUST_KEY_INVALID");
}

export type Certificate<T> = { body: T; proofs: string[] };

// Info: (20261225 - Luphia) 信任根來自站外核准的設定。簽署用途、JSON 欄位順序及內容都是證據的一部分。
export function certified<T>(purpose: string, input: unknown, keys: readonly string[]): T {
  exact(input, "body proofs");
  const proofs = input.proofs;
  requireCondition(keys.length > 0 && new Set(keys).size === keys.length && Array.isArray(proofs) &&
    proofs.length === keys.length && new Set(proofs).size === keys.length, "AUTHORITY_REQUIRED", 403);
  const bytes = signedBytes(purpose, input.body);
  for (const x of keys) {
    canonicalKey(x);
    const publicKey = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" });
    requireCondition(proofs.some(sig => typeof sig === "string" && /^[\w-]{86}$/.test(sig) &&
      verify(null, bytes, publicKey, Buffer.from(sig, "base64url"))), "SIGNATURE_REQUIRED", 403);
  }
  return input.body as T;
}

export function decodeSetting(value: string | undefined): unknown {
  requireCondition(value && value.length <= 32_768 && /^[\w-]+$/.test(value), "SETTING_INVALID");
  try { return JSON.parse(Buffer.from(value, "base64url").toString("utf8")); }
  catch { throw new HttpError(422, "SETTING_INVALID"); }
}

export type Station = {
  v: 2; project: string; environment: "staging" | "production"; purpose: "pilot" | "service";
  origin: string; rpId: string; volume: string; generation: number; custodians: [string, string];
};

export function parseStation(value: unknown) {
  exact(value, "v project environment purpose origin rpId volume generation custodians");
  const site = value as Station;
  const url = typeof site.origin === "string" ? URL.parse(site.origin) : null;
  requireCondition(site.v === 2 && ["production", "staging"].includes(site.environment) &&
    ["pilot", "service"].includes(site.purpose) && url?.protocol === "https:" && url.origin === site.origin &&
    url.hostname === site.rpId && site.rpId.includes(".") && !site.rpId.endsWith(".") && site.rpId !== "caloud.tw" &&
    (site.purpose === "pilot" || (site.environment === "production" && !site.rpId.endsWith(".caloud.tw"))) &&
    [site.project, site.volume].every(v => typeof v === "string" && /^[a-z0-9][a-z0-9_-]{2,63}$/.test(v)) &&
    Number.isSafeInteger(site.generation) && site.generation > 0 && Array.isArray(site.custodians) &&
    site.custodians.length === 2 && site.custodians[0] !== site.custodians[1], "STATION_INVALID");
  site.custodians.forEach(canonicalKey);
  return site;
}

export function station() {
  const site = parseStation(decodeSetting(process.env.CAFECA_STATION));
  const e = process.env;
  requireCondition(e.CALOUD_ENV === site.environment && e.PUBLIC_ORIGIN === site.origin && e.CALOUD_ORIGIN === site.origin &&
    /^[a-f0-9]{40}$/.test(e.CALOUD_COMMIT ?? "") && (site.purpose === "pilot" || e.CAFECA_MODE === "production"),
  "STATION_MISMATCH", 503);
  return site;
}

export function preapprovedKey(role: "CONTRACT" | "ACCEPTANCE" | "WORKER") {
  const key = process.env["CAFECA_" + role + "_SIGNER"];
  canonicalKey(key);
  const used = [...station().custodians, ...["CONTRACT", "ACCEPTANCE", "WORKER"]
    .map(r => process.env["CAFECA_" + r + "_SIGNER"]).filter(Boolean)];
  requireCondition(new Set(used).size === used.length, "AUTHORITY_REUSED");
  return key;
}

export function withinWindow(issued: number, expires: number, lifetime: number, now = Date.now()) {
  return Number.isSafeInteger(issued) && issued > 0 && Number.isSafeInteger(expires) && issued <= now &&
    expires > now && expires - issued <= lifetime;
}
