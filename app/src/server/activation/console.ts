import "server-only";
import { discardVotes } from "./web-files";
import { deliveryTopics, type DeliverySlot, type DeliveryState } from "@/lib/activation-delivery";
import type { Funding } from "@/lib/activation-funding";
import { deploymentSnapshot, PILOT_CHAIN } from "@/lib/config";
import { publicDeployment } from "@/lib/deployment";
import { loginScopes } from "@/lib/acceptance";
import { verifyAudit } from "../audit";
import { chainWindow, nodeStatus } from "../borg-node";
import { directory } from "../federation/vault";
import { frozen } from "../data-root";
import { HttpError } from "../http-error";
import { read, update, type Staff, type Store } from "../store";
import { decide, decisionValid, operatorFingerprint, personalRequestState, pilotRequestState, release, trustDigest, type Release, type Decision, type Review, type Topic } from "./approval";
import { personalOperator } from "./operator-policy";
import { projectReader } from "./contract-chain";
import { deliveryState } from "./delivery";
import { inspectFunding } from "./funding";
import { visibleFunding } from "./funding-ledger";
import { controlRecord } from "./control";
import { contractReview, loaded, ownerReview, PendingScan, prepareReadback, scanComplete, storeContracts } from "./contracts";
import { deploymentReview, type WorkOrder } from "./deployment";
import { directoryRetry, directoryReview } from "./directory";
import { flushEnrollmentAudit } from "./enrollment";
import { currentApprover, type StaffIntent } from "./intent";
import { randomToken } from "./passkey";
import { pilotLimits, planPin, verifySoloRoster } from "./pilot";
import { applyPrivacy, party, privacyReview, registrationMode, trialProgress } from "./private";
import { exact, guarded, hashOf, requireCondition, station, webDeployment } from "./trust";
import { rehearsalStatus } from "./web-rehearsal";
import { publishGate, siteGate } from "./web-gate";
import { deviceList, executionPlan, mandate } from "./web-mandate";
import { progress, requireDeliveryReady, stopped } from "./web-progress";
import { websiteOnly } from "./website-policy";

function optional<T>(get: () => T) {
  try { return get(); } catch { return null; }
}

