import "server-only";
import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import type { Hex } from "viem";
import { env } from "../env";

/** Info: (20261207 - Luphia) 剛以 WebAuthn 簽章證明持有的金鑰（短效 cookie），讓接下來登記身分時不必再簽一次 */
export type VerifiedKey = { proof: string; credentialId: string; qx: Hex; qy: Hex; keyId: Hex; rpIdHash: Hex; backupEligible: boolean };

const COOKIE = "cafeca_pk_verified";
const secret = () => new TextEncoder().encode(env.sessionSecret() + ":pk-verified");

export async function markVerifiedKey(k: VerifiedKey) {
  const token = await new SignJWT({ ...k }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("10m").sign(secret());
  (await cookies()).set(COOKIE, token, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 600, secure: process.env.CAFECA_MODE === "production" || !!process.env.PUBLIC_ORIGIN?.startsWith("https://") });
}

export async function takeVerifiedKey(): Promise<VerifiedKey | null> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (!token) return null;
  jar.delete(COOKIE);
  try {
    return (await jwtVerify(token, secret(), { algorithms: ["HS256"] })).payload as unknown as VerifiedKey;
  } catch {
    return null;
  }
}
