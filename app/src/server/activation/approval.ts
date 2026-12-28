import "server-only";
import { dedicated } from "@/lib/config";
import { controlRecord } from "./control";
import { currentApprover, type StaffIntent } from "./intent";
import { credentialPins, pilotClient, pilotSite, validatePilot, verifySoloRoster, type PilotPolicy } from "./pilot";
import { randomToken } from "./passkey";
import { certified, decodeSetting, digestPattern, exact, hashOf, preapprovedKey, requireCondition, station, withinWindow, type Station } from "./trust";
import { frozen } from "../data-root";
import type { Staff, Store } from "../store";

export type Release = {
  anchor: string; commit: string; image: string; compose: string; runner: string; restore: string;
  isolation: "production-only" | "synthetic-only"; trust: string; operators: string[]; issued: number; expires: number;
  pilot?: PilotPolicy;
};
export type Topic = "directory" | "import" | "deploy" | "pilot" | "private" | "borg";
export type Proposal = {
  id: string; candidate: string; topic: Topic; release: string; base: string; digest: string; reason: string; summary: string;
  author: string; operator: string; key: string; issued: number; expires: number;
};
export type Decision = Proposal & { approver: string; reviewer: string; approved: number; confirmationKey?: string };

export function operatorFingerprint(st: Staff) {
  return hashOf(["operator", st.id, st.sessionVersion, st.roles.slice().sort(),
    st.passkeys.filter(k => k.verifiedAt).map(k => hashOf([k.credentialId, k.qx, k.qy])).sort()]);
}

export function trustDigest() {
  const e = process.env;
  return hashOf(["trust", e.CAFECA_CONTRACT_SIGNER, e.CAFECA_WORKER_SIGNER, e.CAFECA_ACCEPTANCE_SIGNER,
    e.CAFECA_MODE, e.CAFECA_ENV, e.CAFECA_NETWORK, e.CAFECA_BORG_NODE, e.BORG_CHAIN_ID, ...(dedicated ? [e.CAFECA_BORG_PROFILE] : [])]);
}

// Info: (20261227 - Luphia) 換版時舊授權可能已不能啟動網站。隔離維護端與管理頁共用同一套名冊限制，只匯出公開摘要供重新核准。
export function pilotRequestState(s: Store, me: Staff, site: Station | null, record: { claimed: boolean; anchor: string } | null, auditOk: boolean) {
  const eligible = !!site && pilotSite(site);
  const signers = (["CONTRACT", "WORKER", "ACCEPTANCE"] as const).every(key => {
    try { return !!preapprovedKey(key); } catch { return false; }
  });
  const verified = eligible ? credentialPins(me) : [];
  const admins = Object.values(s.staff ?? {}).filter(st => st.active && st.roles.includes("admin"));
  const canRequest = eligible && !!record?.claimed && s.activation?.claimed.staff === me.id && !s.activation.recovery?.active &&
    admins.length === 1 && admins[0].id === me.id && me.roles.length === 1 && me.roles[0] === "admin" && me.active &&
    auditOk && !frozen() && !process.env.CAFECA_ADMIN_SETUP && !process.env.CAFECA_ADMIN_RECOVERY &&
    !process.env.DEPLOYER_PRIVATE_KEY && verified.length >= 2 && verified.length === me.passkeys.length &&
    new Set(verified).size === verified.length &&
    new Set(me.passkeys.map(k => k.qx.toLowerCase() + k.qy.toLowerCase())).size === verified.length && signers;
  const request = canRequest && site && record ? { origin: site.origin, project: site.project, anchor: record.anchor,
    commit: process.env.CALOUD_COMMIT, trust: trustDigest(), operators: [operatorFingerprint(me)], credentials: verified } : null;
  return { eligible, signers, verified, canRequest, request };
}

// Info: (20261225 - Luphia) 映像、Runner 與機密隔離由站外保管人核實後簽署。以人員與已驗證裝置指紋綁名冊，禁止自邀別名核准。
export function release() {
  return signedRelease(controlRecord().anchor);
}

