import "server-only";
import type { Hex, PublicClient } from "viem";
import { PILOT_CHAIN } from "@/lib/config";
import type { Progress } from "@/lib/deployment-progress";
import { signedRelease, type Release } from "./approval";
import { inspectAt } from "./contract-chain";
import { deployment, verifyArtifact } from "./contract-policy";
import { hexDigest, verifyOwnerAt, type Manifest, type OwnerManifest } from "./contracts";
import { deliveryState, publishDelivery } from "./delivery";
import { dispatchDeadline, preflight, verifyPlan, verifiedOrder, type Plan, type WorkOrder } from "./deployment";
import { inspectFunding, type FundingHead } from "./funding";
import { visibleFunding } from "./funding-ledger";
import { planPin, plans } from "./pilot";
import { protocol } from "./program";
import { reconcile } from "./reconciliation";
import { finalizedStep } from "./transactions";
import { exact, hashOf, requireCondition, type Certificate } from "./trust";
import { inbox, journal, readEntry, writeEntry } from "./web-files";
import { gate } from "./web-gate";
import { awaitIssued, mandate, type Batch, type WebMandate } from "./web-mandate";
import { report, type Report } from "./web-progress";
import type { SignerRequest } from "./web-signer";
import { deliver, dispatchProof } from "./worker";

export type Relay = {
  anchor: string; client: PublicClient; ready: () => Promise<FundingHead>; ask: (request: SignerRequest) => Promise<unknown>;
};
type State = { kind: Batch; confirmed: number; issue: Progress["issue"] };
const workFile = (order: WorkOrder) => "run-" + hashOf([order.decision.candidate, order.decision.id]) + ".json";

// Info: (20261228 - Luphia) 只依序讀取這條鏈、這個部署帳戶的 nonce。日誌有缺口或碰到不同計畫時不能重排或猜測。
function recorded(m: WebMandate, kind: Batch) {
  const built = plans(m.plan)[kind];
  const pin = readEntry<{ pin: string }>(journal(), "pilot-plan.json");
  requireCondition(!pin || pin.pin === planPin(m.plan), "PILOT_PLAN_LOCKED");
  const hashes: Hex[] = [];
  for (const [i, step] of built.steps.entries()) {
    const key = hashOf([m.plan.chainId, built.plan.roles.deployer.toLowerCase(), step.nonce]);
    const entry = readEntry<{ digest: string; hash: Hex }>(journal(), key + ".json");
    if (!entry) continue;
    exact(entry, "digest hash");
    requireCondition(pin && i === hashes.length && entry.digest === built.digest && hexDigest(entry.hash) &&
      !hashes.includes(entry.hash), "WEB_LEDGER");
    hashes.push(entry.hash);
  }
  return hashes;
}

async function stable(relay: Relay, m: WebMandate, kind: Batch, order?: WorkOrder) {
  const { client } = relay;
  const head = await relay.ready();
  const [chain, zero, latest] = await Promise.all([client.getChainId(), client.getBlock({ blockNumber: 0n }),
    client.getBlock({ blockNumber: BigInt(head.height) })]);
  requireCondition(chain === m.plan.chainId && zero.hash === m.plan.genesis && latest.hash === head.hash &&
    head.height > 0 && hexDigest(head.hash), "WRONG_CHAIN");
  requireCondition(gate(m, order).stage === kind && Date.now() < m.expires, "WEB_STATION");
  return head;
}

