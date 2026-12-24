import { getAddress } from "viem";
import { finalizeEntity, gcisLookup, entityEvidence } from "@/server/entity";
import { audit, requireReviewer, requireStaff, whoOf } from "@/server/kyc-review";
import { handle } from "@/server/session";
import { read, update } from "@/server/store";

import type { DeviceAssertion } from "@/server/passkey-auth/device-login";
import { actionBody, actionOrigin, insist } from "@/server/authorization";
import { decideReview, parseDecision, requestReview } from "@/server/enterprise-review";
import { loadLeader } from "@/server/mandate";

export const GET = handle(async (req: Request) => {
  const who = await requireReviewer("kyc");
  const status = new URL(req.url).searchParams.get("status") ?? "review";
  const s = await read();
  const list = Object.values(s.entities ?? {})
    .filter((r) => r.application && (status === "all" || (r.application.authority?.revocation ? "revoked" : r.application.status) === status))
    .sort((a, b) => (b.application?.at ?? 0) - (a.application?.at ?? 0))
    .map((r) => {
      const a = r.application!;
      const auth = a.authority;
      return { entity: r.entity, displayName: r.displayName, verified: r.verified, monitor: r.monitor,
        applicantHandle: s.profiles[getAddress(a.applicant)]?.handle ?? null,
        application: { ...a, authority: auth && { digest: auth.digest, expiresAt: auth.expiresAt,
          documentLimit: auth.documentLimit, manageAgents: auth.manageAgents, revokedAt: auth.revocation?.at } } };
    });
  return Response.json({ reviewer: who, entities: list }, { headers: { "cache-control": "no-store" } });
});

export const POST = handle(async (req: Request) => {
  const staff = await requireStaff("kyc");
  const who = whoOf(staff);
  const b = await actionBody(req);
  const origin = actionOrigin(req);
  const d = parseDecision(b);
  const entity = getAddress(d.entity);
  const a = (await read()).entities?.[entity.toLowerCase()]?.application;
  insist(a && a.id === d.id && a.status === (d.decision === "revoked" ? "approved" : "review"), "案件狀態已改變", 409);
  if (b.prepare === true) {
    const leader = d.decision === "approved" ? await loadLeader(entity, a.applicant, false) : "";
    return Response.json(await update(s => requestReview(s, staff, origin, d, leader)));
  }
  insist(typeof b.nonce === "string" && b.credential, "請以複核人的 Passkey 重新確認");
  const fresh = d.decision === "approved" ? await gcisLookup(a.ubn) : null;
  if (d.decision === "approved") await entityEvidence(entity, a);
  const leader = d.decision === "approved" ? await loadLeader(entity, a.applicant, false) : "";
  await update(s => decideReview(s, staff, origin, d, b.nonce as string, b.credential as DeviceAssertion, fresh, leader));
  await audit({ who, action: "entity.decide", entity, application: d.id, decision: d.decision });
  if (d.decision === "approved") await finalizeEntity(entity, who, d.id);
  return Response.json({ ok: true });
});
