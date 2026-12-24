import { isAddress } from "viem";
import { entityEvidence } from "@/server/entity";
import { audit, requireReviewer } from "@/server/kyc-review";
import { handle, HttpError } from "@/server/session";
import { read } from "@/server/store";

/** Info: (20260929 - Luphia) 複核人員檢視授權書；每次檢視都寫入稽核紀錄 */
export const GET = handle(async (req: Request) => {
  const who = await requireReviewer("kyc");
  const q = new URL(req.url).searchParams;
  const entity = q.get("entity") ?? "";
  if (!isAddress(entity)) throw new HttpError(400, "參數錯誤");
  const a = (await read()).entities?.[entity.toLowerCase()]?.application;
  if (!a?.letter) throw new HttpError(404, "沒有授權書");
  if (a.id !== q.get("id")) throw new HttpError(409, "案件已變更，請重新整理");
  const buf = await entityEvidence(entity, a);
  await audit({ who, action: "entity.view", entity, application: a.id });
  const type = a.letter.endsWith("pdf") ? "application/pdf" : a.letter.endsWith("png") ? "image/png" : "image/jpeg";
  return new Response(new Uint8Array(buf), { headers: { "content-type": type, "content-security-policy": "sandbox; default-src 'none'", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
});
