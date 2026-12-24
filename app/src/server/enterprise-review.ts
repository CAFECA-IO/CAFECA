import "server-only";
import { getAddress, isAddress } from "viem";
import { reviewDigest, reviewEvidence, type CorporateDecision } from "@/lib/enterprise";
import { opaqueId, suspendCorporateAgents } from "./access";
import { insist } from "./authorization";
import { recoverFromAssertion, type DeviceAssertion } from "./passkey-auth/device-login";
import type { GcisCompany, Staff, Store } from "./store";
import { whoOf } from "./kyc-review";

export function parseDecision(b: Record<string, unknown>, now = Date.now()): CorporateDecision {
  insist(typeof b.entity === "string" && isAddress(b.entity) && typeof b.id === "string", "請指定法人案件");
  insist(b.decision === "approved" || b.decision === "rejected" || b.decision === "revoked", "決定錯誤");
  const note = typeof b.note === "string" ? b.note.trim() : "";
  insist(note.length <= 300, "備註長度超過限制");
  const info = { entity: getAddress(b.entity), id: b.id, note };
  if (b.decision !== "approved") {
    insist(note, "退件或撤回請填寫原因");
    return { ...info, decision: b.decision, reference: "", documentLimit: 0, expiresAt: 0, manageAgents: false };
  }
  insist(typeof b.reference === "string" && /^[A-Za-z0-9][A-Za-z0-9._/-]{3,63}$/.test(b.reference),
    "請填寫獨立回查的案件編號，勿填姓名或證號");
  insist(typeof b.expiresAt === "number" && Number.isSafeInteger(b.expiresAt) && b.expiresAt > now &&
    b.expiresAt <= now + 365 * 86400_000, "請填寫一年內的授權期限");
  insist(typeof b.documentLimit === "number" && Number.isSafeInteger(b.documentLimit) && b.documentLimit >= 0 &&
    b.documentLimit <= 1_000_000_000 && typeof b.manageAgents === "boolean", "請明確指定文件額度與代理管理權");
  return { ...info, decision: "approved", reference: b.reference, documentLimit: b.documentLimit,
    expiresAt: b.expiresAt, manageAgents: b.manageAgents };
}

function openCase(s: Store, staff: Staff, d: CorporateDecision) {
  const st = s.staff?.[staff.id];
  insist(st?.active && st.roles.includes("kyc"), "沒有審核權限", 403);
  const a = s.entities?.[d.entity.toLowerCase()]?.application;
  insist(a && a.id === d.id && (d.decision === "revoked"
    ? a.status === "approved" && a.authority && !a.authority.revocation
    : a.status === "review"), "案件狀態已改變，請重新整理", 409);
  return { a, st };
}

export function requestReview(s: Store, staff: Staff, origin: string, decision: CorporateDecision, leader = "") {
  const { a } = openCase(s, staff, decision);
  insist(decision.decision !== "approved" || /^0x[0-9a-f]{64}$/.test(leader), "缺少代表人任期查證", 409);
  const checks = s.corporateChecks ??= {};
  for (const [id, c] of Object.entries(checks)) if (c.expiresAt <= Date.now() || c.reviewer === staff.id) delete checks[id];
  const c = { reviewer: staff.id, nonce: opaqueId(), expiresAt: Date.now() + 180_000, origin, evidence: reviewEvidence(a), leader };
  return checks[c.nonce] = { ...c, digest: reviewDigest(decision, c) };
}

export function decideReview(s: Store, staff: Staff, origin: string, d: CorporateDecision, nonce: string, credential: DeviceAssertion, fresh: GcisCompany | null, leader = "") {
  const { a, st } = openCase(s, staff, d);
  const c = s.corporateChecks?.[nonce];
  insist(c && c.reviewer === staff.id && c.origin === origin && c.evidence === reviewEvidence(a) &&
    c.expiresAt > Date.now(), "複核請求失效，請重新核對", 409);
  const digest = reviewDigest(d, c);
  insist(digest === c.digest, "決定內容已改變，請重新確認", 409);
  const pk = st.passkeys.find(k => k.credentialId === credential?.credentialId);
  insist(pk, "請使用本次複核人員的 Passkey", 403);
  try {
    const res = recoverFromAssertion(credential, Buffer.from(digest.slice(2), "hex").toString("base64url"), origin);
    insist(res.keys.some(k => k.qx.toLowerCase() === pk.qx.toLowerCase() && k.qy.toLowerCase() === pk.qy.toLowerCase()), "核准失敗");
  } catch {
    insist(false, "管理員 Passkey 確認失敗", 403);
  }
  const proof = { check: c, credential: {
    authenticatorData: credential.authenticatorData, clientDataJSON: credential.clientDataJSON,
    credentialId: credential.credentialId, signature: credential.signature }, qx: pk.qx, qy: pk.qy };
  if (d.decision === "revoked") {
    insist(a.authority && !a.authority.revocation, "代表權已變更", 409);
    a.authority.revocation = { at: Date.now(), cause: "review", reviewer: st.id, note: d.note, proof };
    suspendCorporateAgents(s, d.entity);
    delete s.corporateChecks![nonce];
    return;
  }
  if (d.decision === "approved") {
    insist(leader && c.leader === leader, "代表人的資格或任期已改變，請重新核對", 409);
    insist(d.expiresAt > Date.now() && !!a.evidenceHash && (a.letter || a.moeaca) && a.applicantName &&
      !a.moeaca?.testPki && (!a.moeaca || Date.parse(a.moeaca.notAfter) > Date.now()), "請先核對有效的正式代表權證據", 409);
    insist(fresh && fresh.ubn === a.ubn && fresh.status === "核准設立" && a.gcis && fresh.name === a.gcis.name &&
      fresh.changeDate === a.gcis.changeDate && fresh.responsible === a.gcis.responsible, "商工登記已改變，請重新送件", 409);
    insist(!Object.values(s.entities ?? {}).some(r => r.entity.toLowerCase() !== d.entity.toLowerCase() &&
      (r.verified?.ubn === a.ubn || (r.application?.ubn === a.ubn && r.application.status === "approved"))),
    "其他法人帳戶已核准此統編", 409);
    const keys = Object.values(s.identityKeys?.[a.applicant.toLowerCase()] ?? {});
    insist(!keys.some(k => k.qx.toLowerCase() === pk.qx.toLowerCase() && k.qy.toLowerCase() === pk.qy.toLowerCase()),
      "申請與審核須使用獨立憑證", 403);
    a.authority = { reference: d.reference, expiresAt: d.expiresAt, documentLimit: d.documentLimit,
      manageAgents: d.manageAgents, reviewer: st.id, digest, approval: proof, leader };
    a.gcis = fresh;
  }
  delete s.corporateChecks![nonce];
  a.review = { by: whoOf(st), at: Date.now(), decision: d.decision, note: d.note };
  a.status = d.decision;
}