export async function activationStatus(me: Staff) {
  const s = await read(), a = s.activation;
  const site = optional(station);
  const record = site && optional(() => controlRecord());
  const r = record && optional(release);
  const audit = await verifyAudit();
  const node = await nodeStatus();
  const stable = chainWindow(node);
  const stored = a?.contracts?.current;
  const active = optional(() => loaded(s));
  const fingerprint = operatorFingerprint(me);
  const personalRequest = personalRequestState(s, me, site, record, audit.ok);
  const pending = Object.values(a?.pending ?? {}).filter(p => p.expires > Date.now() && r && p.release === hashOf(r));
  const isCurrent = (d: Decision) => !!r && !!optional(() => { decisionValid(s, d, r); return true; });
  const roster = Object.values(s.staff ?? {}).filter(x => x.active && x.roles.includes("admin")).map(x => ({
    id: x.id, label: x.name, devices: x.passkeys.filter(k => k.verifiedAt).length, fingerprint: operatorFingerprint(x),
    approved: !!r && (r.operatorKeys ? personalOperator(r, x, operatorFingerprint(x)) : r.operators.includes(operatorFingerprint(x))),
  }));
  const { eligible, signers, verified, canRequest, request } = pilotRequestState(s, me, site, record, audit.ok);
  const solo = r?.pilot;
  const soloReady = !!solo && !!r && r.operators.includes(operatorFingerprint(me)) &&
    !!optional(() => { verifySoloRoster(s, r, me); return true; });
  const clients = (s.federation ? directory(s).clients : []).filter(c => c.active).map(c => {
    const options = (solo?.scopes ?? loginScopes).map(scope => {
      const p = a?.privacy?.permits[hashOf([c.id, scope])];
      const binding = optional(() => party(c, s, scope).binding);
      const valid = p && (!solo || (active?.confirmed && solo.callbacks.includes(c.redirect))) && p.expires > Date.now() && isCurrent(p.decision) && p.party === binding &&
        p.keys === a?.directory?.keys && (!p.contracts || (active?.confirmed && p.contracts === active.decision.digest));
      const probe = a?.privacy?.probes[hashOf([c.id, scope])];
      return { scope, binding, progress: probe && trialProgress(probe), report: p?.report,
        status: !p ? "closed" : !valid ? "stale" : !stable.ready ? "paused" : p.trial ? "trial" : "approved",
        expires: p?.expires, passed: p?.passed ?? 0, pilot: a?.privacy?.probes[hashOf([c.id, scope])]?.decision.id };
    });
    return { expired: c.verifiedAt + 90 * 86_400_000 <= Date.now(), id: c.id, name: c.name, origin: c.origin, revision: c.revision, expires: c.verifiedAt + 90 * 86_400_000, options };
  });
  const status = !stored ? "unconfigured" : !active ? (stored.revision !== Number(process.env.CAFECA_ACTIVE_REVISION) ?
    "loading" : "stale") : !stable.ready ? "paused" : !scanComplete(s, active.deployment,
    Math.max(active.confirmed?.block ?? 0, (node.source === "project" ? node.height ?? 0 : 0) - 3)) ? "scanning" :
    !active.confirmed || active.confirmed.release !== hashOf(r) ? "readback" : "enabled";
  const order = a?.order;
  const deliveries: Partial<Record<DeliverySlot, DeliveryState>> = {};
  let funding: Funding | null = null;
  const original = order?.request.body.plan.kind;
  const phase = !stored && !original && !deploymentSnapshot().deployed ? "wallet" :
    status === "enabled" && !a?.owner && original !== "owner" ? "owner" : null;
  const hosted = webDeployment();
  const kind = status === "enabled" ? "owner" : "wallet";
  const web = hosted && !websiteOnly() ? optional(() => {
    if (!r) return stopped(kind, "expired");
    const m = mandate(r);
    if (m.operator !== fingerprint || hashOf(deviceList(me)) !== hashOf(m.devices)) return stopped(kind, "operator");
    const state = progress(m, kind);
    if (state.phase === "offline" && a?.owner && isCurrent(a.owner.decision) &&
        status === "enabled" && active?.confirmed?.release === m.release) {
      return { ...state, kind: "owner" as const, issue: "none" as const, phase: "complete" as const, confirmed: 1, total: 1 };
    }
    if (state.phase === "review" || state.phase === "resume") {
      if (order && hashOf(order.request) === state.digest) return { ...state, phase: "signing" as const, digest: null };
    }
    return state;
  }) ?? stopped(kind, "provision") : null;
  const allowed = !!record?.claimed && !frozen() && audit.ok && !process.env.CAFECA_ADMIN_SETUP && !process.env.CAFECA_ADMIN_RECOVERY &&
    !process.env.DEPLOYER_PRIVATE_KEY && stable.ready && !!r?.operators.includes(operatorFingerprint(me));
  if (r && allowed && (!solo || (soloReady && a?.directory?.installed && s.federation))) {
    for (const slot of Object.keys(deliveryTopics) as DeliverySlot[]) {
      if (r.pilot || hosted ? slot !== "deployment" : slot !== "wallet" && slot !== "owner") deliveries[slot] = deliveryState(slot, r);
    }
    if (solo?.chainId === PILOT_CHAIN && phase && node.source === "project" && node.height && node.blockHash) {
      try {
        const f = await inspectFunding(projectReader(), solo, phase, { height: node.height, hash: node.blockHash as `0x${string}` });
        requireCondition(r.expires > Date.now() && (!pending.length || f.state === "ready"), "CHECK_ORDER");
        funding = visibleFunding(solo, f);
      } catch { funding = { state: "blocked" }; }
    }
  }
  const rehearsal = allowed && soloReady && r && web?.issue === "provision" && phase === "wallet" &&
    solo?.chainId === PILOT_CHAIN && solo.mining?.claimed && funding?.state === "ready" &&
    Object.values(deliveries).every(d => d.state === "waiting") ?
    optional(() => rehearsalStatus(s, me, r)) : null;
  return {
    deliveries, funding, web, rehearsal, websiteOnly: websiteOnly(),
    registration: websiteOnly() && audit.ok ? await registrationMode(s).catch(() => "closed" as const) : null,
    individual: { active: !!r?.operatorKeys, request: personalRequest, ready: !!r?.operatorKeys && personalOperator(r, me, fingerprint) },
    pilot: {
      eligible, active: !!solo, ready: soloReady, callbacks: solo?.callbacks ?? [], scopes: solo?.scopes ?? [],
      deadline: r && solo ? Math.min(r.expires, Date.now() + 86_400_000) : null,
      credentials: verified, signers, canRequest, cohort: !!a?.pilotCohort, limits: solo && pilotLimits(solo),
      request,
    },
    managed: guarded(), me: me.id, origin: site?.origin, rpId: site?.rpId, project: site?.project,
    environment: site?.environment, purpose: site?.purpose, generation: site?.generation, volume: site?.volume,
    commit: process.env.CALOUD_COMMIT, anchor: record?.anchor, trust: trustDigest(), snapshot: record?.head,
    release: r ? { digest: hashOf(r), image: r.image, compose: r.compose, runner: r.runner, restore: r.restore, expires: r.expires } : null,
    audit: { ok: audit.ok, head: audit.head, count: audit.count }, locked: frozen(), claimed: !!record?.claimed,
    epoch: a?.privacy?.epoch, setupRemoved: !process.env.CAFECA_ADMIN_SETUP, roster, node, stable, pending, clients,
    directory: { installed: !!a?.directory?.installed && !!s.federation, retry: directoryRetry(s, r), operation: a?.directory?.decision.id, keys: a?.directory?.keys },
    contracts: { status, revision: stored?.revision ?? 0, active: Number(process.env.CAFECA_ACTIVE_REVISION ?? 0),
      height: s.keyDirectorySync?.lastBlock, automatic: process.env.CAFECA_SUPERVISED === "1",
      browser: hosted && active ? hashOf(publicDeployment(active.deployment)) : null,
      evidence: active?.decision.digest, wallet: deploymentSnapshot().deployed,
      history: a?.contracts?.previous.map(v => ({ revision: v.revision, at: v.at, digest: v.decision.digest })) ?? [] },
    owner: a?.owner?.factory, ownerReady: !!a?.owner && isCurrent(a.owner.decision) && stable.ready,
    // Info: (20261228 - Luphia) 過期工單可能已有交易。只保留其類別提示先核對收據，不延長可匯出或派送的期限。
    lastOrderKind: order?.request.body.plan.kind ?? null,
    order: !hosted && order && isCurrent(order.decision) && order.decision.expires > Date.now() ? order : null,
  };
}

