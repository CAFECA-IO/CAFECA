import { handle, requireSession } from "@/server/session";
import { isLinked, startLink } from "@/server/drophere";

/** Info: (20261208 - Luphia) GET：是否已啟用聊天（已連結 DropHere）；POST：開始連結，回傳要讓使用者以 Passkey 簽署的 SignIn 訊息內容 */
export const GET = handle(async () => {
  const me = await requireSession();
  return Response.json({ linked: await isLinked(me) });
});

export const POST = handle(async () => {
  const me = await requireSession();
  return Response.json(await startLink(me));
});
