import { agentConversation, readAgentMessages, readNotices, userSendToAgent } from "@/server/agents";
import { handle, HttpError, requireSession } from "@/server/session";

/**
 * Info: (20261211 - Luphia)
 * 與一個智能代理的對話頁（第二期「對話」權限）
 * GET ?agent= → { agent, canReply, items }：通知與訊息依時間排列（讀取後標為已讀）
 * POST { agent, text } → 用戶回覆智能代理（需要「對話」權限）
 */
export const GET = handle(async (req: Request) => {
  const me = await requireSession();
  const agent = new URL(req.url).searchParams.get("agent") ?? "";
  if (!agent) throw new HttpError(400, "缺少 agent");
  const out = await agentConversation(me, agent);
  if (out.items.some((x) => !x.read)) {
    await readNotices(me, "all", agent);
    await readAgentMessages(me, agent);
  }
  return Response.json(out, { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const b = (await req.json().catch(() => ({}))) as { agent?: string; text?: unknown };
  if (!b.agent) throw new HttpError(400, "缺少 agent");
  return Response.json(await userSendToAgent(me, String(b.agent), b.text));
});
