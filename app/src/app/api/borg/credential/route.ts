import { issueOwnerCredential } from "@/server/borg/issuer";
import { handle, requireSession } from "@/server/session";

/** Info: (20261210 - Luphia) POST { drone }：為這個 drone 簽發主人身分憑證（主人＝我的主人合約；需實名 L2） */
export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const b = (await req.json().catch(() => ({}))) as { drone?: string };
  return Response.json(await issueOwnerCredential(me, String(b.drone ?? "")), { headers: { "cache-control": "no-store" } });
});
