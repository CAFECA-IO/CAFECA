import { acceptTerms, termsStatus } from "@/server/terms";
import { actionBody, actionOrigin } from "@/server/authorization";
import { handle, HttpError, requireActor, requireSession } from "@/server/session";

/** Info: (20261004 - Luphia) GET → 目前條款版本與我是否已同意；POST { version, signature } → 以 Passkey 同意（ERC-1271） */
export const GET = handle(async () => Response.json(await termsStatus(await requireSession("identity"))));

export const POST = handle(async (req: Request) => {
  const actor = await requireActor("identity");
  const b = await actionBody(req) as { version?: string; signature?: string };
  if (typeof b.version !== "string" || typeof b.signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(b.signature)) throw new HttpError(400, "參數錯誤");
  await acceptTerms(actor, actionOrigin(req), b.version, b.signature as `0x${string}`);
  return Response.json({ ok: true });
});
