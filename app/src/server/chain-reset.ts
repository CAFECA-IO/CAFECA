import "server-only";
import { getAddress, type Address, type Hex } from "viem";
import { DEPLOYMENT, deploymentTag, IdentityStatus } from "@/lib/config";
import { identityRegistryAbi } from "@/lib/contracts/abis";
import { deployIdentityAccount, deployTargetOf, isDeployed, isSkip, type DeploySkip } from "./account-deploy";
import { planCheckpoints, runCheckpoints } from "./anchor/checkpoint";
import { writeAudit } from "./audit";
import { publicClient } from "./chain";
import { checkGenesis } from "./chain-guard";
import { entityClaimsRootOf } from "./entity";
import { attestIdentity, claimsRootOf, identityState } from "./identity";
import { kycSigner } from "./keys";
import { read, update, type KycCase, type Store } from "./store";

/**
 * Info: (20261214 - Luphia)
 * 鏈重置（或換到新部署）之後的復原（docs/chain-reset.md）。
 *
 * 資料庫是唯一真實來源，鏈上狀態只是見證；重新部署後新合約是空的：
 * - 金鑰目錄、恢復處理的同步進度：依 deploymentTag 自動作廢、從頭同步（不需要動作）
 * - 存證（CafecaAnchor）：新合約以 checkpoint 接續本機歷史（worker 會自動做；這裡可預覽、手動執行）
 * - 錢包合約：已登記的身分由平台重新部署（工廠不需要使用者簽章；只有根金鑰會在鏈上，其他裝置金鑰由使用者同步）
 *   沒有重新部署的身分，第三方登入（ERC-1271）一定驗不過；錢包在登入前也會自動部署（/api/identity/deploy）
 * - 實名證明（IdentityRegistry v2＋AttestationRegistry v1）：依資料庫中仍有效的核准結果重新簽發（本模組）
 *
 * 重新簽發只重現原本的狀態，不放寬任何條件：
 * - 自然人：最新一筆核准案件、等級與原本相同、到期日＝核准時間＋365 天（已過期的不簽）；
 *   標記需要重新驗證（reverify）的、恢復後被暫停而尚未重新驗證的不簽；
 *   原型期放行（decidedBy = prototype）的只在目前簽章者仍是 PROTOTYPE 類別時才簽（與切換正式簽章者的規則一致）
 * - 法人：核准且已簽發、監控狀態不是暫停或撤銷
 * - 新鏈上已有證明（ACTIVE 且等級 ≥ 1，或狀態不是 NONE）的略過，所以可以重跑
 */

const YEAR_S = 365 * 86400;

export type ReattestItem = {
  account: Address;
  kind: "person" | "entity";
  level: number;
  expiry: number;
  claimsRoot: Hex;
  jurisdiction: string;
  subjectType: 0 | 1;
  why: string;
};
export type ReattestSkip = { account: Address; kind: "person" | "entity"; why: string };

const latestApproved = (cases: KycCase[] | undefined) =>
  (cases ?? []).filter((c) => c.status === "approved").sort((a, b) => (b.processedAt ?? b.createdAt) - (a.processedAt ?? a.createdAt))[0];

/** Info: (20261214 - Luphia) 恢復後被暫停、之後沒有新的核准案件（identity-sync 的紀錄） */
function suspendedAfterRecovery(s: Store, account: string, approvedAt: number) {
  const last = (s.identitySync?.log ?? []).filter((l) => l.account.toLowerCase() === account.toLowerCase()).sort((a, b) => b.at - a.at)[0];
  return last?.action === "suspend" && last.at > approvedAt;
}

