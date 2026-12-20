import { submitExecute, type WebAuthnSigInput } from "@/server/borg/relay";
import { handle, HttpError, requireSession } from "@/server/session";
import type { Hex } from "viem";

/** Info: (20261210 - Luphia) POST { id, keyId, sig }：以 Passkey 簽好的操作，由 CAFECA 代送到 BorgChain */
export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const b = (await req.json().catch(() => ({}))) as { id?: string; keyId?: string; sig?: WebAuthnSigInput };
  if (!b.id || !b.keyId || !/^0x[0-9a-fA-F]{64}$/.test(b.keyId) || !b.sig) throw new HttpError(400, "參數錯誤");
  return Response.json(await submitExecute(me, b.id, b.keyId as Hex, b.sig));
});
