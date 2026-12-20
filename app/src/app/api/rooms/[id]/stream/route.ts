import { handle, HttpError, requireSession } from "@/server/session";
import { DROPHERE, membership } from "@/server/drophere";

export const dynamic = "force-dynamic";

/**
 * Info: (20261208 - Luphia)
 * GET ?token=<聊天 token>&msg=<最後收到的訊息 seq>：轉送 DropHere 的房間事件串流（Server-Sent Events）。
 * EventSource 自動重連時帶的 Last-Event-ID 轉成 last=，補送中斷期間的事件。
 */
export const GET = handle(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const me = await requireSession();
  const { id } = await params;
  await membership(me, id);
  const url = new URL(req.url);
  const token = url.searchParams.get("token") ?? "";
  if (!token) throw new HttpError(401, "缺少聊天 token");
  const q = new URLSearchParams({ token });
  const msg = url.searchParams.get("msg");
  if (msg && /^\d+$/.test(msg)) q.set("msg", msg);
  const last = req.headers.get("last-event-id");
  if (last && /^\d+$/.test(last)) q.set("last", last);

  const upstream = await fetch(`${DROPHERE}/api/v1/room/${id}/chat/stream?${q}`, {
    headers: { accept: "text/event-stream" },
    cache: "no-store",
    signal: req.signal,
  }).catch(() => null);
  if (!upstream) throw new HttpError(502, "無法連線到 DropHere");
  if (!upstream.ok || !upstream.body) {
    // Info: (20261208 - Luphia) 401：聊天 token 過期；EventSource 收到非 200 會停止重連，由前端重新 join
    return new Response(null, { status: upstream.status === 404 ? 404 : 401 });
  }
  return new Response(upstream.body, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" },
  });
});
