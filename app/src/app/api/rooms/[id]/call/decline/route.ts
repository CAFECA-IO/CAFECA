import { declineCall } from "@/server/drophere";
import { handle, requireSession } from "@/server/session";

/** Info: (20261209 - Luphia) POST { callId?, reason?: "declined" | "busy" }：拒接來電（DropHere；所有裝置停止響鈴，撥出方收到 call-declined） */
export const POST = handle(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const me = await requireSession();
  const { id } = await params;
  const b = (await req.json().catch(() => ({}))) as { callId?: unknown; reason?: unknown };
  const callId = typeof b.callId === "string" && b.callId ? b.callId : undefined;
  return Response.json(await declineCall(me, id, callId, b.reason === "busy" ? "busy" : "declined"));
});
