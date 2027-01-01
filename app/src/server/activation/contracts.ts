import "server-only";
import { getAddress, parseAbi, zeroHash, type Address, type Hex, type PublicClient } from "viem";
import { deploymentSnapshot, deploymentTag, type Deployment } from "@/lib/config";
import { changedFields, publicDeployment } from "@/lib/deployment";
import { BORG_NODE, requireStableChain } from "../borg-node";
import { ownerConfig } from "../borg/config";
import { predictOwner } from "../borg/owner";
import { HttpError } from "../http-error";
import type { Store } from "../store";
import { deploymentCertificate, executionPlan } from "./web-mandate";
import { decisionValid, release, type Decision, type Review, type Release } from "./approval";
import { inspectAt, projectReader } from "./contract-chain";
import { address, components, deployment, validateRoles, verifyArtifact, type Roles } from "./contract-policy";
import { pilotOwner, pilotWallet, planPin } from "./pilot";
import { websiteRegistrationAllowed } from "./directory-material";
import { websiteOnly } from "./website-policy";
import { protocol } from "./program";
import { recheckReceipts, type Receipts } from "./reconciliation";
import { certified, digestPattern, exact, hashOf, preapprovedKey, requireCondition, webDeployment, withinWindow, type Certificate } from "./trust";

type Binding = { receipts?: Receipts; anchor: string; release: string; revision: number; block: number; blockHash: Hex; issued: number; expires: number };
export type Manifest = Binding & {
  deployment: Deployment; roles: Roles; code: Record<string, Hex>; events: string; walletVector: Address | null;
};
export type ManagedVersion = {
  revision: number; who: string; at: number; reason: string; deployment: Deployment;
  decision: Decision; manifest: Certificate<Manifest>; confirmed?: { at: number; block: number; release: string };
};
export type OwnerManifest = Binding & { factory: Address; code: Hex; protocol: Address; previous: Address | null };
const binding = "anchor release revision block blockHash issued expires";
export const hexDigest = (s: unknown): s is Hex => typeof s === "string" && /^0x[a-f0-9]{64}$/.test(s);

function validateBinding(b: Binding, revision: number) {
  const r = release();
  requireCondition(b.anchor === r.anchor && hashOf(r) === b.release && b.revision === revision &&
    Number.isSafeInteger(b.block) && b.block > 0 && hexDigest(b.blockHash) && withinWindow(b.issued, b.expires, 86_400_000),
  "MANIFEST_STALE", 409);
  return r;
}

export function manifestOf(input: unknown, r?: Release) {
  const m = webDeployment() ? deploymentCertificate<Manifest>("contracts", input, r ?? release()) : certified<Manifest>("contracts", input, [preapprovedKey("CONTRACT")]);
  return checkedManifest(m);
}

function checkedManifest(m: Manifest) {
  exact(m, binding + " deployment roles code events walletVector" + (Object.hasOwn(m, "receipts") ? " receipts" : ""));
  const d = deployment(m.deployment, BORG_NODE.chainId);
  const keys = components(d);
  exact(m.code, keys.join(" "));
  requireCondition(d.genesisHash === BORG_NODE.genesis && d.startBlock <= m.block && keys.every(k => hexDigest(m.code[k])) &&
    typeof m.events === "string" && digestPattern.test(m.events) && (d.deployed ? address(m.walletVector) : m.walletVector === null),
  "MANIFEST_INVALID");
  const roles = validateRoles(m.roles, d.deployed, !!(d.cafecaAnchor || d.auditAnchor), keys.map(k => d[k]!));
  return { m, d, roles };
}

export async function finalized() {
  try {
    const s = await requireStableChain();
    requireCondition(s.height && s.blockHash && hexDigest(s.blockHash), "FINALITY_REQUIRED", 503);
    return { height: s.height, hash: s.blockHash };
  } catch { throw new HttpError(503, "請先確認自有節點完整歷史及連續五分鐘同步"); }
}

async function verifyAt(m: Manifest, d: Deployment, block: number, hash: Hex) {
  const result = await inspectAt(projectReader(), d, m.roles, BigInt(block), hash);
  requireCondition(components(d).every(k => m.code[k] === result.code[k]) && m.events === result.events &&
    m.walletVector === result.walletVector, "CONTRACT_DRIFT", 409);
  return result.links;
}

