import { after } from "next/server";
import { activationStatus, approveOperation, consoleResponse } from "@/server/activation/console";
import { readIntent } from "@/server/activation/intent";
import { requireStaff } from "@/server/kyc-review";

export const GET = () => consoleResponse(async () => activationStatus(await requireStaff("admin")));

export const POST = (req: Request) => consoleResponse(async () => {
  const { intent, payload } = await readIntent(req, "activation");
  const result = await approveOperation(intent, payload);
  if (result.automatic) after(() => { process.send?.("cafeca:reload-contracts"); });
  return result;
});
