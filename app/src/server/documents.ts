import "server-only";
import { getAddress, isAddress } from "viem";
import type { Proof } from "@/lib/authorization";
import { categories } from "@/lib/mandate";
import {
  documentFields, documentHash, signingOrder, type CompanySnapshot, type DocumentIndex, type DocumentView,
  type Draft, type Manifest, type Signature, type Packet, type Step, type AuthorityStatus,
} from "@/lib/document";
import { accessVersion, checkSession, opaqueId, usableKey, type Actor } from "./access";
import { insist, takeAction, type Authorization } from "./authorization";
import { directContact, directPeers } from "./contacts";
import { checkAuthority, liveGrant, person, type AuthorityFacts, type Mandate } from "./mandate";
import { verifyMandate, verifySignature } from "./document-evidence";
import { certify, documentsAvailable, openDocument, saveDocument } from "./document-storage";
import type { Store } from "./store";

export type DocumentRecord = { audience: string[]; body: string };
export type DocumentCase = {
  manifest: Manifest; signatures: Signature[]; mandate: Authorization | null; packet?: Packet;
  replacedBy?: string; cancellation?: { evidence: Authorization; at: number; actor: string };
};

function validText(v: unknown, cap: number, multiline = false): v is string {
  return typeof v === "string" && v.trim().length > 0 && Buffer.byteLength(v) <= cap &&
    !/[\p{Cc}\p{Cs}\p{Cf}\p{Zl}\p{Zp}]/u.test(multiline ? v.replaceAll("\n", "") : v);
}

export function parseDraft(input: unknown, now = Date.now()): Draft {
  const b = input as Draft;
  insist(b && validText(b.title, 240) && validText(b.text, 64 * 1024, true), "需要標題及 64 KiB 以內的純文字全文，不可包含隱藏控制字元");
  insist(typeof b.counterparty === "string" && isAddress(b.counterparty) && typeof b.category === "string" &&
    Object.hasOwn(categories, b.category) && typeof b.amount === "string" && /^(0|[1-9]\d{0,9})$/.test(b.amount) &&
    Number(b.amount) <= 1_000_000_000, "請選擇相對人、合約類別及正確的新臺幣金額");
  insist(Number.isSafeInteger(b.deadline) && b.deadline > now && b.deadline <= now + 30 * 86400_000,
    "簽署期限須在未來 30 天內");
  insist(typeof b.grant === "string" && (!b.grant || /^[\w-]{32}$/.test(b.grant)), "委任識別碼錯誤");
  insist(Array.isArray(b.attachments) && b.attachments.length <= 3, "最多 3 份文字附件");
  const attachments = b.attachments.map(a => {
    insist(a && validText(a.name, 120) && /^[^/\\]+\.txt$/i.test(a.name) && validText(a.text, 32 * 1024, true),
      "附件僅接受 32 KiB 以內、可完整顯示的 UTF-8 純文字檔");
    return { name: a.name, text: a.text };
  });
  insist(new Set(attachments.map(x => x.name.normalize().toLowerCase())).size === attachments.length, "附件名稱重複");
  return { title: b.title, text: b.text, attachments, category: b.category, amount: b.amount, deadline: b.deadline,
    grant: b.grant, counterparty: getAddress(b.counterparty) };
}

function snapshot(s: Store, g: Mandate): CompanySnapshot {
  const r = s.entities![g.company.toLowerCase()];
  return { id: g.id, company: g.company, member: g.member, category: g.category, representative: g.representative,
    application: g.application, limit: g.limit, expiresAt: g.expiresAt, basis: g.basis, review: r.application!.authority!.digest,
    name: r.verified!.name, ubn: r.verified!.ubn, mandate: documentHash(g.approval) };
}

