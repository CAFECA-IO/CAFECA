import { handle, requireSession } from "@/server/session";
import { mySystemNotices, readSystemNotices } from "@/server/system-notices";

/**
 * Info: (20261210 - Luphia)
 * 系統通知（小鈴鐺）
 * GET ?limit= → { unread, notices }
 * POST { ids: string[] | "all" } → 標為已讀
 */
export const GET = handle(async (req: Request) => {
  const me = await requireSession();
  const raw = new URL(req.url).searchParams.get("limit");
  const limit = raw === null ? 50 : Math.max(0, Math.round(Number(raw)) || 0);
  return Response.json(await mySystemNotices(me, limit), { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  const b = (await req.json().catch(() => ({}))) as { ids?: string[] | "all" };
  const ids = b.ids === "all" ? "all" : Array.isArray(b.ids) ? b.ids.map(String) : [];
  return Response.json({ read: await readSystemNotices(me, ids) });
});
