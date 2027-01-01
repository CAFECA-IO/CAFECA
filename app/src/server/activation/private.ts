import "server-only";
import { createHmac } from "node:crypto";
import { p256 } from "@noble/curves/p256";
import { DEPLOYMENT, type Deployment } from "@/lib/config";
import { predictAccount } from "../passkey-auth/identities";
import { address } from "./contract-policy";
import { acceptanceVersion, loginScopes, requiredChecks } from "@/lib/acceptance";
import { BORG_NODE } from "../borg-node";
import { liveClient } from "../federation/clients";
import { directory, ensure, type Client } from "../federation/vault";
import { env } from "../env";
import { read, type Store } from "../store";
import { decisionValid, release, type Decision, type Review } from "./approval";
import { finalized, hexDigest, registrationVersion, requireLiveContracts, scanComplete } from "./contracts";
import { keyVersion } from "./directory";
import { websiteRegistrationAllowed } from "./directory-material";
import { pilotClient, pilotScopes } from "./pilot";
import { websiteOnly } from "./website-policy";
import { certified, digestPattern, exact, guarded, hashOf, preapprovedKey, requireCondition, station, withinWindow } from "./trust";

export type Party = { id: string; revision: number; origin: string; binding: string };
export type Acceptance = {
  epoch: number;
  anchor: string; release: string; issuer: string; keys: string; scope: string; parties: [Party, Party]; testers: string[];
  contracts: string | null; issued: number; expires: number; target: string | null; pilot: string | null;
  report: { version: string; checks: Record<string, number>; run?: string; evidence?: Record<string, string> } | null;
};
type Permit = { decision: Decision; keys: string; scope: string; party: string; contracts: string | null;
  testers: string[]; trial: boolean; expires: number; passed: number; report?: string;
  counts?: { logins: number[]; cancellations: number } };
export type PrivacySettings = { epoch: number; permits: Record<string, Permit>; probes: Record<string, Permit> };
export const testerTag = (id: string) => createHmac("sha256", env.recordSecret()).update(
  JSON.stringify(["cafeca/testing/2", station().origin, id.toLowerCase()])).digest("hex");

// Info: (20261225 - Luphia) 僅供離線維護。新站先用三把專用測試公鑰和已讀回的工廠預測帳戶，不必先開放會員註冊。
export function testerTags(list: unknown, deployment?: Pick<Deployment, "deployed" | "factory" | "factory3" | "accountImpl">) {
  requireCondition(Array.isArray(list) && list.length === 3, "TEST_COHORT_INVALID");
  const testers = list.map(k => {
    if (!deployment) {
      requireCondition(address(k), "TEST_COHORT_INVALID");
      return testerTag(k);
    }
    exact(k, "qx qy");
    const factory = deployment.factory3 ?? deployment.factory;
    requireCondition(deployment.deployed && factory && deployment.accountImpl &&
      hexDigest(k.qx) && hexDigest(k.qy), "TEST_KEYS_INVALID");
    p256.ProjectivePoint.fromHex("04" + k.qx.slice(2) + k.qy.slice(2)).assertValidity();
    return testerTag(predictAccount(factory, deployment.accountImpl, k.qx, k.qy));
  });
  requireCondition(new Set(testers).size === 3, "TEST_COHORT_INVALID");
  return { testers };
}

export function party(c: Client, s: Store, scope: string): Party {
  const rp = c.disclosureRp && s.relyingParties?.[c.disclosureRp];
  const receipt = scope.includes("receipt");
  if (receipt) ensure(rp && rp.active && rp.dpa && rp.domains.includes(c.origin), "invalid_scope", 403);
  return { id: c.id, revision: c.revision, origin: c.origin,
    binding: hashOf([c.id, c.revision, c.origin, c.redirect, c.login, c.evidence, c.verifiedAt,
      receipt && rp ? [rp.id, rp.domains, rp.dpa] : null]) };
}
const permission = (client: string, scope: string) => hashOf([client, scope]);
const day = 86_400_000;
const scopes = (scope: string) => (loginScopes as readonly string[]).includes(scope);