function pinOrders(a: NonNullable<Store["activation"]>, r: Release) {
  const scope = executionPlan(r);
  if (scope) a.pilotPlans ??= planPin(scope);
}

type Evaluated = {
  review: Review; details?: unknown;
  execution?: Awaited<ReturnType<typeof deploymentReview>>["execution"];
  apply: (decision: Decision) => { automatic?: boolean; revision?: number } | void;
};

async function evaluate(s: Store, topic: unknown, input: unknown): Promise<Evaluated> {
  const a = s.activation;
  requireCondition(a?.claimed && !a.recovery?.active && !a.audit?.length, "站台尚未就緒，請先完成認領、復原及稽核寫入", 409);
  requireCondition(!process.env.CAFECA_ADMIN_SETUP &&
    !process.env.CAFECA_ADMIN_RECOVERY && !process.env.DEPLOYER_PRIVATE_KEY, "請先移除已用的認領、復原設定與部署者私鑰", 409);
  requireCondition((await verifyAudit()).ok, "AUDIT_CHANGED", 503);
  const r = release();
  if (r.pilot) requireCondition(!a.pilotPlans || a.pilotPlans === planPin(r.pilot), "PILOT_PLAN_LOCKED", 409);
  if (webDeployment() && (topic === "deploy" || topic === "import" || topic === "borg")) {
    const m = requireDeliveryReady(r, topic, input);
    const { stage, order } = siteGate(s, r, m);
    const state = progress(m, "wallet");
    requireCondition(stage === state.kind && (!order || hashOf(order.request) !== state.digest), "WEB_NOT_READY", 409);
  }
  if (topic === "directory") {
    const review = directoryReview(s, input);
    return { review, apply(decision) {
      a.directory = { keys: (input as { keys: string }).keys, decision };
      if (process.env.CAFECA_PILOT_SUPPLY === "sealed-v1") a.directory.supply = "sealed-v1";
    } };
  }
  if (topic === "import") {
    const { review, changes, d, height, receipts } = await contractReview(s, input);
    return { review, details: { changes, deployment: d, height, receipts }, apply(decision) {
      pinOrders(a, r);
      return storeContracts(s, input, d, decision);
    } };
  }
  if (topic === "borg") {
    const { review, factory, code, receipts } = await ownerReview(s, input);
    return { review, details: { factory, code, receipts }, apply(decision) {
      s.borgSettings = { ...s.borgSettings, ownerFactory: factory, updatedAt: Date.now(), updatedBy: decision.approver };
      a.owner = { factory, code, decision };
    } };
  }
  if (topic === "deploy") {
    const { review, execution, ...details } = await deploymentReview(s, input);
    return { review, details, execution,
      apply(decision) { pinOrders(a, r); a.order = { request: input as WorkOrder["request"], decision }; } };
  }
  requireCondition(topic === "private" || topic === "pilot", "未知操作");
  const result = await privacyReview(s, topic, input);
  return { review: result.review, details: { scope: result.m.scope, passed: result.passed, trial: result.trial },
    apply(decision) { if (r.pilot) a.pilotCohort ??= hashOf([...result.m.testers].sort()); applyPrivacy(s, result, decision); } };
}

