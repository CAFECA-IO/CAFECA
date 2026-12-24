import { contentDigest, fingerprint } from "./authorization";

export type CorporateDecision = {
  entity: string; id: string; decision: "approved" | "rejected" | "revoked"; note: string;
  reference: string; expiresAt: number; documentLimit: number; manageAgents: boolean;
};

export type CorporateCheck = { nonce: string; digest: string; expiresAt: number; reviewer: string; origin: string; evidence: string; leader: string };

export function reviewDigest(d: CorporateDecision, c: Omit<CorporateCheck, "digest">) {
  return fingerprint(["CAFECA enterprise review v1", c.origin, c.reviewer, c.nonce, c.expiresAt, c.evidence, d.entity.toLowerCase(), d.id,
    d.decision, d.note, d.reference, d.expiresAt, d.documentLimit, d.manageAgents, c.leader]);
}
export function reviewEvidence(a: {
  applicant: string; ubn: string; path: string; evidenceHash?: string; gcis?: { name: string; responsible: string; changeDate: string } | null;
  authority?: { digest: string };
}) {
  return contentDigest({ applicant: a.applicant, ubn: a.ubn, path: a.path, evidence: a.evidenceHash ?? "", previous: a.authority?.digest ?? "",
    name: a.gcis?.name ?? "", responsible: a.gcis?.responsible ?? "", change: a.gcis?.changeDate ?? "" });
}
