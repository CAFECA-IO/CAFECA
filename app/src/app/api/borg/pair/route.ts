import { approvePair, declinePair, myPairRequests, openPair, pairDigestFor } from "@/server/borg/pairing";
import type { WebAuthnSig } from "@/server/passkey-auth/webauthn-verify";
import { memberEndpoint } from "@/server/borg/gateway";
import { HttpError, requireActor, requireSession } from "@/server/session";
import { actionBody, actionOrigin } from "@/server/authorization";
import type { Hex } from "viem";

/**
 * Info: (20261211 - Luphia)
 * 會員端的配對（Borg 配對規格第 2 版 §5）
 * GET → { requests }：方式 A 的加入請求（設定 → 區塊鏈智能代理）
 * POST { action: "open", pair, code? } → 配對資料（方式 B 第一次要帶 QR 的 code，比對後綁定這位會員）
 * POST { action: "digest", pair, passkey: { qx, qy, rpIdHash } } → { digest, owner }（還沒有主人合約時）
 * POST { action: "approve", pair, passkey: { keyId, qx, qy }, sig } → 以 Passkey 同意，簽發主人身分憑證
 * POST { action: "decline", pair } → 拒絕；同一隻 drone 7 天內不再通知
 */
export const GET = memberEndpoint(async () => {
  const me = await requireSession();
  return Response.json({ requests: await myPairRequests(me) }, { headers: { "cache-control": "no-store" } });
});

export const POST = memberEndpoint(async (req: Request) => {
  const actor = await requireActor(), me = actor.address;
  const b = (await actionBody(req)) as { action?: string; pair?: string; code?: string; passkey?: { keyId: Hex; qx: Hex; qy: Hex; rpIdHash?: string }; sig?: WebAuthnSig };
  const pair = typeof b.pair === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(b.pair) ? b.pair : "";
  if (!pair) throw new HttpError(400, "配對編號錯誤");
  switch (b.action) {
    case "open":
      return Response.json(await openPair(me, pair, typeof b.code === "string" ? b.code : undefined));
    case "digest":
      return Response.json(await pairDigestFor(me, pair, b.passkey ?? {}));
    case "approve":
      return Response.json(await approvePair(actor, actionOrigin(req), pair, { passkey: b.passkey, sig: b.sig }));
    case "decline":
      return Response.json(await declinePair(me, pair));
    default:
      throw new HttpError(400, "action 錯誤");
  }
});
