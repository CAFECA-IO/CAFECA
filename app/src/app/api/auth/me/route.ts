import { destroySession, getSession } from "@/server/session";
import { isClosed } from "@/server/accounts";
import { read } from "@/server/store";

export async function GET() {
  const address = await getSession();
  if (!address) return Response.json({ address: null });
  // Info: (20261208 - Luphia) 已刪除的帳號（久未使用）：清除登入狀態
  if (await isClosed(address)) {
    await destroySession();
    return Response.json({ address: null, closed: true });
  }
  const s = await read();
  return Response.json({ address, handle: s.profiles[address]?.handle ?? null });
}
