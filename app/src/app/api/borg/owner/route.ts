import { enableOwner } from "@/server/borg/relay";
import { publicOwner } from "@/server/borg/owner";
import { handle, requireSession } from "@/server/session";

/** POST { keyId }：成為 drone 主人：建立並部署主人合約（根 Passkey＝這台裝置的 Passkey；需實名 L2） */
export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const b = (await req.json().catch(() => ({}))) as { keyId?: string };
  return Response.json(publicOwner(await enableOwner(me, b.keyId)));
});
