import { ownerDevices } from "@/server/borg/relay";
import { memberEndpoint } from "@/server/borg/gateway";
import { requireSession } from "@/server/session";

/** Info: (20261211 - Luphia) GET → { devices }：這個身分的裝置 Passkey，標示哪些可以管理主人合約 */
export const GET = memberEndpoint(async () => {
  const me = await requireSession();
  return Response.json({ devices: await ownerDevices(me) }, { headers: { "cache-control": "no-store" } });
});
