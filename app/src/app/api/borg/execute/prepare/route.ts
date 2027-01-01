import { prepareExecute, type ExecAction } from "@/server/borg/relay";
import { actionBody, actionOrigin } from "@/server/authorization";
import { memberEndpoint } from "@/server/borg/gateway";
import { HttpError, requireActor } from "@/server/session";

/**
 * Info: (20261211 - Luphia)
 * POST { kind, … }：組好一個主人合約操作，回傳要以 Passkey 簽的摘要（10 分鐘內有效）
 * kind：fund { drone, amount }、reclaim { drone, amount }、add-passkey { qx, qy, rpIdHash }、remove-passkey { keyId }
 */
export const POST = memberEndpoint(async (req: Request) => {
  const me = await requireActor();
  const b = (await actionBody(req)) as Record<string, string>;
  const kinds = ["fund", "reclaim", "add-passkey", "remove-passkey"];
  if (!kinds.includes(b.kind)) throw new HttpError(400, "kind 錯誤");
  return Response.json(await prepareExecute(me, actionOrigin(req), b as unknown as ExecAction));
});
