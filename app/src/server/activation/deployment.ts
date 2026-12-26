import "server-only";
import type { Hex, PublicClient } from "viem";
import { BORG_NODE } from "../borg-node";
import { ownerConfig } from "../borg/config";
import type { Store } from "../store";
import { decisionRoster, release, type Decision, type Release, type Review } from "./approval";
import { projectReader } from "./contract-chain";
import { finalized, hexDigest, requireLiveContracts } from "./contracts";
import { pilotOrder, planPin } from "./pilot";
import { program, type Program } from "./program";
import { finalizedStep, remaining, type Compiled } from "./transactions";
import { certified, exact, hashOf, preapprovedKey, requireCondition, withinWindow, type Certificate } from "./trust";

export type Plan = {
  anchor: string; release: string; revision: number; chainId: number; genesis: Hex; issued: number; expires: number;
  plan: Program; digest: string; completed: Hex[];
};
export type WorkOrder = { request: Certificate<Plan>; decision: Decision };

export function verifyPlan(candidate: unknown, r: Release) {
  const b = certified<Plan>("deployment", candidate, [preapprovedKey("CONTRACT")]);
  exact(b, "anchor release revision chainId genesis issued expires plan digest completed");
  preapprovedKey("WORKER");
  requireCondition(b.chainId === BORG_NODE.chainId && b.genesis === BORG_NODE.genesis && b.anchor === r.anchor &&
    b.release === hashOf(r) && withinWindow(b.issued, b.expires, 86_400_000) && Number.isSafeInteger(b.revision) && b.revision >= 0,
  "WRONG_DEPLOYMENT_SITE");
  const built = program(b.plan, b.chainId);
  requireCondition(b.digest === built.digest && Array.isArray(b.completed) && b.completed.length < built.steps.length &&
    b.completed.every(hexDigest) && b.completed.length === new Set(b.completed).size, "PLAN_MISMATCH");
  if (r.pilot) pilotOrder(r.pilot, built, b.revision);
  return { b, built };
}

export function verifiedOrder(order: WorkOrder, r: Release) {
  exact(order, "request decision");
  const d = order.decision;
  exact(d, "id candidate topic release base digest reason summary author operator key issued expires approver reviewer approved" +
    (r.pilot ? " confirmationKey" : ""));
  const { b, built } = verifyPlan(order.request, r);
  decisionRoster(d, r);
  requireCondition(d.topic === "deploy" && d.candidate === hashOf(order.request) &&
    d.digest === hashOf([d.release, d.topic, d.base, d.reason, d.summary, b, order.request]) &&
    withinWindow(d.issued, d.expires, 300_000) && d.issued >= Math.max(b.issued, r.issued) &&
    Number.isSafeInteger(d.approved) && d.issued <= d.approved && d.approved <= Date.now() &&
    d.expires <= Math.min(b.expires, r.expires), "ORDER_NOT_CURRENT");
  return { built, b, d };
}

export async function preflight(client: PublicClient, built: Compiled, done: Hex[], height: number, chainId: number) {
  for (const [i, hash] of done.entries()) await finalizedStep(client, built, i, hash, chainId, height);
  const offset = done.length;
  const remainingCost = remaining(built, offset);
  const address = built.plan.roles.deployer;
  const [confirmed, pending, balance] = await Promise.all([
    client.getTransactionCount({ address, blockNumber: BigInt(height) }),
    client.getTransactionCount({ address, blockTag: "pending" }),
    client.getBalance({ address, blockNumber: BigInt(height) }),
  ]);
  requireCondition(confirmed === pending && confirmed === built.plan.nonce + offset, "RECONCILE_NONCE", 409);
  requireCondition(balance >= remainingCost.maxFee + remainingCost.principal, "BOLT_INSUFFICIENT", 409);
  for (const s of built.steps.slice(offset)) if (s.created) {
    const present = await client.getCode({ address: s.created, blockNumber: BigInt(height) });
    requireCondition(!present || present === "0x", "CREATE_OCCUPIED", 409);
  }
  return remainingCost;
}

export async function deploymentReview(s: Store, candidate: unknown) {
  const r = release();
  const { b, built } = verifyPlan(candidate, r);
  const a = s.activation;
  const owner = b.plan.kind === "owner";
  const previous = a?.order;
  if (r.pilot) {
    requireCondition(a?.directory?.installed && (!a.pilotPlans || a.pilotPlans === planPin(r.pilot)), "PILOT_PLAN_LOCKED", 409);
    if (owner) {
      await requireLiveContracts(s);
    }
  }
  requireCondition(b.revision === (a?.contracts?.current.revision ?? 0) &&
    (owner ? (!ownerConfig(s.borgSettings ?? {}).ownerFactory.value && !Object.keys(s.borgOwners ?? {}).length) :
      !a?.contracts && !Object.keys(s.identities ?? {}).length), "USE_EXISTING_DEPLOYMENT", 409);
  if (previous) {
    const prior = previous.request.body;
    const settled = owner && r.pilot && prior.plan.kind === "wallet" && a?.contracts?.current.manifest.body.receipts;
    requireCondition((previous.decision.expires <= Date.now() || settled) && hashOf(prior) !== hashOf(b) &&
      (prior.plan.kind !== b.plan.kind || (prior.digest === b.digest && b.completed.length >= prior.completed.length &&
        prior.completed.every((hash, i) => hash === b.completed[i]))), "RECONCILE_PREVIOUS_ORDER", 409);
  }
  const head = await finalized();
  const { count, principal, maxFee } = await preflight(projectReader(), built, b.completed, head.height, b.chainId);
  const review: Review = {
    topic: "deploy", base: hashOf([b.revision, previous?.decision.digest, b.completed]), evidence: b, expires: b.expires,
    summary: "建立 " + b.plan.kind + " · 剩餘 " + count + " 筆 · 本金及手續費上限 " + String(principal + maxFee) + " wei",
  };
  return { review, cost: { principal: String(principal), fees: String(maxFee), maximum: String(built.ceiling) },
    steps: built.steps.map(v => ({ name: v.name, nonce: v.nonce, to: v.to, created: v.created, value: String(v.value),
      gas: String(v.gas), council: v.council?.digest })), addresses: built.wallet, ownerFactory: built.ownerFactory };
}