/** Info: (20261214 - Luphia) 依資料庫算出應有的證明（不碰鏈；給測試與預覽） */
export function desiredAttestations(s: Store, opts: { now?: number; allowPrototype: boolean }): { items: ReattestItem[]; skipped: ReattestSkip[] } {
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  const items: ReattestItem[] = [];
  const skipped: ReattestSkip[] = [];
  for (const [acct, rec] of Object.entries(s.kyc ?? {})) {
    let account: Address;
    try {
      account = getAddress(acct);
    } catch {
      continue;
    }
    const c = latestApproved(rec.cases);
    if (!c || (rec.level ?? 0) < 1) {
      if (c || (rec.level ?? 0) > 0) skipped.push({ account, kind: "person", why: "找不到核准案件" });
      continue;
    }
    const approvedAt = c.review?.at ?? c.processedAt ?? c.createdAt;
    const expiry = Math.floor(approvedAt / 1000) + YEAR_S;
    if (rec.reverify) skipped.push({ account, kind: "person", why: `需要重新驗證（${rec.reverify.reason}）` });
    else if (expiry <= now) skipped.push({ account, kind: "person", why: "證明已過期" });
    else if (c.decidedBy === "prototype" && !opts.allowPrototype) skipped.push({ account, kind: "person", why: "原型期放行，目前簽章者為 PRODUCTION：需要重新驗證" });
    else if (suspendedAfterRecovery(s, account, approvedAt)) skipped.push({ account, kind: "person", why: "恢復後暫停、尚未重新驗證" });
    else
      items.push({
        account,
        kind: "person",
        subjectType: 0,
        level: rec.level,
        expiry,
        claimsRoot: claimsRootOf(c),
        jurisdiction: c.fields?.nationality ?? "TW",
        why: `${c.purpose === "recover" ? "恢復" : "開戶"}案件 ${c.id.slice(0, 8)}（${c.decidedBy ?? "未記錄"}）`,
      });
  }
  for (const [acct, e] of Object.entries(s.entities ?? {})) {
    let account: Address;
    try {
      account = getAddress(acct);
    } catch {
      continue;
    }
    const a = e.application;
    if (!a || a.status !== "approved" || !a.gcis || !e.verified) continue;
    const expiry = Math.floor(e.verified.approvedAt / 1000) + YEAR_S;
    if (e.monitor?.status === "suspended" || e.monitor?.status === "revoked") skipped.push({ account, kind: "entity", why: `法人監控狀態：${e.monitor.status}` });
    else if (expiry <= now) skipped.push({ account, kind: "entity", why: "證明已過期" });
    else items.push({ account, kind: "entity", subjectType: 1, level: 2, expiry, claimsRoot: entityClaimsRootOf(a.gcis), jurisdiction: "TW", why: `法人（${a.path}）` });
  }
  return { items, skipped };
}

async function signerIsPrototype(): Promise<boolean> {
  if (!DEPLOYMENT.identityRegistry) return true;
  const addr = await kycSigner().address();
  const cls = Number(await publicClient.readContract({ address: DEPLOYMENT.identityRegistry, abi: identityRegistryAbi, functionName: "signerClass", args: [addr] }));
  if (cls === 0) throw new Error(`KYC 簽章者 ${addr} 沒有登記在新的 IdentityRegistry（setSigner）`);
  return cls === 1;
}

export type ReattestPlan = { todo: ReattestItem[]; done: ReattestSkip[]; skipped: ReattestSkip[] };

export async function planReattest(): Promise<ReattestPlan> {
  if (!DEPLOYMENT.deployed) throw new Error("尚未部署");
  const s = await read();
  const { items, skipped } = desiredAttestations(s, { allowPrototype: await signerIsPrototype() });
  const todo: ReattestItem[] = [];
  const done: ReattestSkip[] = [];
  for (const i of items) {
    const st = await identityState(i.account);
    if (st && st.status !== IdentityStatus.NONE) done.push({ account: i.account, kind: i.kind, why: st.status === IdentityStatus.ACTIVE ? `已有證明（L${st.level}）` : `新鏈上狀態 ${st.status}` });
    else todo.push(i);
  }
  return { todo, done, skipped };
}

