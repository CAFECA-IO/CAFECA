import { handle, requireSession } from "@/server/session";
import { fileUrl } from "@/server/drophere";

/** Info: (20261208 - Luphia) GET ?key=<檔案路徑>&download=1：閱覽或下載用的預先簽章網址（1 小時） */
export const GET = handle(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const me = await requireSession();
  const { id } = await params;
  const url = new URL(req.url);
  const signed = await fileUrl(me, id, url.searchParams.get("key") ?? "", url.searchParams.get("download") === "1");
  return Response.json({ url: signed }, { headers: { "cache-control": "no-store" } });
});
