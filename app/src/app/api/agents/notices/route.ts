import { agentThreads, myNotices, readNotices } from "@/server/agents";
import { handle, requireSession } from "@/server/session";

/**
 * Info: (20261210 - Luphia)
 * 智能代理的通知（在聊天裡顯示，不進小鈴鐺）
 * GET ?threads=1 → { unread, threads }：聊天頁的智能代理清單
 * GET ?agent=&limit= → { unread, notices }：單一智能代理的對話
 * POST { agent?, ids: string[] | "all" } → 標為已讀
 */
export const GET = handle(async (req: Request) => {
  const me = await requireSession();
  const q = new URL(req.url).searchParams;
  if (q.get("threads")) {
    const threads = await agentThreads(me);
    return Response.json({ unread: threads.reduce((n, t) => n + t.unread, 0), threads }, { headers: { "cache-control": "no-store" } });
  }
  const raw = q.get("limit");
  const limit = raw === null ? 50 : Math.max(0, Math.round(Number(raw)) || 0);
  return Response.json(await myNotices(me, limit, q.get("agent") ?? undefined), { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const b = (await req.json().catch(() => ({}))) as { ids?: string[] | "all"; agent?: string };
  const ids = b.ids === "all" ? "all" : Array.isArray(b.ids) ? b.ids.map(String) : [];
  return Response.json({ read: await readNotices(me, ids, typeof b.agent === "string" ? b.agent : undefined) });
});