function checkContinuity(s: Store, d: Deployment) {
  const active = s.activation?.contracts?.current?.deployment;
  const identity = !!Object.keys(s.identities ?? {}).length || !!Object.keys(s.keyDirectory ?? {}).length;
  if (identity) requireCondition(active?.deployed, "ACCOUNT_RECONCILIATION_REQUIRED", 409);
  if (!active) return;
  const changed = changedFields(active, d);
  requireCondition(!active.deployed || d.deployed, "WALLET_DOWNGRADE", 409);
  if (identity) requireCondition(!changed.some(k => !["multisig", "paymaster", "cafecaAnchor", "auditAnchor"].includes(k)),
    "ACCOUNT_RECONCILIATION_REQUIRED", 409);
  if (s.auditAnchors?.length || s.anchorCheckpoints?.length || s.anchorOutbox?.length || s.anchorRecords?.length)
    requireCondition(d.auditAnchor === active.auditAnchor && d.cafecaAnchor === active.cafecaAnchor, "ANCHOR_CONTINUITY_REQUIRED", 409);
}

export async function contractReview(s: Store, candidate: unknown) {
  const { m, d } = manifestOf(candidate);
  const current = s.activation?.contracts?.current;
  const r = validateBinding(m, current?.revision ?? 0);
  const scope = executionPlan(r);
  requireCondition(!!scope === Object.hasOwn(m, "receipts"), "PILOT_RECEIPTS_REQUIRED");
  if (scope) {
    requireCondition(s.activation?.directory?.installed && (!s.activation.pilotPlans ||
      s.activation.pilotPlans === planPin(scope)), "PILOT_PLAN_LOCKED", 409);
    pilotWallet(scope, d, m.roles);
  }
  requireCondition(Number(process.env.CAFECA_ACTIVE_REVISION ?? 0) === m.revision, "等待程序重啟", 409);
  checkContinuity(s, d);
  const first = await finalized();
  requireCondition(first.height >= m.block, "HEIGHT_NOT_READY", 503);
  if (scope) {
    const receipts = await recheckReceipts(projectReader(), scope, "wallet", m.receipts, { height: m.block, hash: m.blockHash });
    requireCondition(d.startBlock === receipts.first, "PILOT_HISTORY_REQUIRED");
  }
  const links = await verifyAt(m, d, m.block, m.blockHash);
  const latest = await finalized();
  await verifyAt(m, d, latest.height, latest.hash);
  const review: Review = {
    topic: "import", evidence: m, base: hashOf([current?.revision, deploymentSnapshot(), current?.decision.digest]),
    summary: (d.deployed ? "錢包" : "獨立模組") + " · " + components(d).length + " 個地址 · " + links + " 項引用 · 治理 " +
      m.roles.threshold + "/" + m.roles.members.length + " · 高度 " + m.block, expires: m.expires,
  };
  return { review, d, receipts: m.receipts, changes: changedFields(deploymentSnapshot(), d), height: latest.height };
}

export function storeContracts(s: Store, candidate: unknown, d: Deployment, decision: Decision) {
  const saved = s.activation!.contracts;
  const current: ManagedVersion = {
    revision: (saved?.current.revision ?? 0) + 1, deployment: d, who: decision.approver,
    at: Date.now(), reason: decision.reason, decision, manifest: candidate as Certificate<Manifest>,
  };
  s.activation!.contracts = { current, previous: saved ? [saved.current, ...saved.previous].slice(0, 10) : [] };
  return { revision: current.revision, automatic: process.env.CAFECA_SUPERVISED === "1" && !!process.send && process.connected };
}

function activeVersion(s: Store) {
  const current = s.activation?.contracts?.current;
  requireCondition(current && current.revision === Number(process.env.CAFECA_ACTIVE_REVISION) &&
    hashOf(publicDeployment(current.deployment)) === hashOf(publicDeployment(deploymentSnapshot())), "RELOAD_REQUIRED", 409);
  return current;
}

export function loaded(s: Store) {
  const current = activeVersion(s);
  decisionValid(s, current.decision, release());
  return current;
}

// Info: (20261231 - Luphia) 只讀取已核准並載入的試辦錢包。原工單可已到期，禁止用網站政策匯入新清單或取得交易權。
export function registrationVersion(s: Store) {
  if (!websiteOnly()) return loaded(s);
  requireCondition(websiteRegistrationAllowed(s), "本站暫停試辦註冊", 403);
  return verifiedWebsiteVersion(s);
}

