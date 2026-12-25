import { adminDeployFactory, adminGenerateKey, adminImportFactory, adminSetEnabled, adminUpdateSettings, borgSetup } from "@/server/borg/setup";
import { currentApprover, readIntent } from "@/server/activation/intent";
import { guarded, requireCondition } from "@/server/activation/trust";
import { update, type Store } from "@/server/store";
import { requireStaff, whoOf } from "@/server/kyc-review";
import { handle, HttpError } from "@/server/session";

/**
 * Info: (20261220 - Luphia)
 * Borg drone 設定（admin；ADR-15）
 * GET → 各步驟的狀態、公開地址與餘額、設定值與來源（不含任何金鑰的值）
 * POST 皆須以 Passkey 綁定以下 payload。託管站台僅能設定額度及開關。
 * POST { action: "generate", key: "secret" | "issuer" | "relayer", confirm? } → 產生金鑰（HSM 或加密保存），只回傳地址
 * POST { action: "settings", rpcUrl?, chainId?, relayPerDay?, credentialsPerDay? } → 修改非機密設定
 * POST { action: "deploy-factory" } → 由代送錢包部署主人合約工廠
 * POST { action: "check-factory" | "import-factory", factory, previous } → 驗證或匯入既有工廠
 * POST { action: "enable" | "disable" } → 對會員開放或關閉
 * 後台不接受貼上金鑰：金鑰只能在伺服器或 HSM 內產生，或以環境變數設定。
 */
export const GET = handle(async () => {
  await requireStaff("admin");
  return Response.json(await borgSetup(), { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const { intent, payload: b } = await readIntent(req, "borg");
  const me = whoOf(intent.staff);
  const authorize = (s: Store) => currentApprover(s, intent, "borg", b);
  if (!["settings", "enable", "disable"].includes(String(b.action))) {
    requireCondition(!guarded(), "請前往開站檢查或由隔離環境處理", 403);
    await update(authorize);
  }
  switch (b.action) {
    case "check-factory":
    case "import-factory":
      if (req.headers.get("content-type")?.split(";")[0].trim() !== "application/json") throw new HttpError(415, "只接受 JSON");
      return Response.json(await adminImportFactory(me, b.factory, b.previous, b.action === "import-factory"));
    case "generate":
      return Response.json(await adminGenerateKey(me, b.key as "secret" | "issuer" | "relayer", typeof b.confirm === "string" ? b.confirm : undefined));
    case "settings":
      return Response.json(
        await adminUpdateSettings(me, {
          rpcUrl: b.rpcUrl === undefined ? undefined : String(b.rpcUrl),
          chainId: b.chainId === undefined ? undefined : Number(b.chainId),
          relayPerDay: b.relayPerDay === undefined ? undefined : Number(b.relayPerDay),
          credentialsPerDay: b.credentialsPerDay === undefined ? undefined : Number(b.credentialsPerDay),
        }, authorize),
      );
    case "deploy-factory":
      return Response.json(await adminDeployFactory(me));
    case "enable":
    case "disable":
      return Response.json(await adminSetEnabled(me, b.action === "enable", authorize));
    default:
      throw new HttpError(400, "action 錯誤");
  }
});
