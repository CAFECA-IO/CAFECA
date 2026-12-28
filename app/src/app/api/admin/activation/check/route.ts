import { activationStatus, consoleResponse } from "@/server/activation/console";
import { readIntent } from "@/server/activation/intent";
import { requireCondition } from "@/server/activation/trust";
import { checkDeploymentKeys } from "@/server/activation/web-rehearsal";

// Info: (20261228 - Luphia) 每次驗證皆重查名冊、原領獎收據、餘額及節點。此路徑沒有工單、匯入、派送或重載動作。
export const POST = (req: Request) => consoleResponse(async () => {
  const { intent, payload } = await readIntent(req, "activation");
  requireCondition(payload.action === "check-keys", "僅供驗證部署憑證", 403);
  const { rehearsal } = await activationStatus(intent.staff);
  requireCondition(rehearsal && !rehearsal.complete && rehearsal.id === payload.id && rehearsal.release === payload.release,
    "目前無法驗證部署憑證，請重新檢查站台", 409);
  return checkDeploymentKeys(intent, payload);
});
