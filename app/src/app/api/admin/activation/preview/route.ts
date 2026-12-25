import { consoleResponse, previewOperation } from "@/server/activation/console";
import { adminRequest } from "@/server/activation/intent";
import { exact, requireCondition } from "@/server/activation/trust";

export const POST = (req: Request) => consoleResponse(async () => {
  const { scope, payload } = await adminRequest(req);
  requireCondition(scope === "activation", "操作不符", 403);
  exact(payload, "topic candidate");
  return previewOperation(payload.topic, payload.candidate);
});
