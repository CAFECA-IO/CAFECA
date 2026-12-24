import { fingerprint } from "./authorization";
import type { Category, MandateFields } from "./mandate";
import type { Authorization } from "@/server/authorization";
import type { AuthorityFacts } from "@/server/mandate";

export type Attachment = { name: string; text: string };
export type Draft = { title: string; text: string; attachments: Attachment[]; category: Category;
  counterparty: string; amount: string; deadline: number; grant: string };
export type CompanySnapshot = MandateFields & {
  id: string; name: string; ubn: string; representative: string; review: string; mandate: string;
};
export type Manifest = Draft & {
  format: "cafeca/text-v1"; id: string; version: number; parent: string; createdAt: number; author: string;
  company: CompanySnapshot | null; currency: "TWD"; consent: "electronic-contract-v1";
};
export const signatureLabels = {
  "document.sign": "簽署文件", "document.countersign": "代表公司覆核", "document.accept": "相對人同意簽約",
  "document.cancel": "停止電子簽署",
} as const;
export type Step = keyof typeof signatureLabels;
export type Signature = { step: Step; actor: string; at: number; evidence: Authorization; checked: AuthorityFacts | null };
export type Receipt = {
  format: "cafeca/receipt-v1"; manifest: Manifest; digest: string; mandate: Authorization | null;
  signatures: Signature[]; completedAt: number; site: string;
};
export type Packet = { receipt: Receipt; seal: { kid: string; signature: string } };
export type DocumentView = {
  manifest: Manifest; digest: string; prior: string; status: "pending" | "expired" | "cancelled" | "superseded" | "completed" | "stopped";
  progress: { step: Step; actor: string; at: number }[]; next: { step: Step; actor: string } | null;
  changed: boolean; completedAt?: number; replacedBy?: string; cancelledAt?: number;
};
export type DocumentIndex = {
  rows: (Pick<DocumentView, "status" | "next"> & Pick<Manifest, "id" | "version" | "deadline" | "title" | "author" | "createdAt">)[];
  grants: CompanySnapshot[]; peers: { address: string; label: string }[]; available: boolean;
};

export const authorityLabels = {
  current: "本次查詢時，原委任及企業資格仍相符。",
  revoked: "原委任或代表權已撤回。",
  expired: "原委任或代表權已到期。",
  changed: "原委任、角色或實名資格已有變動。新案須重新核驗。",
  unknown: "目前無法查證原委任及企業資格，請稍後再查。",
} as const;
export type AuthorityStatus = keyof typeof authorityLabels;

export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
}
export const documentHash = (item: unknown) => fingerprint(["CAFECA document v1", canonical(item)]);

// Info: (20261224 - Luphia) 區塊和時間每次查詢都會改變。委任固定的是鏈、合約、實名證明和兩人的角色版本。
export function authorityBasis(f: AuthorityFacts) {
  return documentHash(["CAFECA enterprise authority v1", f.chainId, f.registry, f.validator,
    f.application, f.company, f.representative, f.representativeRole, f.representativeVersion,
    f.member, f.memberRole, f.roleVersion, f.credentials]);
}

export function signingOrder(m: Manifest) {
  return [
    { step: "document.sign" as const, actor: m.author },
    ...(m.company ? [{ step: "document.countersign" as const, actor: m.company.representative }] : []),
    { step: "document.accept" as const, actor: m.counterparty },
  ];
}

export function documentFields(m: Manifest, step: Step, actor: string, prior: string) {
  return { id: m.id, version: String(m.version), digest: documentHash(m), step, actor, prior,
    consent: step === "document.cancel" ? "stop" : m.consent, currency: m.currency, amount: m.amount };
}

export function sourceText(m: Manifest) {
  return [m.title, "", m.text, ...m.attachments.flatMap((a, i) => ["", "附件 " + (i + 1) + "　" + a.name, a.text])].join("\n");
}
