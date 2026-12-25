import { issueStaffIntent } from "@/server/activation/intent";
import { handle } from "@/server/session";

export const POST = handle(async (req: Request) =>
  Response.json(await issueStaffIntent(req), { headers: { "cache-control": "private, no-store" } }));
