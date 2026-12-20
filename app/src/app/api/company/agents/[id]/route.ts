import { deleteAgent, rotateAgentSecret, updateAgent } from "@/server/agents";
import { handle, HttpError, requireSession } from "@/server/session";

type Ctx = { params: Promise<{ id: string }> };

/** Info: (20261209 - Luphia) PATCH { name?, purpose?, homepage?, redirectUris?, scopes?, status?: "active" | "disabled" } → 更新 */
export const PATCH = handle(async (req: Request, { params }: Ctx) => {
  const me = await requireSession();
  const { id } = await params;
  const b = (await req.json().catch(() => ({}))) as { name?: string; purpose?: string; homepage?: string; redirectUris?: string[]; scopes?: string[]; status?: string };
  if (b.status !== undefined && b.status !== "active" && b.status !== "disabled") throw new HttpError(400, "status 錯誤");
  return Response.json(await updateAgent(me, id, { ...b, status: b.status as "active" | "disabled" | undefined }));
});

/** Info: (20261209 - Luphia) POST { action: "rotate-secret" } → 新的 clientSecret（舊的立即失效） */
export const POST = handle(async (req: Request, { params }: Ctx) => {
  const me = await requireSession();
  const { id } = await params;
  const b = (await req.json().catch(() => ({}))) as { action?: string };
  if (b.action !== "rotate-secret") throw new HttpError(400, "action 錯誤");
  return Response.json(await rotateAgentSecret(me, id), { headers: { "cache-control": "no-store" } });
});

/** Info: (20261209 - Luphia) DELETE → 刪除 Agent：所有用戶的授權失效 */
export const DELETE = handle(async (_req: Request, { params }: Ctx) => {
  const me = await requireSession();
  const { id } = await params;
  await deleteAgent(me, id);
  return Response.json({ ok: true });
});
