import { requireStaff, whoOf } from "@/server/kyc-review";
import { handle, HttpError } from "@/server/session";
import { setTestnet, siteFlags } from "@/server/site";

/**
 * Info: (20261210 - Luphia)
 * 網站設定（admin）
 * GET → { testnet, updatedAt, updatedBy }
 * POST { testnet: boolean } → 開啟或關閉測試網緞帶（寫入稽核紀錄）
 */
export const GET = handle(async () => {
  await requireStaff("admin");
  return Response.json(await siteFlags(), { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const me = whoOf(await requireStaff("admin"));
  const b = (await req.json().catch(() => ({}))) as { testnet?: unknown };
  if (typeof b.testnet !== "boolean") throw new HttpError(400, "testnet 必須是 true 或 false");
  return Response.json(await setTestnet(me, b.testnet));
});