function verifiedWebsiteVersion(s: Store) {
  const current = activeVersion(s);
  const { decision, confirmed, manifest } = current;
  const { m, d } = checkedManifest(manifest.body);
  const receipts = m.receipts;
  requireCondition(confirmed && current.who === decision.approver && current.reason === decision.reason &&
    manifest.proofs.length === 1 && /^[\w-]{86}$/.test(manifest.proofs[0]) &&
    decision.topic === "import" && decision.candidate === hashOf(manifest) &&
    decision.digest === hashOf([decision.release, decision.topic, decision.base, decision.reason, decision.summary, m, manifest]) &&
    decision.issued <= decision.approved && decision.approved < decision.expires &&
    m.issued <= decision.approved && decision.approved < m.expires && decision.approved <= current.at && current.at <= confirmed.at &&
    decision.release === confirmed.release && m.release === confirmed.release && m.revision + 1 === current.revision &&
    hexDigest(m.blockHash) && m.block <= confirmed.block && receipts?.first === d.startBlock &&
    receipts.first <= receipts.last && receipts.last <= m.block && receipts.hashes.length === 29 &&
    receipts.hashes.every(hexDigest) && new Set(receipts.hashes).size === receipts.hashes.length && d.deployed && d.factory3 &&
    hashOf(publicDeployment(d)) === hashOf(publicDeployment(current.deployment)), "CONTRACT_RECHECK_REQUIRED", 503);
  return current;
}

export function scanComplete(s: Store, d: Deployment, height: number) {
  if (!d.deployed) return true;
  return s.keyDirectoryDeployment === deploymentTag(d) && (s.keyDirectorySync?.lastBlock ?? -1) >= height;
}

export class PendingScan extends HttpError {
  constructor(status: 409 | 503 = 409) {
    super(status, status === 503 ? "CONTRACT_RECHECK_REQUIRED" : "金鑰事件仍在同步，請等候掃描完成後再啟用。");
  }
}

// Info: (20261228 - Luphia) 驗證與啟用使用同一個已確認高度。索引未到時先釋放資料鎖，保留尚未使用的 Passkey 挑戰。
export async function prepareReadback(s: Store, browser: unknown) {
  const current = loaded(s);
  const d = current.deployment;
  requireCondition(hashOf(browser) === hashOf(publicDeployment(d)), "BROWSER_REVISION_MISMATCH", 409);
  const { m } = manifestOf(current.manifest);
  const head = await finalized();
  requireCondition(head.height >= m.block, "RELOAD_REQUIRED", 409);
  if (!scanComplete(s, d, head.height)) throw new PendingScan();
  return async () => {
    await verifyAt(m, d, m.block, m.blockHash);
    await verifyAt(m, d, head.height, head.hash);
    current.confirmed = { block: head.height, at: Date.now(), release: hashOf(release()) };
  };
}

const confirmations = new Map<string, Promise<number>>();
export async function requireLiveContracts(s: Store, wallet = true) {
  const current = loaded(s);
  const { m, d } = manifestOf(current.manifest);
  requireCondition(current.confirmed?.release === hashOf(release()), "CONTRACT_RECHECK_REQUIRED", 503);
  return verifyCurrent(s, current, m, d, wallet);
}

export async function requireRegistrationContracts(s: Store) {
  if (!websiteOnly()) return requireLiveContracts(s);
  const current = registrationVersion(s);
  return verifyCurrent(s, current, current.manifest.body, current.deployment, true);
}

async function verifyCurrent(s: Store, current: ManagedVersion, m: Manifest, d: Deployment, wallet: boolean,
  observed?: Awaited<ReturnType<typeof finalized>>) {
  const head = observed ?? await finalized();
  requireCondition(current.confirmed && (!wallet || d.deployed) &&
    head.height >= current.confirmed.block, "CONTRACT_RECHECK_REQUIRED", 503);
  // Info: (20261228 - Luphia) 只有同一部署的索引延遲可等候同步，發布變更、部署異動與倒退的鏈高仍立即停止。
  const scanned = scanComplete(s, d, Math.max(current.confirmed.block, head.height - 3));
  if (!scanned && webDeployment() && s.keyDirectoryDeployment === deploymentTag(d)) throw new PendingScan(503);
  requireCondition(scanned, "CONTRACT_RECHECK_REQUIRED", 503);
  const key = hashOf([current.decision.digest, current.decision.candidate, head.hash]);
  let check = confirmations.get(key);
  if (!check) {
    confirmations.clear();
    check = verifyAt(m, d, head.height, head.hash);
    confirmations.set(key, check);
    check.catch(() => confirmations.delete(key));
  }
  await check;
  return { version: current.revision, roles: m.roles, evidence: current.decision.digest, height: head.height };
}

