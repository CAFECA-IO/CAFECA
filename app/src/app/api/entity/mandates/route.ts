import { getAddress, isAddress } from "viem";
import type { Proof } from "@/lib/authorization";
import type { MandateFields } from "@/lib/mandate";
import { actionBody, actionOrigin, insist } from "@/server/authorization";
import { handle, requireActor } from "@/server/session";
import { read, update } from "@/server/store";
import { Role, roleOf } from "@/server/entity";
import { authorityBasis, checkAuthority, grantMandate, loadAuthority, mandates, revokeMandate } from "@/server/mandate";

export const GET = handle(async (req: Request) => {
  const actor = await requireActor();
  const org = new URL(req.url).searchParams.get("company") ?? "";
  insist(isAddress(org), "公司地址錯誤");
  const company = getAddress(org);
  insist(await roleOf(actor.address, company) !== Role.NONE, "僅限公司成員", 403);
  return Response.json(mandates(await read(), actor, company), { headers: { "Cache-Control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const actor = await requireActor();
  const b = await actionBody(req);
  const origin = actionOrigin(req);
  const proof = b.proof as Proof;
  if (b.op === "revoke") {
    insist(typeof b.company === "string" && isAddress(b.company) && typeof b.id === "string", "請選擇要撤回的委任");
    const company = getAddress(b.company), id = b.id;
    await update(s => revokeMandate(s, actor, origin, company, id, proof));
    return Response.json({ ok: true });
  }
  insist((b.op === "preview" || b.op === "delegate") && b.fields && typeof b.fields === "object", "請指定委任");
  const { company, member, application, category, limit, expiresAt, basis } = b.fields as MandateFields;
  insist([company, member, application, category, limit, expiresAt].every(x => typeof x === "string")
    && isAddress(company) && isAddress(member), "請填寫完整委任條件");
  const snapshot = await read();
  insist(snapshot.entities?.[company.toLowerCase()]?.application?.applicant.toLowerCase() === actor.address.toLowerCase(),
    "僅限代表人委任", 403);
  const facts = await loadAuthority(snapshot, company, member);
  const terms = { company, member, application, category, limit, expiresAt, basis };
  if (b.op === "preview") {
    terms.basis = authorityBasis(facts);
    checkAuthority(snapshot, facts, terms);
    return Response.json({ basis: terms.basis }, { headers: { "Cache-Control": "no-store" } });
  }
  const id = await update(s => grantMandate(s, actor, origin, terms, proof, facts));
  return Response.json({ id });
});
