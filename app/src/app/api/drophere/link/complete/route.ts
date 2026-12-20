import type { SignInResponse } from "@/lib/signin";
import { handle, requireSession } from "@/server/session";
import { finishLink } from "@/server/drophere";

/** Info: (20261208 - Luphia) POST <SignInResponse>：以使用者簽好的結果登入 DropHere 並建立存取金鑰 */
export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  await finishLink(me, (await req.json().catch(() => null)) as SignInResponse);
  return Response.json({ linked: true });
});