async function evidence(relay: Relay, r: Release, m: WebMandate, kind: Batch, hashes: Hex[]) {
  const { client, ask } = relay;
  const slot = kind === "wallet" ? "contracts" : "factory";
  const state = deliveryState(slot, r);
  if (state.state === "ready") {
    const existing = readEntry<Certificate<Manifest | OwnerManifest>>(inbox(), slot + ".json");
    requireCondition(existing && hashOf(existing) === state.reference.digest && existing.body.receipts &&
      hashOf(existing.body.receipts.hashes) === hashOf(hashes), "WEB_RECEIPTS");
    const { block, blockHash } = existing.body;
    const head = await stable(relay, m, kind);
    requireCondition(block <= head.height && (await client.getBlock({ blockNumber: BigInt(block) })).hash === blockHash,
      "WEB_RECEIPTS");
    return state.reference.digest;
  }
  const p = m.plan, built = plans(p)[kind];
  const head = await stable(relay, m, kind);
  const receipts = await reconcile(client, p, kind, hashes, head);
  const issued = Date.now();
  const binding = { anchor: m.anchor, release: m.release, revision: kind === "wallet" ? 0 : 1, block: head.height,
    blockHash: head.hash, issued, expires: Math.min(issued + 3_600_000, m.expires), receipts };
  const blockNumber = BigInt(head.height);
  let data: Manifest | OwnerManifest;
  if (kind === "wallet") {
    const d = deployment({ ...built.wallet, chainId: p.chainId, genesisHash: p.genesis, startBlock: receipts.first }, p.chainId);
    const roles = built.plan.roles;
    const { code, events, walletVector } = await inspectAt(client, d, roles, blockNumber, head.hash);
    data = { ...binding, deployment: d, roles, code, events, walletVector };
  } else {
    const factory = built.ownerFactory;
    requireCondition(factory, "WEB_FACTORY");
    const runtime = await client.getCode({ address: factory, blockNumber });
    requireCondition(runtime, "WEB_FACTORY");
    const code = verifyArtifact("CafecaBorgOwnerFactory", runtime, { protocol });
    await verifyOwnerAt({ factory, code }, head, client);
    data = { ...binding, factory, code, protocol, previous: null };
  }
  const certificate = await ask({ action: "evidence", kind, evidence: data });
  requireCondition(hashOf((certificate as Certificate<unknown>).body) === hashOf(data), "WEB_EVIDENCE");
  return publishDelivery(slot, certificate, r).reference.digest;
}

async function prepare(relay: Relay, r: Release, kind: Batch, hashes: Hex[], old: WorkOrder | null) {
  const previous = deliveryState(kind, r);
  let superseded: WorkOrder | undefined;
  if (previous.state === "ready") {
    const input = readEntry<Certificate<Plan>>(inbox(), kind + ".json");
    requireCondition(input && hashOf(input) === previous.reference.digest, "DELIVERY_CHANGED");
    if (!old || hashOf(old.request) !== hashOf(input)) {
      requireCondition(hashOf(input.body.completed) === hashOf(hashes), "WEB_PREFIX");
      return previous.reference.digest;
    }
    superseded = old;
  }
  const request = await relay.ask({ action: "plan", kind, completed: hashes });
  await awaitIssued((request as Certificate<Plan>)?.body?.issued);
  const { b } = verifyPlan(request, r);
  requireCondition(b.plan.kind === kind && hashOf(b.completed) === hashOf(hashes), "WEB_PREFIX");
  return publishDelivery(kind, request, r, superseded).reference.digest;
}

// Info: (20261228 - Luphia) 一個決議只有一次取得已簽交易的機會。網路錯誤或容器退出後只查鏈，等舊授權失效才可核准餘額。
async function execute(relay: Relay, r: Release, m: WebMandate, order: WorkOrder, hashes: Hex[], state: State,
  show: (phase: Report["phase"]) => void) {
  const { client } = relay, { kind } = state;
  state.issue = "approval";
  const { b, built } = verifiedOrder(order, r);
  requireCondition(b.plan.kind === kind && hashOf(b.completed) === hashOf(hashes), "WEB_PREFIX");
  const now = await stable(relay, m, kind, order);
  await preflight(client, built, hashes, now.height, b.chainId);
  show("signing");
  state.issue = "ledger";
  writeEntry(journal(), workFile(order), { order: hashOf(order), prefix: hashes.length }, true);
  state.issue = "signer";
  const packet = await relay.ask({ action: "execute", kind, approved: hashOf(order) });
  requireCondition(hashOf((packet as { order: unknown }).order) === hashOf(order), "WEB_ORDER");
  const { steps, expires, pin } = await dispatchProof(packet, r.anchor);
  const recheck = () => {
    gate(m, order);
    requireCondition(Date.now() < Math.min(expires, m.expires) && hashOf(mandate(signedRelease(r.anchor))) === hashOf(m),
      "WEB_EXPIRED");
  };
  const ready = async () => (await stable(relay, m, kind, order)).height;
  state.issue = "receipt";
  show("sending");
  const result = await deliver(client, built, b.chainId, hashes, steps, journal(), expires, ready, true, pin,
    done => { state.confirmed = done.length; show("sending"); }, recheck);
  requireCondition(result.receipts?.length === built.steps.length, "WEB_RECEIPTS");
  return result.receipts;
}

