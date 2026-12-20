import { enableOwner, ownerChallenge, type EnableProof } from "@/server/borg/relay";
import { publicOwner } from "@/server/borg/owner";
import { handle, requireSession } from "@/server/session";

/**
 * Info: (20261210 - Luphia)
 * 成為 drone 主人（需實名 L2）
 * GET → { challenge }：請會員以這台裝置的 Passkey 簽署
 * POST { challenge, passkey: { keyId, qx, qy }, sig } → 以簽署的 Passkey 為根 Passkey，建立並部署主人合約
 */
export const GET = handle(async () => {
  const me = await requireSession();
  return Response.json(await ownerChallenge(me), { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const b = (await req.json().catch(() => ({}))) as Partial<EnableProof>;
  return Response.json(publicOwner(await enableOwner(me, b as EnableProof)));
});
