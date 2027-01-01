import { destroySession, sessionActor } from "@/server/session";
import { isClosed } from "@/server/accounts";
import { read } from "@/server/store";

export async function GET() {
  const actor = await sessionActor();
  const options = { headers: { "Cache-Control": "private, no-store" } };
  if (!actor) return Response.json({ address: null }, options);
  const { address, keyId } = actor;
  // Info: (20261208 - Luphia) 已刪除的帳號（久未使用）：清除登入狀態
  if (await isClosed(address)) {
    await destroySession();
    return Response.json({ address: null, closed: true }, options);
  }
  const s = await read();
  return Response.json({ address, keyId, handle: s.profiles[address]?.handle ?? null,
    ...(actor.trial && { trial: true }) }, options);
}