async function work(relay: Relay, r: Release, m: WebMandate, state: State,
  show: (phase: Report["phase"], digest?: string) => void) {
  const { stage, order } = gate(m);
  if (stage === "complete" || stage === "readback") {
    state.kind = stage === "complete" ? "owner" : "wallet";
    state.confirmed = stage === "complete" ? 1 : 29;
    return show(stage);
  }
  requireCondition(stage === "wallet" || stage === "owner", "WEB_STAGE");
  state.kind = stage;
  const kind = state.kind;
  state.issue = "signer";
  const health = await relay.ask({ action: "health" });
  exact(health, "scope stage");
  requireCondition(health.scope === hashOf(m) && health.stage === kind, "WEB_SIGNER");
  state.issue = "network";
  const head = await stable(relay, m, kind);
  state.issue = "ledger";
  let hashes = recorded(m, kind);
  const built = plans(m.plan)[kind];
  const size = built.steps.length;
  state.issue = "receipt";
  // Info: (20261228 - Luphia) 已簽完整證據在等候管理員確認時，只核對該區塊仍在原鏈。預覽及核准仍重驗全部收據。
  if (hashes.length === size && deliveryState(kind === "wallet" ? "contracts" : "factory", r).state === "ready") {
    const digest = await evidence(relay, r, m, kind, hashes);
    state.confirmed = size;
    return show("import", digest);
  }
  for (const [i, hash] of hashes.entries()) {
    await finalizedStep(relay.client, built, i, hash, m.plan.chainId, head.height);
    state.confirmed = i + 1;
  }
  if (hashes.length < size) {
    state.issue = "funds";
    if (r.pilot?.chainId === PILOT_CHAIN && !hashes.length) {
      const f = await inspectFunding(relay.client, r.pilot, kind, head);
      if (visibleFunding(r.pilot, f).state !== "ready") return show("funds");
    }
    state.issue = "ledger";
    await preflight(relay.client, built, hashes, head.height, m.plan.chainId);
    if (!order || Date.now() >= dispatchDeadline(order, r)) {
      state.issue = "plan";
      const digest = await prepare(relay, r, kind, hashes, order);
      return show(hashes.length || order ? "resume" : "review", digest);
    }
    const attempted = readEntry<{ order: string }>(journal(), workFile(order));
    if (attempted) {
      requireCondition(attempted.order === hashOf(order), "WEB_LEDGER");
      state.issue = "approval";
      throw new Error("REAPPROVE_REMAINDER");
    }
    hashes = await execute(relay, r, m, order, hashes, state, show);
  }
  state.issue = "receipt";
  if (deliveryState(kind === "wallet" ? "contracts" : "factory", r).state !== "ready") show("checking");
  const digest = await evidence(relay, r, m, kind, hashes);
  show("import", digest);
}

export async function relayTick(relay: Relay) {
  const r = signedRelease(relay.anchor);
  const m = mandate(r);
  const state: State = { kind: "wallet", confirmed: 0, issue: "station" };
  let finished = false;
  let current: Report | null = null;
  const show = (phase: Report["phase"], digest?: string) => {
    current = { phase, digest, kind: state.kind, confirmed: state.confirmed };
    report(m, current);
    finished = phase === "complete";
  };
  const timer = setInterval(() => {
    if (current) {
      try { report(m, current); } catch { /* Info: (20261228 - Luphia) 寫入失敗時心跳自然逾期，前端隱藏核准。 */ }
    }
  }, 8000);
  timer.unref();
  try { await work(relay, r, m, state, show); }
  catch (error) {
    const code = error instanceof Error ? error.message : "";
    const issue = code === "BOLT_INSUFFICIENT" ? "funds" : code === "WEB_STATION" ? "station" :
      code === "WRONG_CHAIN" ? "network" : code === "WEB_OPERATOR" ? "operator" : state.issue;
    report(m, { kind: state.kind, confirmed: state.confirmed, phase: "stopped", issue });
    return issue;
  } finally { clearInterval(timer); }
  return finished ? "complete" : "none";
}
