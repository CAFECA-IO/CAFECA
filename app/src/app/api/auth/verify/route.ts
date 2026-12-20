import { cookies } from "next/headers";
import { jwtVerify } from "jose";
import type { Address, Hex } from "viem";
import { env } from "@/server/env";
import { createSession, handle, HttpError } from "@/server/session";
import { loginHash } from "@/server/login";
import { SIGNATURE_ERROR, verifyAccountSignature } from "@/server/passkey-auth";

/** Info: (20261207 - Luphia) 登入驗證：以鏈下金鑰目錄驗 Passkey 簽章，區塊鏈異常時照常登入（計畫 I-1） */
export const POST = handle(async (req: Request) => {
  const { signature } = (await req.json()) as { signature: Hex };
  const jar = await cookies();
  const token = jar.get("cafeca_login")?.value;
  if (!token) throw new HttpError(400, "登入挑戰已過期");
  const { payload } = await jwtVerify(token, new TextEncoder().encode(env.sessionSecret()));
  const addr = payload.addr as Address;
  const hash = loginHash(addr, payload.nonce as Hex, payload.exp as number);
  const r = await verifyAccountSignature(addr, hash, signature);
  if (!r.ok) {
    const e = SIGNATURE_ERROR[r.reason];
    throw new HttpError(e.status, e.message);
  }
  jar.delete("cafeca_login");
  await createSession(addr);
  return Response.json({ address: addr });
});