export function ownerManifestOf(candidate: unknown, r?: Release) {
  const m = webDeployment() ? deploymentCertificate<OwnerManifest>("owner", candidate, r ?? release()) : certified<OwnerManifest>("owner", candidate, [preapprovedKey("CONTRACT")]);
  exact(m, binding + " factory code protocol previous" + (Object.hasOwn(m, "receipts") ? " receipts" : ""));
  requireCondition(address(m.factory) && m.protocol === protocol && (m.previous === null || address(m.previous)) &&
    hexDigest(m.code), "OWNER_FACTORY_LOCKED", 409);
  return m;
}

export async function ownerReview(s: Store, candidate: unknown) {
  const m = ownerManifestOf(candidate);
  const a = ownerConfig(s.borgSettings ?? {});
  const prior = a.ownerFactory.value ?? null;
  const r = validateBinding(m, s.activation?.contracts?.current.revision ?? 0);
  const scope = executionPlan(r);
  requireCondition(!!scope === Object.hasOwn(m, "receipts"), "PILOT_RECEIPTS_REQUIRED");
  if (scope) {
    requireCondition(s.activation?.pilotPlans === planPin(scope), "PILOT_PLAN_LOCKED", 409);
    await requireLiveContracts(s);
    pilotOwner(scope, m.factory);
    await recheckReceipts(projectReader(), scope, "owner", m.receipts, { height: m.block, hash: m.blockHash });
  }
  requireCondition(a.protocol.value.toLowerCase() === protocol &&
    a.ownerFactory.source !== "env" && prior === m.previous &&
    (!Object.keys(s.borgOwners ?? {}).length || prior?.toLowerCase() === m.factory.toLowerCase()), "OWNER_FACTORY_LOCKED", 409);
  await verifyOwnerAt(m, { height: m.block, hash: m.blockHash });
  await verifyOwnerAt(m, await finalized());
  const review: Review = { topic: "borg", base: hashOf([a, m.revision]), evidence: m, expires: m.expires,
    summary: "BORG 主人合約工廠 · " + getAddress(m.factory) + " · 高度 " + m.block };
  return { review, factory: getAddress(m.factory), code: m.code, receipts: m.receipts };
}

export async function verifyOwnerAt(m: Pick<OwnerManifest, "factory" | "code">, b: { height: number; hash: Hex },
  client: PublicClient = projectReader()) {
  const abi = parseAbi(["function protocol() view returns (address)", "function predict(bytes32,bytes32,bytes32,bytes32) view returns (address)"]);
  const blockNumber = BigInt(b.height);
  const get = { abi, address: m.factory, blockNumber };
  const args = [zeroHash, zeroHash, zeroHash, zeroHash] as const;
  const [header, code, linked, owner] = await Promise.all([client.getBlock({ blockNumber }),
    client.getCode({ address: m.factory, blockNumber }), client.readContract({ ...get, functionName: "protocol" }),
    client.readContract({ ...get, functionName: "predict", args })]);
  requireCondition(header.hash === b.hash && code && verifyArtifact("CafecaBorgOwnerFactory", code, { protocol }) === m.code &&
    linked.toLowerCase() === protocol && owner === predictOwner(m.factory, linked, ...args), "OWNER_FACTORY_INVALID");
}

// Info: (20270102 - Luphia) 只核對已確認的錢包與主人合約。此處不開啟部署、錢包派送或訪客註冊。
export async function verifyBorgSite(s: Store) {
  const { borgBinding } = await import("../borg/authority");
  const binding = borgBinding(s);
  const current = verifiedWebsiteVersion(s);
  const head = await finalized();
  await verifyCurrent(s, current, current.manifest.body, current.deployment, true, head);
  await verifyOwnerAt({ factory: binding.factory, code: s.activation!.owner!.code }, head);
  return { binding, head };
}

// Info: (20261225 - Luphia) 主人合約的核准獨立於錢包。已有主人時只允許原址續核，不能透過環境設定或過期名冊換址。
export async function requireOwner(s: Store) {
  const owner = s.activation?.owner;
  const config = ownerConfig(s.borgSettings ?? {});
  requireCondition(owner && config.ownerFactory.source === "admin" && config.ownerFactory.value === owner.factory &&
    config.protocol.value.toLowerCase() === protocol && config.chainId.value === BORG_NODE.chainId, "OWNER_REVIEW_REQUIRED", 503);
  if (websiteOnly()) {
    (await import("../borg/authority")).requirePermit(s, "agents");
    await verifyBorgSite(s);
    return;
  }
  decisionValid(s, owner.decision, release());
  await verifyOwnerAt({ factory: config.ownerFactory.value, code: owner.code }, await finalized());
}