// Info: (20261228 - Luphia) 頁面讀取後節點可能又前進。只在消耗挑戰前、釋放資料鎖後追上索引，重新讀取及核對整份提案。
async function afterScan<T>(eligible: boolean, operation: () => Promise<T>): Promise<T> {
  for (let pass = 0; ; pass++) {
    try { return await operation(); }
    catch (error) {
      if (!(error instanceof PendingScan) || !eligible || pass >= 3 || !webDeployment()) throw error;
      const { syncKeyDirectory } = await import("../passkey-auth/key-sync");
      await syncKeyDirectory({ force: true });
    }
  }
}

export async function previewOperation(topic: unknown, candidate: unknown) {
  const { review, details, execution } = await afterScan(topic === "deploy" || topic === "borg",
    async () => evaluate(await read(), topic, candidate));
  const { summary, base, expires } = review;
  return { topic: review.topic, summary, base, expires, details, execution, digest: hashOf(candidate) };
}

export async function approveOperation(intent: StaffIntent, raw: Record<string, unknown>) {
  return afterScan(raw.action === "readback" || raw.topic === "deploy" || raw.topic === "borg",
    () => commitOperation(intent, raw));
}

async function commitOperation(intent: StaffIntent, raw: Record<string, unknown>) {
  const result = await update(async s => {
    const a = s.activation;
    requireCondition(a && !a.recovery?.active && !a.audit?.length, "STATION_NOT_READY", 503);
    if (raw.action === "readback" || raw.action === "pause") {
      if (raw.action === "readback") {
        exact(raw, "action deployment revision");
        requireCondition(a.contracts?.current.revision === raw.revision, "RELOAD_REQUIRED", 409);
      } else exact(raw, "action epoch");
      const apply = raw.action === "readback" ? await prepareReadback(s, raw.deployment) : null;
      const me = await currentApprover(s, intent, "activation", raw);
      if (apply) {
        const r = release();
        if (r.pilot) verifySoloRoster(s, r, me);
        if (webDeployment()) {
          const m = mandate(r);
          requireCondition(m.operator === operatorFingerprint(me) && siteGate(s, r, m).stage === "readback", "WEB_OPERATOR", 403);
        }
        await apply();
      } else {
        const p = a.privacy;
        requireCondition(p && p.epoch === raw.epoch, "請重新載入目前授權", 409);
        a.privacy = { epoch: p.epoch + 1, permits: {}, probes: {} };
        delete a.pending?.pilot;
        delete a.pending?.private;
      }
      a.audit = [{ operation: randomToken(), staff: me.id, at: Date.now(), action: "activation." + raw.action }];
      return { approved: true, automatic: false };
    }
    const plan = await evaluate(s, raw.topic as Topic, raw.candidate);
    if (webDeployment() && (raw.topic === "deploy" || raw.topic === "import" || raw.topic === "borg")) {
      const m = requireDeliveryReady(release(), raw.topic, raw.candidate);
      requireCondition(m.operator === operatorFingerprint(intent.staff), "WEB_OPERATOR", 403);
    }
    const { pending, decision } = await decide(s, intent, raw, plan.review);
    if (pending) return { approved: false, pending, automatic: false };
    const changed = plan.apply(decision);
    if (webDeployment() && (raw.topic === "import" || raw.topic === "borg")) discardVotes();
    return { approved: true, automatic: changed?.automatic ?? false, revision: changed?.revision };
  });
  await flushEnrollmentAudit();
  if (webDeployment()) await publishGate();
  return result;
}

export async function consoleResponse(run: () => Promise<unknown>) {
  const headers = { "cache-control": "private, no-store", "referrer-policy": "no-referrer" };
  try { return Response.json(await run(), { headers }); }
  catch (e) {
    const safe = e instanceof HttpError && !/[<>{}\\]|0x[0-9a-f]{32}|https?:|[\r\n]/i.test(e.message);
    return Response.json({ error: safe ? e.message.slice(0, 150) : "無法驗證站台或鏈上證據，請核對版本及節點後重試" },
      { headers, status: e instanceof HttpError ? e.status : 503 });
  }
}
