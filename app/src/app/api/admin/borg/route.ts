import { borgSetup } from "@/server/borg/setup";
import { requireStaff } from "@/server/kyc-review";
import { handle } from "@/server/session";

/** GET：Borg drone 設定檢查與指示（admin）；只回傳公開資訊，不含任何金鑰的值 */
export const GET = handle(async () => {
  await requireStaff("admin");
  return Response.json(await borgSetup(), { headers: { "cache-control": "no-store" } });
});
