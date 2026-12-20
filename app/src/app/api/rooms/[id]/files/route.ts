import { handle, requireSession } from "@/server/session";
import { listFiles, touchRoom, uploadUrl } from "@/server/drophere";

/** Info: (20261208 - Luphia) GET：房間內分享的檔案；POST { name, size }：取得上傳用的預先簽章網址 */
export const GET = handle(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const me = await requireSession();
  const { id } = await params;
  return Response.json({ files: await listFiles(me, id) }, { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const me = await requireSession();
  const { id } = await params;
  const b = (await req.json().catch(() => ({}))) as { name?: unknown; size?: unknown };
  const out = await uploadUrl(me, id, typeof b.name === "string" ? b.name : "file", Number(b.size));
  await touchRoom(id);
  return Response.json(out);
});
