import { confirmAdminAction } from "@/server/activation/intent";
import { chainResetStatus, runCheckpoints, runReattest, runRedeploy } from "@/server/chain-reset";
import { requireStaff, whoOf } from "@/server/kyc-review";
import { handle, HttpError } from "@/server/session";

/**
 * Info: (20261224 - Luphia)
 * 鏈重置復原（admin；docs/chain-reset.md）
 * GET → 創世區塊檢查、存證序列的接續計畫、實名證明的重新簽發計畫（不送交易）
 * POST { action: "checkpoint" } → 新的 CafecaAnchor 接續本機歷史
 * POST { action: "redeploy", limit? } → 重新部署已登記身分的錢包合約（鏈上功能與 L2 查核需要有效裝置）
 * POST { action: "reattest", limit? } → 依資料庫的核准結果重新簽發實名證明（可重跑，已簽發的略過）
 */
export const GET = handle(async () => {
  await requireStaff("admin");
  return Response.json(await chainResetStatus(), { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const { actor, payload } = await confirmAdminAction(req, "chain");
  const me = whoOf(actor);
  const b = payload as Record<string, unknown>;
  switch (b.action) {
    case "checkpoint":
      return Response.json({ results: await runCheckpoints(me) });
    case "redeploy":
      return Response.json(await runRedeploy(me, { limit: typeof b.limit === "number" && b.limit > 0 ? Math.floor(b.limit) : undefined }));
    case "reattest":
      return Response.json(await runReattest(me, { limit: typeof b.limit === "number" && b.limit > 0 ? Math.floor(b.limit) : undefined }));
    default:
      throw new HttpError(400, "action 錯誤");
  }
});