// Info: (20261226 - Luphia) 只在試辦期間累計三個名冊位置的兌換及取消件數。後台只讀合計，不傳出代號、金鑰或帳戶。
export function recordTrial(s: Store, client: string, scope: string, account?: string) {
  const key = permission(client, scope);
  const p = s.activation?.privacy?.probes[key];
  if (!p?.decision.confirmationKey || p.decision.id !== s.activation?.privacy?.permits[key]?.decision.id) return;
  const tally = p.counts ??= { logins: [0, 0, 0], cancellations: 0 };
  if (account === undefined) tally.cancellations++;
  else {
    const i = p.testers.indexOf(testerTag(account));
    ensure(i >= 0 && i < 3, "access_denied", 403);
    tally.logins[i]++;
  }
}

export function trialProgress(p: Permit) {
  const logins = p.counts?.logins ?? [];
  const total = logins.reduce((a, b) => a + b, 0);
  const distinct = logins.filter(n => n > 0).length;
  const cancelled = p.counts?.cancellations ?? 0;
  return { total, distinct, cancelled, ready: total >= 4 && distinct === 3 && cancelled > 0 };
}

export function validateChecks(scope: string, report: unknown, run?: string) {
  exact(report, run ? "version checks run evidence" : "version checks");
  requireCondition(scopes(scope) && report.version === acceptanceVersion, "ACCEPTANCE_VERSION");
  const fields = requiredChecks(scope);
  exact(report.checks, fields.join(" "));
  requireCondition(Object.values(report.checks).every(v => typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v <= 10_000),
    "ACCEPTANCE_FAILED");
  if (run) {
    requireCondition(report.run === run, "PILOT_RUN_CHANGED");
    exact(report.evidence, fields.join(" "));
    const evidence = Object.values(report.evidence);
    requireCondition(evidence.every(x => typeof x === "string" && digestPattern.test(x) && !/^0+$/.test(x)) &&
      new Set(evidence).size === fields.length, "PILOT_EVIDENCE_REQUIRED");
    const expected = { issuer: 2, endpoints: 2, currentKey: 2, httpsCallbacks: 2, consent: 8, deny: 2,
      sameAccount: 2, accountsDistinct: 6, sitesDistinct: 3, claimAllowlist: 8,
      ...(scope.includes("pairwise_id") ? { samePerson: 2, differentPerson: 2, differentInstitution: 2 } : {}) };
    const counts = report.checks;
    requireCondition(Object.entries(expected).every(([key, n]) => counts[key] === n), "PILOT_SDK_COUNTS");
  }
  return fields.length;
}

async function chainEvidence(s: Store, scope: string, solo = false) {
  if (solo || scope.includes("l2")) return (await requireLiveContracts(s)).evidence;
  await finalized();
  return null;
}

// Info: (20261226 - Luphia) 擴大試辦範圍前，兩家機構在同一份合約、名冊及金鑰版本的前一項都必須仍然有效。
function previousScope(s: Store, m: Acceptance, r: ReturnType<typeof release>) {
  const previous = pilotScopes[pilotScopes.findIndex(x => x === m.scope) - 1];
  if (!previous) return;
  for (const c of m.parties) {
    const p = s.activation?.privacy?.permits[permission(c.id, previous)];
    requireCondition(p?.trial && p.passed === requiredChecks(previous).length && p.report &&
      p.expires > Date.now() && p.keys === m.keys && p.contracts === m.contracts && p.party === c.binding &&
      hashOf(p.testers) === hashOf(m.testers), "PILOT_PREVIOUS_SCOPE_REQUIRED", 409);
    decisionValid(s, p.decision, r);
  }
}

