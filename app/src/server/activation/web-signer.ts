import "server-only";
import type { Hex } from "viem";
import { signedRelease } from "./approval";
import { hexDigest, manifestOf, ownerManifestOf, type Manifest, type OwnerManifest } from "./contracts";
import { verifyPlan, type Plan } from "./deployment";
import { signWebOrder, signedList, walletIdentity, type Vault } from "./managed-wallet";
import { pilotOwner, pilotWallet, planPin, plans } from "./pilot";
import { exact, hashOf, requireCondition } from "./trust";
import { openCommission } from "./web-authority";
import { policyVault, readEntry } from "./web-files";
import { gate } from "./web-gate";
import { awaitIssued, mandate, type Batch } from "./web-mandate";
import { loadVotes } from "./web-votes";

export type SignerRequest =
  | { action: "health" }
  | { action: "plan"; kind: Batch; completed: Hex[] }
  | { action: "execute"; kind: Batch; approved: string }
  | { action: "evidence"; kind: Batch; evidence: Manifest | OwnerManifest };

// Info: (20261228 - Luphia) 簽署端不連網。工單由本機授權重建，核准內容直接讀網站交接卷，不使用派送端提供的交易或憑證。
export async function signerRequest(v: Vault, input: SignerRequest) {
  const r = signedRelease(v.anchor);
  const m = mandate(r);
  const row = gate(m);
  const p = m.plan;
  requireCondition(v.role === "deploy" && v.chainId === p.chainId, "WEB_VAULT");
  const commission = openCommission(v, r, m);
  if (input.action === "health") {
    exact(input, "action");
    return { scope: hashOf(m), stage: row.stage };
  }
  const kind = input.kind;
  requireCondition((kind === "wallet" || kind === "owner") && row.stage === kind, "WEB_STAGE");
  if (input.action === "execute") {
    exact(input, "action kind approved");
    requireCondition(row.order && input.approved === hashOf(row.order), "WEB_STATION");
    await awaitIssued(row.order.decision.approved);
    return signWebOrder(v, row.order, loadVotes());
  }
  const revision = kind === "wallet" ? 0 : 1;
  const built = plans(p)[kind];
  const file = signedList(planPin(p), kind);
  const signed = readEntry<{ hashes: Hex[] }>(policyVault(), file)?.hashes;
  if (input.action === "evidence") await awaitIssued(input.evidence?.issued);
  const issued = Date.now();
  const expires = Math.min(issued + 3_600_000, m.expires);
  if (input.action === "plan") {
    exact(input, "action kind completed");
    const completed = input.completed;
    requireCondition(Array.isArray(completed) && completed.length < built.steps.length &&
      completed.every((h, i) => hexDigest(h) && h === signed?.[i]), "WEB_PREFIX");
    walletIdentity(v, built.plan.roles.deployer);
    const request = commission.certify<Plan>("deployment", { anchor: m.anchor, release: m.release, revision,
      chainId: p.chainId, genesis: p.genesis as Hex, issued, expires, plan: p[kind], digest: built.digest, completed });
    verifyPlan(request, r);
    return request;
  }
  exact(input, "action kind evidence");
  requireCondition(input.action === "evidence", "WEB_ACTION");
  const e = input.evidence;
  const receipts = e.receipts;
  exact(receipts, "hashes first last feeWei");
  requireCondition(e.anchor === m.anchor && e.release === m.release && e.revision === revision && e.issued <= issued &&
    issued - e.issued <= 60_000 && e.expires <= expires && e.expires > issued && hexDigest(e.blockHash) &&
    Number.isSafeInteger(e.block) && Number.isSafeInteger(receipts.first) && Number.isSafeInteger(receipts.last) &&
    receipts.first > 0 && receipts.first <= receipts.last && receipts.last <= e.block &&
    typeof receipts.feeWei === "string" && /^(0|[1-9][0-9]{0,17})$/.test(receipts.feeWei) && BigInt(receipts.feeWei) <= built.fee &&
    signed?.length === built.steps.length && signed.every(hexDigest) && hashOf(signed) === hashOf(receipts.hashes), "WEB_RECEIPTS");
  if (kind === "wallet") {
    const cert = commission.certify("contracts", e);
    const { d, m: result } = manifestOf(cert, r);
    requireCondition(d.startBlock === receipts.first, "PILOT_HISTORY_REQUIRED");
    pilotWallet(p, d, result.roles);
    return cert;
  }
  const cert = commission.certify("owner", e);
  const owner = ownerManifestOf(cert, r);
  requireCondition(owner.previous === null, "WEB_OWNER_EXISTS");
  pilotOwner(p, owner.factory);
  return cert;
}
