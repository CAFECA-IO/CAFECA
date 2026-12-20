import { deleteRoom, roomDeletionPreview } from "@/server/drophere";
import { handle, requireSession } from "@/server/session";

/**
 * Info: (20261211 - Luphia)
 * 刪除聊天室（服務條款 2027-01 第五條第 5 項）
 * GET → 刪除前的檢查：檔案數、是否通話中、現在能不能刪（allowed、reason）、是否久未使用
 * DELETE → 刪除；雙方的訊息與檔案都會刪除，另一方收到系統通知
 */
export const GET = handle(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const me = await requireSession();
  const { id } = await params;
  return Response.json(await roomDeletionPreview(me, id), { headers: { "cache-control": "no-store" } });
});

export const DELETE = handle(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const me = await requireSession();
  const { id } = await params;
  return Response.json(await deleteRoom(me, id));
});
