import "server-only";
import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import { getAddress, type Address, type Hex } from "viem";
import { read, update } from "./store";
import { checkSession, forgetSession, sessionSeconds, startSession, type Actor } from "./access";
import { env } from "./env";
import { HttpError } from "./http-error";
export { HttpError };

const COOKIE = "cafeca_session";

function key() {
  return new TextEncoder().encode(env.sessionSecret());
}

const CLOSED_MESSAGE = "這個帳號已因長期未使用而刪除。如需繼續使用，請以新的 Passkey 建立數位身分。";

export async function createSession(address: Address, keyId: Hex, loginProof: string) {
  // Info: (20261208 - Luphia) 以動態載入避免循環相依（accounts → drophere → session）
  const accounts = await import("./accounts");
  if (await accounts.isClosed(address)) throw new HttpError(403, CLOSED_MESSAGE);
  await accounts.touchActivity(address, true);
  const current = await sessionActor();
  const session = await update(s => {
    if (current) forgetSession(s, current.sid);
    return startSession(s, address, keyId, loginProof);
  });
  const token = await new SignJWT({ addr: session.address, keyId: session.keyId })
    .setAudience("cafeca-web")
    .setJti(session.sid)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(key());
  const jar = await cookies();
  jar.set(COOKIE, token, { httpOnly: true, sameSite: "lax", path: "/", maxAge: sessionSeconds, secure: secureCookies() });
}

export function secureCookies() {
  return process.env.CAFECA_MODE === "production" || !!process.env.PUBLIC_ORIGIN?.startsWith("https://");
}

export async function destroySession() {
  const current = await sessionActor();
  if (current) await update(s => forgetSession(s, current.sid));
  (await cookies()).delete(COOKIE);
}

export async function sessionActor(): Promise<Actor | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key(), { audience: "cafeca-web", algorithms: ["HS256"] });
    if (!payload.jti || typeof payload.keyId !== "string" || typeof payload.addr !== "string") return null;
    const actor = { address: getAddress(payload.addr), sid: payload.jti, keyId: payload.keyId as Hex };
    checkSession(await read(), actor);
    return actor;
  } catch {
    return null;
  }
}

export async function getSession(): Promise<Address | null> {
  return (await sessionActor())?.address ?? null;
}

export async function requireActor(): Promise<Actor> {
  const actor = await sessionActor();
  if (!actor) throw new HttpError(401, "請先登入");
  return actor;
}

export async function requireSession(): Promise<Address> {
  const a = await getSession();
  if (!a) throw new HttpError(401, "請先登入");
  const accounts = await import("./accounts");
  if (await accounts.isClosed(a)) throw new HttpError(401, CLOSED_MESSAGE);
  await accounts.touchActivity(a);
  return a;
}

/** Info: (20260927 - Luphia) Route Handler 的共用錯誤處理 */
export function handle<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      const message = e instanceof Error ? e.message : String(e);
      if (status >= 500) console.error("[api]", e);
      return Response.json({ error: message }, { status });
    }
  };
}
