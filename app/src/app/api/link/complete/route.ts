import { keyringFor } from "@/server/keyring-gen";
import { KeyClass } from "@/lib/config";
import { keyringValidatorAbi } from "@/lib/contracts/abis";
import { publicClient } from "@/server/chain";
import { handle, requireActor } from "@/server/session";
import { actionBody, actionOrigin, insist } from "@/server/authorization";
import { read, update } from "@/server/store";
import { inspectEnrollment } from "@/server/passkey-auth/enrollment";

// Info: (20261224 - Luphia) 僅用於需要卡片等鏈上核准的裝置。目的身分來自登入，不能由連結指定。
export const POST = handle(async (req: Request) => {
  const actor = await requireActor();
  const { id } = await actionBody(req);
  const origin = actionOrigin(req);
  insist(typeof id === "string", "缺少配對編號");
  const { p, kid } = inspectEnrollment(await read(), actor, origin, id);
  const key = await publicClient.readContract({ address: await keyringFor(actor.address), abi: keyringValidatorAbi,
    functionName: "getKey", args: [actor.address, kid] }).catch(() => null);
  insist(key, "暫時無法確認鏈上權限，請稍後再試", 503);
  insist(key.keyClass === KeyClass.DAILY && key.rpIdHash.toLowerCase() === p.rpIdHash, "尚未完成鏈上裝置核准", 409);
  await update(s => {
    const verified = inspectEnrollment(s, actor, origin, id);
    insist(verified.kid === kid && !s.identityKeys?.[actor.address.toLowerCase()]?.[kid]?.revokedAt, "憑證已變更或撤銷", 409);
    verified.p.address = actor.address;
  });
  return Response.json({ ok: true });
});