function changed(s: Store, d: DocumentCase) {
  const m = d.manifest, g = s.mandates?.[m.grant];
  return !directContact(s, m.author, m.counterparty) ||
    (!!m.company && (!g || !liveGrant(s, g) || documentHash(m.company) !== documentHash(snapshot(s, g)))) ||
    d.signatures.some(v => accessVersion(s, v.actor) !== v.evidence.ticket.version || !usableKey(s, v.actor, v.evidence.ticket.keyId));
}

export function documentCase(s: Store, actor: Actor, id: string) {
  checkSession(s, actor);
  const row = s.documents?.[id];
  insist(/^[\w-]{32}$/.test(id) && row && row.audience.includes(actor.address), "找不到這份文件", 404);
  return openDocument(id, row);
}

export function viewDocument(s: Store, d: DocumentCase, now = Date.now()): DocumentView {
  const m = d.manifest, stopped = changed(s, d);
  const status = d.packet ? "completed" : d.cancellation ? "cancelled" : d.replacedBy ? "superseded" :
    m.deadline <= now ? "expired" : stopped ? "stopped" : "pending";
  return { manifest: m, digest: documentHash(m), status, progress: d.signatures.map(({ step, actor, at }) => ({ step, actor, at })),
    next: status === "pending" ? signingOrder(m)[d.signatures.length] : null, prior: documentHash(d.signatures),
    changed: stopped, completedAt: d.packet?.receipt.completedAt, replacedBy: d.replacedBy, cancelledAt: d.cancellation?.at };
}

export function documentIndex(s: Store, a: Actor): DocumentIndex {
  checkSession(s, a);
  const available = documentsAvailable();
  const grants = Object.values(s.mandates ?? {}).filter(g => g.member === a.address && liveGrant(s, g)).map(g => snapshot(s, g));
  const peers = directPeers(s, a.address);
  const rows = Object.entries(s.documents ?? {}).filter(([, row]) => row.audience.includes(a.address)).map(([id, record]) => {
    const { manifest: m, status, next } = viewDocument(s, openDocument(id, record));
    return { id, version: m.version, title: m.title, deadline: m.deadline, author: m.author, createdAt: m.createdAt, status, next };
  }).sort((x, y) => y.createdAt - x.createdAt);
  return { rows, grants, peers, available };
}

// Info: (20261224 - Luphia) 查詢原委任今天是否仍適用。新查詢不回寫文件，也不取代封存時的簽名與資格證據。
export function authorityToday(s: Store, d: DocumentCase, facts: AuthorityFacts | null, now = Date.now()): AuthorityStatus {
  const m = d.manifest;
  insist(m.company && d.packet, "限已完成的企業文件", 409);
  const g = s.mandates?.[m.grant];
  const rec = s.entities?.[m.company.company.toLowerCase()];
  const app = rec?.application?.id === m.company.application ? rec.application :
    rec?.previousApplications?.find(a => a.id === m.company!.application);
  if (g?.revokedAt || app?.authority?.revocation || rec?.monitor?.status === "revoked") return "revoked";
  if (Number(m.company.expiresAt) <= now || (app?.authority && app.authority.expiresAt <= now)) return "expired";
  if (!g || !rec || !app?.authority || !rec.monitor || rec.monitor.status === "error" ||
    now - rec.monitor.lastCheck >= 48 * 3600_000 || rec.monitor.lastCheck > now) return "unknown";
  if (!liveGrant(s, g, now) || documentHash(snapshot(s, g)) !== documentHash(m.company)) return "changed";
  if (!facts || facts.checkedAt > now || now - facts.checkedAt >= 15_000) return "unknown";
  try {
    checkAuthority(s, facts, g, now);
    const sealed = d.packet.receipt.signatures.at(-1)?.checked;
    if (!sealed) return "unknown";
    return documentHash(sealed.credentials) === documentHash(facts.credentials) ? "current" : "changed";
  } catch { return "changed"; }
}

