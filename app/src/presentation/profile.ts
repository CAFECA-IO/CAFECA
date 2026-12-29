import { base64url } from "jose";

export const DOC = "io.cafeca.proof.1";
export const FIELD = "io.cafeca.fact.1";
export const INTENT = "io.cafeca.request.1";
export const WINDOW_MS = 90_000;
export const DAY = 86_400_000;
export const SIZE = 131072;
export const MAX_BUNDLE = 48_000;

export const subjects = {
  age_over_18: { label: "年滿 18 歲", purpose: "活動入場", excluded: "姓名、生日、照片、證號和帳戶地址" },
  verified_name: { label: "經核實姓名", purpose: "核對領件人", excluded: "生日、照片、證號和帳戶地址" },
} as const;
export type Fact = keyof typeof subjects;
export const facts: Fact[] = ["age_over_18", "verified_name"];
export type PublicPoint = { kty: "EC"; crv: "P-256"; x: string; y: string };
export type Reason = "invalid" | "unknown" | "stale" | "expired" | "revoked" | "used" | "clock" | "scope" | "unlock" | "mismatch" | "storage" | "rollback";
export class ProofError extends Error {
  constructor(readonly reason: Reason) { super(reason); }
}
export function ensure(ok: unknown, reason: Reason = "invalid"): asserts ok {
  if (!ok) throw new ProofError(reason);
}
export function exact(value: unknown, names: string): asserts value is Record<string, unknown> {
  ensure(typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype);
  const keys = names.split(" ");
  ensure(Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k)));
}
export function isFact(v: unknown): v is Fact {
  return v === "age_over_18" || v === "verified_name";
}

export const utf8 = (s: string) => new TextEncoder().encode(s);
export const enc = (b: Uint8Array) => base64url.encode(b);
export function dec(v: unknown, limit = 8192): Uint8Array<ArrayBuffer> {
  ensure(typeof v === "string" && v.length > 0 && v.length <= limit && /^[A-Za-z0-9_-]+$/.test(v));
  const data = new Uint8Array(base64url.decode(v));
  ensure(enc(data) === v);
  return data;
}
export const random = (size = 32) => crypto.getRandomValues(new Uint8Array(size));
export async function sha256(input: Uint8Array | string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", typeof input === "string" ? utf8(input) : new Uint8Array(input)));
}
export async function fingerprint(bytes: Uint8Array | string) {
  return Array.from(await sha256(bytes), b => b.toString(16).padStart(2, "0")).join("");
}
export function text(bytes: Uint8Array) {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
export function parseJSON(value: string, max = MAX_BUNDLE): unknown {
  ensure(value.length > 0 && value.length <= max);
  return JSON.parse(value);
}
export function validName(value: unknown): value is string {
  return typeof value === "string" && value === value.trim() && value.length <= 60 &&
    /^[\p{L}][\p{L}\p{M} .’'·・-]*$/u.test(value) && value.normalize("NFC") === value;
}

export function point(value: JsonWebKey): PublicPoint {
  const { kty, crv, x, y } = value;
  ensure(kty === "EC" && crv === "P-256" && typeof x === "string" && typeof y === "string");
  ensure(dec(x, 43).length === 32 && dec(y, 43).length === 32);
  return { kty, crv, x, y };
}
export function publicPoint(value: unknown): PublicPoint {
  exact(value, "kty crv x y");
  return point(value);
}
export const ec = { name: "ECDSA", namedCurve: "P-256" };
export const es = { name: "ECDSA", hash: "SHA-256" };
export const verificationKey = (key: JsonWebKey) => crypto.subtle.importKey("jwk", point(key), ec, false, ["verify"]);
export async function localSigner() {
  const keys = await crypto.subtle.generateKey(ec, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", keys.privateKey);
  return { publicKey: point(jwk), jwk };
}

export async function signingKey(jwk: JsonWebKey) {
  return crypto.subtle.importKey("jwk", jwk, ec, false, ["sign"]);
}
