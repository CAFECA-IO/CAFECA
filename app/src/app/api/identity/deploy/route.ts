import { deployIdentityAccount, isDeployed } from "@/server/account-deploy";
import { allowIdentityCreation, clientIp } from "@/server/ratelimit";
import { handle, HttpError, requireSession } from "@/server/session";

/**
 * Info: (20261224 - Luphia)
 * POST /api/identity/deploy：部署目前登入身分的錢包合約（已部署時不做事）。
 * 站內部署錢包以供鏈上操作與實名資格查核。營運錢包付手續費，工廠不需要使用者簽章。
 */
export const POST = handle(async (req: Request) => {
  const me = await requireSession();
  if (await isDeployed(me)) return Response.json({ status: "exists" });
  if (!allowIdentityCreation(clientIp(req))) throw new HttpError(429, "今天部署的錢包太多，請明天再試");
  try {
    return Response.json(await deployIdentityAccount(me));
  } catch (e) {
    throw new HttpError(409, `無法部署錢包合約：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
  }
});
