import { actionBody, actionOrigin } from "@/server/authorization";
import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import type { Address } from "viem";
import { env } from "@/server/env";
import { createSession, secureCookies, handle, HttpError } from "@/server/session";
import {
  accountsForKey,
  newChallenge,
  recoverFromAssertion,
  type DeviceAssertion,
  type RecoveredKey,
} from "@/server/passkey-auth/device-login";
import { legacyAddressOf, legacyEvidence } from "@/server/passkey-auth/legacy";
import { markVerifiedKey } from "@/server/passkey-auth/verified-key";

/**
 * Info: (20261207 - Luphia)
 * 以此裝置的 Passkey 登入（不讀區塊鏈；計畫 I-1）。
 *   GET  → 取得挑戰
 *   POST { assertion } → 找到身分就直接登入；兩個候選公鑰無法分辨時回 { next: "sign-again", challenge }，
 *                        請使用者用同一把 Passkey 再簽一次，取兩次還原的交集；
 *                        確認公鑰但資料庫沒有身分時回 { orphan }，可沿用同一把私鑰建立身分。
 */
const COOKIE = "cafeca_pk_login";
const secret = () => new TextEncoder().encode(env.sessionSecret() + ":pk-login");
type State = { challenge: string; credentialId?: string; keys?: RecoveredKey[] };

async function issue(state: State) {
  const token = await new SignJWT(state).setProtectedHeader({ alg: "HS256" }).setExpirationTime("5m").sign(secret());
  (await cookies()).set(COOKIE, token, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 300, secure: secureCookies() });
}

export const GET = handle(async () => {
  const challenge = newChallenge();
  await issue({ challenge });
  return Response.json({ challenge }, { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const { assertion } = await actionBody(req) as { assertion: DeviceAssertion };
  if (!assertion || typeof assertion.credentialId !== "string" || !/^[a-zA-Z0-9_-]{1,1400}$/.test(assertion.credentialId)) throw new HttpError(400, "Passkey 格式錯誤");
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (!token) throw new HttpError(400, "登入挑戰已過期，請再試一次");
  let st: State;
  try {
    st = (await jwtVerify(token, secret(), { algorithms: ["HS256"] })).payload as unknown as State;
  } catch {
    throw new HttpError(400, "登入挑戰已過期，請再試一次");
  }
  const origin = actionOrigin(req);
  if (st.credentialId && st.credentialId !== assertion.credentialId) throw new HttpError(400, "請使用同一把 Passkey");

  let r: ReturnType<typeof recoverFromAssertion>;
  try {
    r = recoverFromAssertion(assertion, st.challenge, origin);
  } catch (e) {
    throw new HttpError(401, e instanceof Error ? e.message : "Passkey 驗證失敗");
  }
  jar.delete(COOKIE);

  // Info: (20261207 - Luphia) 第二次簽章：與第一次還原的候選取交集
  const candidates = st.keys ? r.keys.filter((k) => st.keys!.some((p) => p.qx === k.qx && p.qy === k.qy)) : r.keys;
  const passkeyOf = (k: RecoveredKey) => ({
    credentialId: assertion.credentialId,
    qx: k.qx,
    qy: k.qy,
    keyId: k.keyId,
    rpIdHash: r.rpIdHash,
    backupEligible: r.backupEligible,
  });

  const matches: { key: RecoveredKey; accounts: Address[] }[] = [];
  for (const k of candidates) {
    const accounts = await accountsForKey(k);
    if (accounts.length) matches.push({ key: k, accounts });
  }
  if (matches.length === 1) {
    const { key: k, accounts } = matches[0];
    await createSession(accounts[0], k.keyId, st.challenge);
    return Response.json({ address: accounts[0], others: accounts.slice(1), passkey: passkeyOf(k) });
  }
  if (candidates.length === 1) {
    // Info: (20261207 - Luphia) 資料庫沒有身分：若是 Boltchain 時期的根金鑰，可在本鏈以舊工廠回到原本的身分地址
    const k = candidates[0];
    const legacy = legacyAddressOf(k.qx, k.qy);
    // Info: (20261207 - Luphia) 已證明持有這把金鑰：10 分鐘內可直接用它登記身分（/api/identity/register），不必再簽一次
    await markVerifiedKey({ ...passkeyOf(k), proof: st.challenge });
    return Response.json({ orphan: passkeyOf(k), legacy: legacy ? { address: legacy, data: await legacyEvidence(legacy) } : null });
  }
  if (st.keys) throw new HttpError(400, "無法確認這把 Passkey 的公鑰，請再試一次");

  const challenge = newChallenge();
  await issue({ challenge, credentialId: assertion.credentialId, keys: r.keys });
  return Response.json({ next: "sign-again", challenge });
});
