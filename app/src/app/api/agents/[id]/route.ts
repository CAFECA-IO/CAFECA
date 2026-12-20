import { connectInfo } from "@/server/agents";
import { getSession, handle } from "@/server/session";

/** Info: (20261209 - Luphia) GET：連結頁用的 Agent 公開資料（名稱、負責公司、用途、權限）；已登入時另回傳我目前的授權 */
export const GET = handle(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  return Response.json(await connectInfo(id, await getSession()), { headers: { "cache-control": "no-store" } });
});
