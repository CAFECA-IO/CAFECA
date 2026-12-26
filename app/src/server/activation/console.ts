import "server-only";
import { deploymentSnapshot } from "@/lib/config";
import { loginScopes } from "@/lib/acceptance";
import { verifyAudit } from "../audit";
import { chainWindow, nodeStatus } from "../borg-node";
import { directory } from "../federation/vault";
import { frozen } from "../data-root";
import { HttpError } from "../http-error";
import { read, update, type Staff, type Store } from "../store";
import { decide, decisionValid, operatorFingerprint, release, trustDigest, type Release, type Decision, type Review, type Topic } from "./approval";
import { controlRecord } from "./control";
import { contractReview, loaded, ownerReview, scanComplete, storeContracts, verifyReadback } from "./contracts";
import { deploymentReview, type WorkOrder } from "./deployment";
import { directoryRetry, directoryReview } from "./directory";
import { flushEnrollmentAudit } from "./enrollment";
import { currentApprover, type StaffIntent } from "./intent";
import { randomToken } from "./passkey";
import { credentialPins, pilotLimits, pilotSite, planPin, verifySoloRoster } from "./pilot";
import { applyPrivacy, party, privacyReview, trialProgress } from "./private";
import { exact, guarded, hashOf, preapprovedKey, requireCondition, station } from "./trust";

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
  const pending = Object.values(a?.pending ?? {}).filter(p => p.expires > Date.now() && r && p.release === hashOf(r));
  const isCurrent = (d: Decision) => !!r && !!optional(() => { decisionValid(s, d, r); return true; });
  const roster = Object.values(s.staff ?? {}).filter(x => x.active && x.roles.includes("admin")).map(x => ({
    id: x.id, label: x.name, devices: x.passkeys.filter(k => k.verifiedAt).length, fingerprint: operatorFingerprint(x),
    approved: !!r?.operators.includes(operatorFingerprint(x)),
  }));
  const eligible = !!site && pilotSite(site);
  const solo = r?.pilot;
  const signers = (["CONTRACT", "WORKER", "ACCEPTANCE"] as const).every(key => !!optional(() => preapprovedKey(key)));
  const verified = eligible ? credentialPins(me) : [];
  const canRequest = eligible && !!record?.claimed && !!a && a.claimed.staff === me.id && !a.recovery?.active &&
    roster.length === 1 && me.roles.length === 1 && me.roles[0] === "admin" && me.active &&
    audit.ok && !frozen() && !process.env.CAFECA_ADMIN_SETUP && !process.env.CAFECA_ADMIN_RECOVERY &&
    !process.env.DEPLOYER_PRIVATE_KEY && verified.length >= 2 && verified.length === me.passkeys.length &&
    new Set(me.passkeys.map(k => k.qx.toLowerCase() + k.qy.toLowerCase())).size === verified.length && signers;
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
  return {
    pilot: {
      eligible, active: !!solo, ready: soloReady, callbacks: solo?.callbacks ?? [], scopes: solo?.scopes ?? [],
      deadline: r && solo ? Math.min(r.expires, Date.now() + 86_400_000) : null,
      credentials: verified, signers, canRequest, cohort: !!a?.pilotCohort, limits: solo && pilotLimits(solo),
      request: canRequest && site && record ? { origin: site.origin, project: site.project, anchor: record.anchor,
        commit: process.env.CALOUD_COMMIT, trust: trustDigest(), operators: [operatorFingerprint(me)], credentials: verified } : null,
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
      evidence: active?.decision.digest, wallet: deploymentSnapshot().deployed,
      history: a?.contracts?.previous.map(v => ({ revision: v.revision, at: v.at, digest: v.decision.digest })) ?? [] },
    owner: a?.owner?.factory, ownerReady: !!a?.owner && isCurrent(a.owner.decision) && stable.ready, order: order && isCurrent(order.decision) && order.decision.expires > Date.now() ? order : null,
  };
}

function pinOrders(a: NonNullable<Store["activation"]>, r: Release) {
  if (r.pilot) a.pilotPlans ??= planPin(r.pilot);
}

type Evaluated = {
  review: Review; details?: unknown;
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
  if (topic === "directory") {
    const review = directoryReview(s, input);
    return { review, apply(decision) { a.directory = { keys: (input as { keys: string }).keys, decision }; } };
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
    const { review, ...details } = await deploymentReview(s, input);
    return { review, details, apply(decision) { pinOrders(a, r); a.order = { request: input as WorkOrder["request"], decision }; } };
  }
  requireCondition(topic === "private" || topic === "pilot", "未知操作");
  const result = await privacyReview(s, topic, input);
  return { review: result.review, details: { scope: result.m.scope, passed: result.passed, trial: result.trial },
    apply(decision) { if (r.pilot) a.pilotCohort ??= hashOf([...result.m.testers].sort()); applyPrivacy(s, result, decision); } };
}

export async function previewOperation(topic: unknown, candidate: unknown) {
  const { review, details } = await evaluate(await read(), topic, candidate);
  const { summary, base, expires } = review;
  return { topic: review.topic, summary, base, expires, details, digest: hashOf(candidate) };
}

export async function approveOperation(intent: StaffIntent, raw: Record<string, unknown>) {
  const result = await update(async s => {
    const a = s.activation;
    requireCondition(a && !a.recovery?.active && !a.audit?.length, "STATION_NOT_READY", 503);
    if (raw.action === "readback" || raw.action === "pause") {
      const me = await currentApprover(s, intent, "activation", raw);
      if (raw.action === "readback") {
        exact(raw, "action deployment revision");
        requireCondition(a.contracts?.current.revision === raw.revision, "RELOAD_REQUIRED", 409);
        const r = release();
        if (r.pilot) verifySoloRoster(s, r, me);
        await verifyReadback(s, raw.deployment);
      } else {
        exact(raw, "action epoch");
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
    const { pending, decision } = await decide(s, intent, raw, plan.review);
    if (pending) return { approved: false, pending, automatic: false };
    const changed = plan.apply(decision);
    return { approved: true, automatic: changed?.automatic ?? false, revision: changed?.revision };
  });
  await flushEnrollmentAudit();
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
