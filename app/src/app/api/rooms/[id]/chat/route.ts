import { handle, HttpError, requireSession } from "@/server/session";
import { membership, roomApi, touchRoom } from "@/server/drophere";

const tokenOf = (req: Request) => req.headers.get("x-chat-token") ?? "";

/** Info: (20261208 - Luphia) POST { text } 或 { location, text? }：送出訊息（標頭 x-chat-token） */
export const POST = handle(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const me = await requireSession();
  const { id } = await params;
  await membership(me, id);
  const b = (await req.json().catch(() => ({}))) as { text?: unknown; location?: { lat?: unknown; lng?: unknown; accuracy?: unknown } };
  const text = typeof b.text === "string" ? b.text.slice(0, 1000) : undefined;
  let body: Record<string, unknown>;
  if (b.location) {
    const { lat, lng, accuracy } = b.location;
    if (typeof lat !== "number" || typeof lng !== "number") throw new HttpError(400, "位置格式錯誤");
    body = { location: { lat, lng, ...(typeof accuracy === "number" ? { accuracy } : {}) }, ...(text ? { text } : {}) };
  } else {
    if (!text?.trim()) throw new HttpError(400, "訊息不能是空的");
    body = { text };
  }
  const out = await roomApi(id, "/chat", tokenOf(req), body);
  await touchRoom(id);
  return Response.json(out ?? {});
});

/** Info: (20261208 - Luphia) GET ?before=<seq>：往前讀取 100 則 */
export const GET = handle(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const me = await requireSession();
  const { id } = await params;
  await membership(me, id);
  const before = new URL(req.url).searchParams.get("before") ?? "";
  if (!/^\d+$/.test(before)) throw new HttpError(400, "參數錯誤");
  return Response.json(await roomApi(id, `/chat?before=${before}`, tokenOf(req)));
});