export async function runReattest(who: string, opts: { limit?: number } = {}) {
  const g = await checkGenesis({ force: true });
  if (!g.ok) throw new Error(g.error);
  const plan = await planReattest();
  const tag = deploymentTag();
  const results: { account: Address; kind: string; tx?: string; error?: string }[] = [];
  await writeAudit({ who, action: "chain.reattest.start", deployment: tag, todo: plan.todo.length, skipped: plan.skipped.length });
  for (const i of plan.todo.slice(0, opts.limit ?? plan.todo.length)) {
    try {
      const r = await attestIdentity(i.account, {
        subjectType: i.subjectType, level: i.level, claimsRoot: i.claimsRoot, expiry: i.expiry, jurisdiction: i.jurisdiction,
      }, { expectedNonce: DEPLOYMENT.identityRegistry ? 0n : undefined });
      results.push({ account: i.account, kind: i.kind, tx: r.v2Tx ?? r.v1Tx });
    } catch (e) {
      results.push({ account: i.account, kind: i.kind, error: e instanceof Error ? e.message.split("\n")[0].slice(0, 300) : String(e) });
    }
    const last = results[results.length - 1];
    await update((s) => {
      const run = ((s.reattestRuns ??= {})[tag] ??= { at: Date.now(), done: {} });
      run.done[i.account.toLowerCase()] = { ...(last.tx ? { tx: last.tx } : {}), ...(last.error ? { error: last.error } : {}), at: Date.now() };
    });
  }
  await writeAudit({ who, action: "chain.reattest.done", deployment: tag, ok: results.filter((r) => r.tx).length, failed: results.filter((r) => r.error).length });
  return { results, skipped: plan.skipped, alreadyDone: plan.done.length, remaining: Math.max(0, plan.todo.length - results.length) };
}

export type RedeployItem = { account: Address; kind: string; why: string };
export type RedeployPlan = { todo: RedeployItem[]; done: number; skipped: DeploySkip[] };

/** Info: (20261214 - Luphia) 已登記、尚未在這條鏈上部署錢包合約的身分 */
export async function planRedeploy(): Promise<RedeployPlan> {
  if (!DEPLOYMENT.deployed) throw new Error("尚未部署");
  const s = await read();
  const todo: RedeployItem[] = [];
  const skipped: DeploySkip[] = [];
  let done = 0;
  for (const [acct, id] of Object.entries(s.identities ?? {})) {
    if (id.closedAt) continue;
    const t = deployTargetOf(s, acct);
    if (isSkip(t)) {
      skipped.push(t);
      continue;
    }
    if (await isDeployed(t.account)) {
      done++;
      continue;
    }
    // Info: (20261214 - Luphia) 第一代身分在舊鏈遷移過 keyring2：新部署的錢包是第一代，使用者要重新完成安全升級，第三方才驗得過
    const migrated = t.kind !== "v3" && !!id.keyring2At;
    todo.push({ account: t.account, kind: t.kind, why: migrated ? "部署後需要使用者重新完成安全升級（keyring2）" : "只部署根金鑰；其他裝置由使用者同步" });
  }
  return { todo, done, skipped };
}

export async function runRedeploy(who: string, opts: { limit?: number } = {}) {
  const g = await checkGenesis({ force: true });
  if (!g.ok) throw new Error(g.error);
  const plan = await planRedeploy();
  const results: { account: Address; kind: string; tx?: string; error?: string }[] = [];
  await writeAudit({ who, action: "chain.redeploy.start", deployment: deploymentTag(), todo: plan.todo.length });
  for (const i of plan.todo.slice(0, opts.limit ?? plan.todo.length)) {
    try {
      const r = await deployIdentityAccount(i.account);
      results.push({ account: i.account, kind: i.kind, tx: r.tx ?? "exists" });
    } catch (e) {
      results.push({ account: i.account, kind: i.kind, error: e instanceof Error ? e.message.split("\n")[0].slice(0, 300) : String(e) });
    }
  }
  await writeAudit({ who, action: "chain.redeploy.done", deployment: deploymentTag(), ok: results.filter((r) => r.tx).length, failed: results.filter((r) => r.error).length });
  return { results, skipped: plan.skipped, alreadyDone: plan.done, remaining: Math.max(0, plan.todo.length - results.length) };
}

/** Info: (20261214 - Luphia) 後台與 CLI 用的總覽 */
export async function chainResetStatus() {
  const genesis = await checkGenesis({ force: true });
  const [anchors, accounts, reattest] = await Promise.all([
    planCheckpoints().catch((e) => ({ error: (e as Error).message })),
    genesis.ok ? planRedeploy().catch((e) => ({ error: (e as Error).message })) : Promise.resolve({ error: genesis.error }),
    genesis.ok ? planReattest().catch((e) => ({ error: (e as Error).message })) : Promise.resolve({ error: genesis.error }),
  ]);
  return { deployment: deploymentTag(), startBlock: DEPLOYMENT.startBlock, genesis, anchors, accounts, reattest };
}

export { runCheckpoints };
