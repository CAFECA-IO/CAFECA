import { reconcileExecution, submitExecute, type WebAuthnSigInput } from "@/server/borg/relay";
import { actionBody, actionOrigin } from "@/server/authorization";
import { memberEndpoint } from "@/server/borg/gateway";
import { HttpError, requireActor } from "@/server/session";
import type { Hex } from "viem";

/** Info: (20261210 - Luphia) POST { id, keyId, sig }：以 Passkey 簽好的操作，由 CAFECA 代送到 BorgChain */
export const POST = memberEndpoint(async (req: Request) => {
  const me = await requireActor();
  const b = (await actionBody(req)) as { id?: string; keyId?: string; sig?: WebAuthnSigInput; check?: string };
  if (b.check && /^0x[0-9a-f]{64}$/.test(b.check)) return Response.json(await reconcileExecution(me, b.check as Hex));
  if (!b.id || !b.keyId || !/^0x[0-9a-fA-F]{64}$/.test(b.keyId) || !b.sig) throw new HttpError(400, "參數錯誤");
  const result = await submitExecute(me, actionOrigin(req), b.id, b.keyId as Hex, b.sig);
  return Response.json(result, { status: result.status === "pending" ? 202 : 200 });
});