export function signedRelease(anchor: string, setting = process.env.CAFECA_RELEASE) {
  const site = station();
  const envelope = decodeSetting(setting);
  const body = (envelope as { body?: unknown } | null)?.body;
  const solo = !!body && Object.hasOwn(body, "pilot");
  const r = certified<Release>(solo ? "pilot-release" : "release", envelope, site.custodians);
  exact(r, "anchor commit image compose runner restore isolation trust operators issued expires" + (solo ? " pilot" : ""));
  if (dedicated) requireCondition(solo && withinWindow(r.issued, r.expires, 7 * 86_400_000), "PILOT_POLICY_REQUIRED");
  if (solo) {
    requireCondition(r.pilot && pilotSite(site), "PILOT_POLICY_REQUIRED");
    preapprovedKey("CONTRACT");
    preapprovedKey("WORKER");
    preapprovedKey("ACCEPTANCE");
    validatePilot(r.pilot, site, r);
  }
  requireCondition(r.anchor === anchor && r.commit === process.env.CALOUD_COMMIT &&
    [r.image, r.compose, r.restore, r.runner].every(x => typeof x === "string" && digestPattern.test(x) && !/^0+$/.test(x)) &&
    r.trust === trustDigest() && r.isolation === (site.purpose === "service" ? "production-only" : "synthetic-only") &&
    Array.isArray(r.operators) && (solo ? r.operators.length === 1 : r.operators.length >= 2) && r.operators.length <= 32 &&
    r.operators.every(x => typeof x === "string" && digestPattern.test(x)) && new Set(r.operators).size === r.operators.length &&
    withinWindow(r.issued, r.expires, 30 * 86_400_000), "RELEASE_UNVERIFIED", 503);
  return r;
}

function operator(r: Release, staff?: Staff) {
  requireCondition(staff?.active && staff.roles.includes("admin") &&
    new Set(staff.passkeys.filter(k => k.verifiedAt).map(k => k.credentialId)).size >= 2,
  "請先完成管理員備援 Passkey 驗證", 403);
  const fingerprint = operatorFingerprint(staff);
  requireCondition(r.operators.includes(fingerprint), "請更新經保管人核准的人員及裝置名冊", 403);
  return fingerprint;
}

// Info: (20261226 - Luphia) 名冊人數例外只用於試辦開站與指定登入機構。人員授權、實名、調閱及其他一般管理維持原門檻。
export function approvedOperator(s: Store, actor: Staff, client?: { action?: unknown; redirect?: unknown; login?: unknown; disclosureRp?: unknown }) {
  const r = release();
  if (client && r.pilot) {
    verifySoloRoster(s, r, actor);
    requireCondition(s.activation?.directory?.installed && r.pilot.callbacks.length === 2 &&
      ["challenge", "confirm", "renew"].includes(String(client.action)), "PILOT_CLIENT_NOT_ALLOWED", 403);
    if (client.action === "challenge") pilotClient(r.pilot, client);
    operator(r, actor);
    return;
  }
  const available = Object.values(s.staff ?? {}).filter(st => st.active && st.roles.includes("admin") &&
    st.passkeys.filter(k => k.verifiedAt).length >= 2 && r.operators.includes(operatorFingerprint(st)));
  requireCondition(!s.activation?.recovery?.active && available.length >= 2 &&
    available.some(st => st.id === actor.id), "請先完成人員備援與雙人名冊核准", 403);
  operator(r, actor);
}

// Info: (20261226 - Luphia) 網站與隔離執行端核對同一份決議。單人須有兩個不同的已核准憑證摘要，正式站不接受此欄位。
export function decisionRoster(d: Decision, r: Release) {
  requireCondition(d.release === hashOf(r) && r.operators.includes(d.operator) && r.operators.includes(d.reviewer),
    "APPROVAL_CHANGED", 409);
  if (r.pilot) {
    requireCondition(d.author === d.approver && d.operator === d.reviewer && d.confirmationKey && d.key !== d.confirmationKey &&
      r.pilot.credentials.includes(d.key) && r.pilot.credentials.includes(d.confirmationKey), "PILOT_SECOND_KEY_REQUIRED", 403);
  } else {
    requireCondition(d.author !== d.approver && d.operator !== d.reviewer && !Object.hasOwn(d, "confirmationKey"),
      "SECOND_OPERATOR_REQUIRED", 403);
  }
}

