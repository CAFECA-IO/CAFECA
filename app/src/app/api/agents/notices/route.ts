import { myNotices, readNotices } from "@/server/agents";
import { borgConfig } from "@/server/borg/config";
import { handle, requireSession } from "@/server/session";

/**
 * AI Agent 的通知（收件匣）
 * GET → { unread, notices }
 * POST { ids: string[] | "all" } → 標為已讀
 */
export const GET = handle(async (req: Request) => {
  const me = await requireSession();
  const raw = new URL(req.url).searchParams.get("limit");
  const limit = raw === null ? 50 : Math.max(0, Math.round(Number(raw)) || 0);
  const out = await myNotices(me, limit);
  if ((await borgConfig()).enabled) {
    // Borg drone 的警戒（生存紅色、需要確認、停止對話）也列在「通知」
    const { droneAlerts } = await import("@/server/borg/drones");
    const alerts = await droneAlerts(me);
    out.unread += alerts.filter((a) => !a.readAt).length;
    out.notices = [
      ...out.notices,
      ...alerts.map((a) => ({
        id: a.id,
        title: "drone 需要你處理",
        body: a.text,
        url: null,
        importance: "important" as const,
        createdAt: a.at,
        read: !!a.readAt,
        agent: { id: `drone:${a.drone}`, name: `drone ${a.drone.slice(0, 6)}…${a.drone.slice(-4)}`, company: "你自己的 Borg drone" },
      })),
    ]
      .sort((x, y) => y.createdAt - x.createdAt)
      .slice(0, Math.max(limit, 0));
  }
  return Response.json(out, { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const b = (await req.json().catch(() => ({}))) as { ids?: string[] | "all" };
  const ids = b.ids === "all" ? "all" : Array.isArray(b.ids) ? b.ids.map(String) : [];
  let n = await readNotices(me, ids);
  if ((await borgConfig()).enabled) {
    const { update } = await import("@/server/store");
    n += await update((s) => {
      let c = 0;
      for (const m of Object.values(s.borgMessages ?? {}))
        if (m.alert && !m.readAt && m.account === me.toLowerCase() && (ids === "all" || ids.includes(m.id))) {
          m.readAt = Date.now();
          c++;
        }
      return c;
    });
  }
  return Response.json({ read: n });
});