// Info: (20261225 - Luphia) 名冊只留站內 HMAC 標記，機構不取得帳戶地址。兩個來源必須獨立，每次只核准一家及一個精確範圍。
export async function privacyReview(s: Store, topic: "pilot" | "private", candidate: unknown) {
  const m = certified<Acceptance>(topic, candidate, [preapprovedKey("ACCEPTANCE")]);
  exact(m, "epoch anchor release issuer keys scope parties testers contracts issued expires target pilot report");
  const r = release();
  requireCondition(m.anchor === r.anchor && m.release === hashOf(r) && m.issuer === station().origin &&
    scopes(m.scope) && s.activation?.directory?.installed && s.activation.directory.keys === m.keys && await keyVersion() === m.keys &&
    withinWindow(m.issued, m.expires, day), "ACCEPTANCE_CONTEXT_MISMATCH", 409);
  requireCondition(Array.isArray(m.testers) && m.testers.length === 3 &&
    new Set(m.testers).size === 3 && m.testers.every(v => typeof v === "string" && digestPattern.test(v)) &&
    Array.isArray(m.parties) && m.parties.length === 2, "TEST_COHORT_INVALID");
  const d = directory(s);
  if (r.pilot) {
    requireCondition(r.pilot.scopes.includes(m.scope) && r.pilot.callbacks.length === 2 &&
      m.expires <= r.expires && (!s.activation.pilotCohort || s.activation.pilotCohort === hashOf([...m.testers].sort())),
    "PILOT_SCOPE_OR_COHORT", 403);
  }
  for (const p of m.parties) {
    exact(p, "id revision origin binding");
    const c = liveClient(d, p.id);
    if (r.pilot) pilotClient(r.pilot, c);
    requireCondition(hashOf(party(c, s, m.scope)) === hashOf(p), "RP_REVISION_CHANGED", 409);
  }
  const [one, two] = m.parties;
  requireCondition(one.id !== two.id && new Set([new URL(one.origin).hostname, new URL(two.origin).hostname, station().rpId]).size === 3,
    "INDEPENDENT_PARTIES_REQUIRED");
  if (r.pilot) previousScope(s, m, r);
  const previous = s.activation.privacy;
  requireCondition(m.epoch === (previous?.epoch ?? 0), "ACCEPTANCE_CHANGED", 409);
  const prior = m.parties.map(c => previous?.probes[permission(c.id, m.scope)]);
  let passed = 0;
  if (topic === "pilot") {
    requireCondition(m.target === null && m.pilot === null && m.report === null, "INVALID_PILOT");
  } else {
    if (r.pilot) requireCondition(typeof m.pilot === "string" && m.pilot.length > 0, "PILOT_RUN_REQUIRED");
    passed = validateChecks(m.scope, m.report, r.pilot ? m.pilot! : undefined);
    const current = previous?.permits[permission(m.target ?? "", m.scope)];
    requireCondition(current?.decision.topic === "pilot" && current.decision.id === m.pilot, "REPEAT_PILOT", 409);
    requireCondition(m.target === one.id || m.target === two.id, "RP_REQUIRED");
    for (const [index, p] of prior.entries()) {
      requireCondition(p && p.decision.topic === "pilot" && p.decision.id === m.pilot &&
        m.issued >= p.decision.approved && Date.now() < p.expires && p.party === m.parties[index].binding &&
        hashOf(p.testers) === hashOf(m.testers) && p.contracts === m.contracts && p.keys === m.keys, "REPEAT_PILOT", 409);
      decisionValid(s, p.decision, r);
      if (r.pilot) requireCondition(trialProgress(p).ready && m.expires <= p.expires, "PILOT_ACTIVITY_REQUIRED", 409);
    }
  }
  requireCondition(await chainEvidence(s, m.scope, !!r.pilot) === m.contracts, "CONTRACT_EVIDENCE_CHANGED", 409);
  const trial = topic === "pilot" || station().purpose === "pilot" || (m.scope.includes("l2") && BORG_NODE.chainId === 28222);
  const review: Review = { topic, expires: m.expires, evidence: m,
    base: hashOf([previous?.epoch, m.keys, m.parties, m.scope, prior.map(p => p?.decision.id)]),
    summary: (trial ? "僅驗收" : "機構開放") + " · " + m.scope + " · " +
      m.parties.filter(c => !m.target || c.id === m.target).map(c => c.origin).join("、") + " · " + passed + " 項",
  };
  return { review, m, passed, trial };
}

export function applyPrivacy(s: Store, data: Awaited<ReturnType<typeof privacyReview>>, decision: Decision) {
  const { m, passed, trial } = data;
  const privacy: PrivacySettings = s.activation!.privacy ??= { epoch: 0, permits: {}, probes: {} };
  if (decision.topic === "pilot") {
    // Info: (20261225 - Luphia) 同一時間僅一組受限驗收機構，重新試辦不會替換既有正式授權。
    privacy.probes = {};
    for (const [key, p] of Object.entries(privacy.permits)) if (p.trial &&
      (p.scope === m.scope || !m.parties.some(c => permission(c.id, p.scope) === key) || hashOf(p.testers) !== hashOf(m.testers)))
      delete privacy.permits[key];
  }
  for (const c of m.parties) if (!m.target || c.id === m.target) {
    const key = permission(c.id, m.scope);
    requireCondition(decision.topic !== "pilot" || !privacy.permits[key], "請先暫停此機構範圍", 409);
    const expiry = decision.topic === "pilot" || decision.confirmationKey ? m.expires : Math.min(release().expires, decision.approved + 90 * day);
    privacy.permits[key] = { decision, scope: m.scope, keys: m.keys, party: c.binding, contracts: m.contracts,
      testers: trial ? m.testers : [], trial, expires: expiry, passed, ...(m.report ? { report: hashOf(m.report) } : {}) };
    if (decision.topic === "pilot") privacy.probes[key] = privacy.permits[key];
  }
  privacy.epoch++;
}

