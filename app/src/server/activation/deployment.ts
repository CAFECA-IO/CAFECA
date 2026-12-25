import "server-only";
import type { Hex, PublicClient } from "viem";
import { BORG_NODE } from "../borg-node";
import { ownerConfig } from "../borg/config";
import type { Store } from "../store";
import { release, type Decision, type Release, type Review } from "./approval";
import { projectReader } from "./contract-chain";
import { finalized, hexDigest } from "./contracts";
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
  return { b, built };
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
  requireCondition(b.revision === (a?.contracts?.current.revision ?? 0) &&
    (owner ? (!ownerConfig(s.borgSettings ?? {}).ownerFactory.value && !Object.keys(s.borgOwners ?? {}).length) :
      !a?.contracts && !Object.keys(s.identities ?? {}).length), "USE_EXISTING_DEPLOYMENT", 409);
  if (previous) {
    const prior = previous.request.body;
    requireCondition(previous.decision.expires <= Date.now() && hashOf(prior) !== hashOf(b) &&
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
