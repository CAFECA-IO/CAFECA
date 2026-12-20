import { accountStats } from "@/server/accounts";
import { listAudit } from "@/server/audit";
import { requireStaff, whoOf } from "@/server/kyc-review";
import { handle } from "@/server/session";
import { read } from "@/server/store";

/** Info: (20261208 - Luphia) 管理後台總覽：依角色回傳待辦數量與帳號概況 */
export const GET = handle(async () => {
  const me = await requireStaff();
  const has = (...r: string[]) => r.some((x) => me.roles.includes(x as never));
  const s = await read();
  const kycCases = Object.values(s.kyc ?? {}).flatMap((r) => r.cases ?? []);
  const disclosures = Object.values(s.disclosures ?? {});
  return Response.json(
    {
      me: { who: whoOf(me), roles: me.roles },
      accounts: has("admin") ? await accountStats() : null,
      kyc: has("kyc")
        ? {
            review: kycCases.filter((c) => c.status === "review").length,
            processing: kycCases.filter((c) => c.status === "pending" || c.status === "processing").length,
            entityReview: Object.values(s.entities ?? {}).filter((e) => e.application?.status === "review").length,
          }
        : null,
      disclosures: has("disclosure")
        ? {
            consent: disclosures.filter((d) => d.status === "consent").length,
            review: disclosures.filter((d) => d.status === "review").length,
            approved1: disclosures.filter((d) => d.status === "approved1").length,
          }
        : null,
      staff: has("admin") ? { active: Object.values(s.staff ?? {}).filter((x) => x.active).length } : null,
      audit: has("admin", "audit") ? (await listAudit({ limit: 8 })).map((e) => ({ seq: e.seq, at: e.at, who: e.who, action: e.action })) : null,
    },
    { headers: { "cache-control": "no-store" } },
  );
});
