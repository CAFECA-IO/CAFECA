import { actionBody, actionOrigin } from "@/server/authorization";
import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import { isHex, type Hex } from "viem";
import { env } from "@/server/env";
import { createSession, secureCookies, handle, HttpError } from "@/server/session";
import { newChallenge, recoverFromAssertion, type DeviceAssertion } from "@/server/passkey-auth/device-login";
import { identityIdFor, registerIdentity, rootKeyIdOf } from "@/server/passkey-auth/identities";
import { DEPLOYMENT } from "@/lib/config";
import { publicClient } from "@/server/chain";
import { read } from "@/server/store";
import { takeVerifiedKey } from "@/server/passkey-auth/verified-key";
import { writeAudit } from "@/server/audit";

/**
 * Info: (20261207 - Luphia)
 * 登記身分（資料庫為準，不需要區塊鏈；docs/identity-continuity-plan.md 第 1 階段）
 *   GET  → 挑戰
 *   POST { kind: "v2" | "legacy", passkey: { credentialId, qx, qy, rpIdHash, label? }, assertion? }
 *        持有金鑰的證明：剛以 /api/auth/passkey 驗證過的金鑰（cookie），或對 GET 挑戰的 WebAuthn 斷言。
 * 成功後建立 session；錢包合約可以之後再部署（第一次用到資產時）。
 */
const COOKIE = "cafeca_id_register";
const secret = () => new TextEncoder().encode(env.sessionSecret() + ":id-register");

export const GET = handle(async () => {
  const challenge = newChallenge();
  const token = await new SignJWT({ challenge }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("5m").sign(secret());
  (await cookies()).set(COOKIE, token, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 300, secure: secureCookies() });
  return Response.json({ challenge }, { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const b = await actionBody(req) as {
    kind?: "v2" | "legacy";
    passkey: { credentialId: string; qx: Hex; qy: Hex; rpIdHash: Hex; label?: string };
    assertion?: DeviceAssertion;
  };
  const pk = b.passkey;
  const origin = actionOrigin(req);
  if (typeof pk?.credentialId !== "string" || !/^[a-zA-Z0-9_-]{1,1400}$/.test(pk.credentialId) ||
      (pk.label !== undefined && (typeof pk.label !== "string" || pk.label.length > 100))) throw new HttpError(400, "裝置格式錯誤");
  if (!pk || !isHex(pk.qx) || !isHex(pk.qy) || !isHex(pk.rpIdHash) || pk.qx.length !== 66 || pk.qy.length !== 66) throw new HttpError(400, "金鑰格式錯誤");
  const same = (x: string, y: string) => x.toLowerCase() === y.toLowerCase();

  let proof = "";
  const verified = await takeVerifiedKey();
  if (verified && same(verified.qx, pk.qx) && same(verified.qy, pk.qy) && same(verified.rpIdHash, pk.rpIdHash) && verified.credentialId === pk.credentialId) proof = verified.proof;
  if (!proof && b.assertion) {
    const jar = await cookies();
    const token = jar.get(COOKIE)?.value;
    if (!token) throw new HttpError(400, "挑戰已過期，請再試一次");
    let challenge: string;
    try {
      challenge = ((await jwtVerify(token, secret(), { algorithms: ["HS256"] })).payload as { challenge: string }).challenge;
    } catch {
      throw new HttpError(400, "挑戰已過期，請再試一次");
    }
    jar.delete(COOKIE);
    try {
      const r = recoverFromAssertion(b.assertion, challenge, origin);
      if (r.keys.some((k) => same(k.qx, pk.qx) && same(k.qy, pk.qy)) && same(r.rpIdHash, pk.rpIdHash) && b.assertion.credentialId === pk.credentialId) proof = challenge;
    } catch (e) {
      throw new HttpError(401, e instanceof Error ? e.message : "Passkey 驗證失敗");
    }
  }
  if (!proof) throw new HttpError(401, "請先用這把 Passkey 簽署以證明持有");

  // Info: (20261225 - Luphia) 先驗證持有，再調用節點。提交時在寫入鎖內核對同一版部署。
  const deployment = (await import("@/server/activation/trust")).guarded()
    ? await (await import("@/server/activation/contracts")).requireRegistrationContracts(await read()) : null;
  // Info: (20261211 - Luphia) 新身分：有 ERC-7739 世代的工廠（factory3）時用 v3；這把金鑰在第一代工廠已經有身分（資料庫或鏈上）時沿用 v2
  let kind: "v2" | "legacy" | "v3" = b.kind === "legacy" ? "legacy" : DEPLOYMENT.factory3 ? "v3" : "v2";
  if (kind === "v3") {
    const v2 = identityIdFor("v2", pk.qx, pk.qy);
    const known = v2 && (await read()).identities?.[v2.toLowerCase()];
    const code = v2 && !known ? await publicClient.getCode({ address: v2 }).catch(() => undefined) : undefined;
    if (known || (code && code !== "0x")) kind = "v2";
  }
  let id: `0x${string}`;
  try {
    id = await registerIdentity({ revision: deployment?.version, checked: deployment, kind, qx: pk.qx, qy: pk.qy,
      rpIdHash: pk.rpIdHash, credentialId: pk.credentialId, label: pk.label });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(409, e instanceof Error ? e.message : "無法登記身分");
  }
  await writeAudit({ who: `user:${id}`, action: "identity.register", kind });
  await createSession(id, rootKeyIdOf(pk.qx, pk.qy), proof);
  return Response.json({ address: id, kind });
});
