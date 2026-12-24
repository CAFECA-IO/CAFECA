import type { Hex } from "viem";
import type { Proof } from "@/lib/authorization";
import { handle, requireActor } from "@/server/session";
import { applyKeyChange } from "@/server/passkey-auth/enrollment";
import { actionBody, actionOrigin, insist } from "@/server/authorization";
import { update } from "@/server/store";
import { writeAudit } from "@/server/audit";

export const POST = handle(async (req: Request) => {
  const actor = await requireActor();
  const { action, keyId, pair, proof } = await actionBody(req);
  const origin = actionOrigin(req);
  insist((action === "add" || action === "remove") && typeof keyId === "string" &&
    /^0x[0-9a-f]{64}$/.test(keyId) && (action !== "add" || typeof pair === "string"), "裝置變更格式錯誤");
  await update(s => applyKeyChange(s, actor, origin, action, keyId as Hex, typeof pair === "string" ? pair : "", proof as Proof));
  await writeAudit({ who: `user:${actor.address}`, action: `identity.key.${action}`, keyId, approvedBy: actor.keyId });
  return Response.json({ ok: true });
});