export function draftDocument(s: Store, a: Actor, input: unknown, previous = "") {
  checkSession(s, a);
  insist(documentsAvailable(), "尚未設定文件保管與簽發金鑰", 503);
  const now = Date.now();
  const fields = parseDraft(input, now);
  insist(directContact(s, a.address, fields.counterparty), "請先取得對方的聯絡同意", 403);
  const older = previous ? documentCase(s, a, previous) : null;
  if (older) {
    insist(older.manifest.author === a.address && older.manifest.counterparty === fields.counterparty &&
      !older.packet && !older.replacedBy && !older.cancellation && older.manifest.version < 20,
    "只有發起人能替未完成的案件建立下一版，相對人不能更換", 409);
  }
  const daily = documentIndex(s, a).rows.filter(v => v.author === a.address && v.createdAt > now - 86400_000);
  insist(daily.length < 20, "24 小時內最多建立 20 份定稿", 429);
  let company: CompanySnapshot | null = null, mandate: Authorization | null = null;
  if (fields.grant) {
    const g = s.mandates?.[fields.grant];
    insist(g && liveGrant(s, g, now) && a.address === g.member && fields.category === g.category &&
      g.representative !== fields.counterparty && Number(g.limit) >= Number(fields.amount) && Number(g.expiresAt) >= fields.deadline,
    "委任已失效、角色重複或超出委任範圍", 409);
    company = snapshot(s, g);
    mandate = g.approval;
  }
  if (older) insist(older.manifest.company?.company === company?.company, "不能更換簽約主體", 409);
  const id = opaqueId();
  const manifest: Manifest = { ...fields, format: "cafeca/text-v1", id, author: a.address, company, currency: "TWD",
    version: (older?.manifest.version ?? 0) + 1, parent: older ? documentHash(older.manifest) : "",
    consent: "electronic-contract-v1", createdAt: now };
  if (older) {
    older.replacedBy = id;
    saveDocument(s, older);
  }
  const d = { manifest, signatures: [], mandate };
  saveDocument(s, d);
  return viewDocument(s, d);
}

export function signDocument(s: Store, a: Actor, origin: string, id: string, step: Step, proof: Proof, facts?: AuthorityFacts) {
  const d = documentCase(s, a, id);
  const now = Date.now(), v = viewDocument(s, d, now), m = d.manifest;
  insist(!d.packet && !d.cancellation && !d.replacedBy && now < m.deadline, "此版本已結束", 409);
  const fields = documentFields(m, step, a.address, v.prior);
  if (step === "document.cancel") {
    d.cancellation = { actor: a.address, at: now, evidence: takeAction(s, a, origin, step, fields, proof, now) };
  } else {
    insist(v.next && v.next.actor === a.address && v.next.step === step && verifyMandate(m, d.mandate, origin),
      "文件已暫停、委任已變更或尚未輪到這個身分", 409);
    if (m.company) {
      insist(facts, "需要即時查驗企業權限", 409);
      checkAuthority(s, facts, m.company, now);
      if (a.address === m.counterparty) insist(facts.counterparty?.account === m.counterparty && facts.counterparty.expiresAt > now &&
        ![person(s, m.author), person(s, m.company.representative)].includes(person(s, m.counterparty)),
      "企業簽約須由獨立、已實名的相對人確認", 403);
    }
    insist(d.signatures.every((e, i) => verifySignature(m, d.signatures.slice(0, i), e, origin)), "先前簽章無法查驗", 409);
    const evidence = takeAction(s, a, origin, step, fields, proof, now);
    const item: Signature = { step, actor: a.address, at: now, evidence, checked: m.company ? facts! : null };
    insist(verifySignature(m, d.signatures, item, origin), "資格已改變或簽署憑證重複，請重新核對", 409);
    d.signatures.push(item);
    if (step === "document.accept") {
      d.packet = certify({ format: "cafeca/receipt-v1", manifest: m, digest: v.digest, signatures: d.signatures,
        mandate: d.mandate, site: origin, completedAt: now });
    }
  }
  saveDocument(s, d);
  return viewDocument(s, d);
}