export function decisionValid(s: Store, d: Decision, r: Release) {
  decisionRoster(d, r);
  requireCondition(!s.activation?.recovery?.active && d.release === hashOf(r) &&
    d.operator === operator(r, s.staff?.[d.author]) && d.reviewer === operator(r, s.staff?.[d.approver]),
  "APPROVAL_CHANGED", 409);
  if (r.pilot) verifySoloRoster(s, r, s.staff![d.author]);
}

export function approvalPayload(topic: Topic, candidate: unknown, base: string, reason: string, proposal: string | null) {
  return { topic, candidate, base, reason, proposal };
}

export type Review = {
  topic: Topic; evidence: unknown; base: string; summary: string; expires: number;
};

// Info: (20261225 - Luphia) 呼叫者只把已解析的公開資料交給這裡。工作階段與挑戰不得共用，原始輸入及登入憑證不寫入提案。
export async function decide(s: Store, intent: StaffIntent, raw: Record<string, unknown>, review: Review) {
  exact(raw, "topic candidate base reason proposal");
  const { topic, base, reason, proposal } = raw;
  requireCondition(topic === review.topic && base === review.base && digestPattern.test(review.base), "預覽已變更，請重新核對", 409);
  requireCondition(typeof reason === "string" && reason.trim() === reason && reason.length > 0 && reason.length <= 120 &&
    !/[\x00-\x1f\x7f]|(?:0x)?[a-f\d]{64}|[\w-]{40,}/i.test(reason), "請提供簡短且不含密鑰或個資的原因");
  const a = s.activation;
  requireCondition(a?.claimed && !a.recovery?.active, "STATION_NOT_READY", 503);
  const r = release();
  const st = await currentApprover(s, intent, "activation", raw);
  const fingerprint = operator(r, st);
  if (r.pilot) verifySoloRoster(s, r, st);
  const now = Date.now();
  const pin = hashOf(r);
  const digest = hashOf([pin, topic, base, reason, review.summary, review.evidence, raw.candidate]);
  const key = hashOf(intent.proof.credentialId);
  const pending: Partial<Record<Topic, Proposal>> = a.pending ??= {};
  const p = pending[review.topic];
  requireCondition(review.expires > now && r.expires > now, "EVIDENCE_EXPIRED", 409);
  if (proposal === null) {
    requireCondition(!p || p.expires <= now || p.release !== pin || p.base !== base, "已有待覆核提案，請核對原提案或等待到期", 409);
    const item: Proposal = {
      id: randomToken(), candidate: hashOf(raw.candidate), topic: review.topic, release: pin, base: review.base, digest, reason, summary: review.summary,
      author: st.id, operator: fingerprint, key, issued: now, expires: Math.min(r.expires, now + 300_000, review.expires),
    };
    pending[review.topic] = item;
    (a.audit ??= []).push({ operation: item.id, staff: st.id, action: (r.pilot ? "activation.pilot.propose." : "activation.propose.") + review.topic, at: now });
    return { pending: item };
  }
  requireCondition(p && proposal === p.id && p.digest === digest && p.base === base && p.release === pin && p.issued <= now &&
    p.expires > now, "提案已失效或內容不一致", 409);
  requireCondition(p.key !== key, r.pilot ? "請用另一把已驗證的 Passkey 確認" : "請由另一位名冊內管理員覆核", 403);
  const decision: Decision = { ...p, approver: st.id, reviewer: fingerprint, approved: now,
    ...(r.pilot ? { confirmationKey: key } : {}) };
  decisionValid(s, decision, r);
  delete pending[review.topic];
  (a.audit ??= []).push({ operation: p.id + ".approved", staff: st.id, action: (r.pilot ? "activation.pilot.confirm." : "activation.approve.") + review.topic, at: now });
  return { decision };
}