// Info: (20261225 - Luphia) 請求、同意、兌換、權限複查和收據均須重讀目前授權，任何升降級都使舊票據失效。
export async function privatePermission(s: Store, c: Client, scope: string, account?: string) {
  if (!guarded()) return undefined;
  ensure(!websiteOnly(), "access_denied", 403);
  const client = liveClient(directory(s), c.id);
  ensure(client.revision === c.revision && party(client, s, scope).binding === party(c, s, scope).binding, "access_denied", 403);
  const p = s.activation?.privacy?.permits[permission(c.id, scope)];
  ensure(p && p.expires > Date.now() && p.scope === scope && p.party === party(c, s, scope).binding &&
    s.activation?.directory?.installed && s.activation.directory.keys === p.keys &&
    (!p.trial || !account || p.testers.includes(testerTag(account))), "access_denied", 403);
  const r = release();
  decisionValid(s, p.decision, r);
  if (r.pilot) {
    pilotClient(r.pilot, c);
    ensure(p.trial && r.pilot.scopes.includes(scope) && s.activation?.pilotCohort === hashOf([...p.testers].sort()),
      "access_denied", 403);
  }
  ensure(await keyVersion() === p.keys && await chainEvidence(s, scope, !!r.pilot) === p.contracts && p.expires > Date.now(), "temporarily_unavailable", 503);
  return hashOf([p.decision.id, c.id, p.party, scope, p.keys, p.contracts]);
}

// Info: (20261225 - Luphia) 停用機構或修改回呼後，舊試辦名冊也不得繼續開放新會員登記。
function trialAllows(s: Store, tag?: string) {
  const r = release(), d = directory(s), privacy = s.activation?.privacy;
  return d.clients.some(c => loginScopes.some(scope => {
    const p = privacy?.permits[permission(c.id, scope)];
    if (!p?.trial || p.expires <= Date.now() || (tag && !p.testers.includes(tag)) ||
      !s.activation?.directory?.installed || s.activation.directory.keys !== p.keys) return false;
    try {
      decisionValid(s, p.decision, r);
      if (r.pilot) {
        pilotClient(r.pilot, c);
        const current = s.activation.contracts?.current;
        if (!r.pilot.scopes.includes(scope) || s.activation.pilotCohort !== hashOf([...p.testers].sort()) ||
          current?.confirmed?.release !== hashOf(r) || current.decision.digest !== p.contracts) return false;
      }
      return p.party === party(liveClient(d, c.id), s, scope).binding;
    } catch { return false; }
  }));
}

export type RegistrationMode = "open" | "pilot" | "public-pilot" | "closed" | "syncing";

export async function registrationMode(s: Store): Promise<RegistrationMode> {
  let current;
  try { current = registrationVersion(s); }
  catch { return "closed"; }
  if (!current.deployment.deployed || !current.confirmed) return "closed";
  const head = await finalized().catch(() => null);
  if (!head || head.height < current.confirmed.block ||
      !scanComplete(s, current.deployment, Math.max(current.confirmed.block, head.height - 3))) return "syncing";
  if (station().purpose === "service") return "open";
  if (websiteOnly()) return s.activation?.directory?.keys === await keyVersion() ? "public-pilot" : "closed";
  return trialAllows(s) && s.activation?.directory?.keys === await keyVersion() ? "pilot" : "closed";
}

// Info: (20261231 - Luphia) 首頁與註冊頁只公開可用的操作。目錄失效時仍保留既有身分的登入入口。
export async function registrationForPage(): Promise<RegistrationMode> {
  if (!DEPLOYMENT.deployed) return "closed";
  if (!guarded()) return "open";
  return read().then(registrationMode).catch(() => "closed");
}

export function restrictRegistration(s: Store, account: string) {
  if (!guarded() || station().purpose !== "pilot") return;
  ensure(websiteOnly() ? websiteRegistrationAllowed(s) : trialAllows(s, testerTag(account)), "僅開放指定驗收身分", 403);
}
