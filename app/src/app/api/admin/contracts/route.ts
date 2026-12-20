import { after } from "next/server";
import { applyContracts, contractSettings, previewContracts } from "@/server/contract-settings";
import { requireStaff, whoOf } from "@/server/kyc-review";
import { handle, HttpError } from "@/server/session";

const json = (body: unknown, closing = false) =>
  Response.json(body, { headers: { "cache-control": "no-store", ...(closing ? { connection: "close" } : {}) } });

export const GET = handle(async () => {
  await requireStaff("admin");
  const settings = await contractSettings();
  return json(settings, !!settings.current && settings.revision !== settings.current.revision);
});

export const POST = handle(async (req: Request) => {
  const who = whoOf(await requireStaff("admin"));
  if (req.headers.get("content-type")?.split(";")[0].trim() !== "application/json") throw new HttpError(415, "只接受 JSON");
  if (Number(req.headers.get("content-length")) > 16384) throw new HttpError(413, "設定檔過大");
  const body = await req.json().catch(() => null);
  if (body?.action === "preview") return json(await previewContracts(who, body));
  if (body?.action !== "apply") throw new HttpError(400, "請指定 preview 或 apply");
  const result = await applyContracts(who, body);
  if (result.automatic) after(() => { process.send?.("cafeca:reload-contracts"); });
  return json(result, result.automatic);
});
