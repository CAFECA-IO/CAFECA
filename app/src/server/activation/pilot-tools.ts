import "server-only";
import { dedicated, PILOT_CHAIN } from "@/lib/config";
import { resultContext } from "../../../sdk/acceptance";
import { acceptanceVersion, requiredChecks } from "@/lib/acceptance";
import { BORG_NODE } from "@/server/borg-node";
import { getAddress } from "viem";
import { address, type Roles } from "./contract-policy";
import { program, type Program } from "./program";
import type { Release } from "./approval";
import { pilotBudget, pilotScopes, validatePilot } from "./pilot";
import { validateChecks, type Acceptance } from "./private";
import { certified, digestPattern, exact, hashOf, requireCondition, webDeployment, withinWindow, type Station } from "./trust";

const digest = (value: unknown) => typeof value === "string" && digestPattern.test(value) && !/^0+$/.test(value);
const day = 86_400_000;

// Info: (20261226 - Luphia) 只讀公開站台設定、已驗證名冊和兩張部署草稿。簽章工具必須獨立重算總額和站台用途。
export function checkPilotRequest(value: unknown, site: Station) {
  exact(value, "anchor commit image compose runner restore isolation trust operators issued expires pilot");
  const body = value as Release;
  requireCondition(body.pilot && body.isolation === "synthetic-only" && typeof body.commit === "string" &&
    /^[a-f0-9]{40}$/.test(body.commit) && Array.isArray(body.operators) && body.operators.length === 1 &&
    [body.anchor, body.image, body.compose, body.runner, body.restore, body.trust, body.operators[0]].every(digest) &&
    withinWindow(body.issued, body.expires, (dedicated ? 7 : 30) * day), "PILOT_RELEASE_REQUIRED");
  validatePilot(body.pilot, site, body);
  return body;
}

export function preparePilot(site: Station, roster: unknown, evidence: unknown, wallet: unknown, owner: unknown) {
  exact(roster, "origin project anchor commit trust operators credentials");
  const mining = !!evidence && Object.hasOwn(evidence, "mining");
  exact(evidence, "image compose runner restore callbacks scopes expires" + (mining ? " mining" : ""));
  exact(wallet, "revision plan completed");
  exact(owner, "revision plan completed");
  requireCondition(wallet.revision === 0 && owner.revision === 1 && [wallet.completed, owner.completed].every(x =>
    Array.isArray(x) && !x.length), "PILOT_ORIGINAL_PLANS_REQUIRED");
  const { origin, project, anchor, commit, trust, operators, credentials } = roster;
  const { image, compose, runner, restore, callbacks, scopes, expires } = evidence;
  const { chainId, genesis } = BORG_NODE;
  return checkPilotRequest({
    anchor, commit, image, compose, runner, restore, isolation: "synthetic-only", trust, operators, issued: Date.now(), expires,
    pilot: { v: 1, origin, project, chainId, genesis, budgetWei: String(pilotBudget), credentials, callbacks, scopes,
      wallet: wallet.plan, owner: owner.plan, ...(mining ? { mining: evidence.mining } : {}) },
  }, site);
}

// Info: (20261228 - Luphia) 新鏈的兩批交易，都從經確認的公開創世分配及營運限額生成。輸入沒有任意交易或私鑰欄位。
export function managedPilot(site: Station, roster: unknown, evidence: unknown, allocation: unknown, limits: unknown) {
  exact(evidence, "image compose runner restore callbacks scopes expires until");
  exact(allocation, "chain source sha256 accounts amounts mining");
  const { accounts, mining } = allocation;
  const roles = "platform proposer deployer council1 council2 council3 anchor kyc card guardian relay policySigner issuer relayer";
  exact(accounts, roles);
  exact(allocation.amounts, roles);
  exact(mining, "seat sponsor feeWei");
  exact(limits, "perTx daily deposit stake delay tiers");
  const addresses = [...Object.values(accounts), mining.sponsor];
  const amounts: Record<string, number> = { platform: 10_000, proposer: 1_000, deployer: 0 };
  requireCondition(allocation.chain === PILOT_CHAIN && typeof allocation.source === "string" &&
    /^(?!0{40}$)[a-f0-9]{40}$/.test(allocation.source) && digest(allocation.sha256) &&
    Object.entries(allocation.amounts).every(([k, v]) => v === (amounts[k] ?? 10)) &&
    addresses.every(address) && addresses.every(a => BigInt(a) > 65535n) &&
    new Set(addresses.map(a => a.toLowerCase())).size === addresses.length, "MINING_ALLOCATION");
  const a = Object.fromEntries(Object.entries(accounts).map(([k, v]) => [k, getAddress(String(v))]));
  const council = { deployer: a.deployer, members: [a.council1, a.council2, a.council3].sort((x, y) =>
    BigInt(x) < BigInt(y) ? -1 : 1), threshold: 2 };
  const wallet: Roles = { ...council, anchor: a.anchor, wallet: { kyc: a.kyc, card: a.card, guardian: a.guardian,
    relay: a.relay, policySigner: a.policySigner, ...limits } as Roles["wallet"] };
  const order = (kind: "wallet" | "owner", roles: Roles) => {
    const plan: Program = { kind, roles, nonce: kind === "wallet" ? 0 : 29, maxFee: "30000000", priority: "10000000", maximum: String(pilotBudget) };
    plan.maximum = String(program(plan, PILOT_CHAIN).ceiling);
    return { revision: kind === "wallet" ? 0 : 1, plan, completed: [] };
  };
  const { until, ...proof } = evidence;
  return preparePilot(site, roster, { ...proof, mining: { ...mining, owner: a.proposer, until } },
    order("wallet", wallet), order("owner", council));
}

// Info: (20261228 - Luphia) 已有領獎紀錄時，沿用同一份雙簽授權內的兩個計畫。新申請不能改人、縮減憑證或再次要求領獎。
export function webPilot(site: Station, prior: unknown, roster: unknown, evidence: unknown) {
  exact(roster, "origin project anchor commit trust operators credentials");
  exact(evidence, "image compose runner restore expires claimed");
  const old = checkPilotRequest(certified("pilot-release", prior, site.custodians), site);
  const p = old.pilot!;
  const { origin, project, anchor, commit, trust, operators, credentials } = roster;
  const { image, compose, runner, restore, expires, claimed } = evidence;
  requireCondition(webDeployment() && dedicated && p.mining && !p.mining.claimed && p.scopes.join(" ") === "openid" &&
    origin === site.origin && project === site.project && anchor === old.anchor && old.commit !== commit &&
    old.trust !== trust && hashOf(operators) === hashOf(old.operators) && hashOf(credentials) === hashOf(p.credentials),
  "WEB_UPGRADE_MISMATCH");
  return checkPilotRequest({
    anchor, commit, image, compose, runner, restore, isolation: "synthetic-only", trust, operators,
    issued: Date.now(), expires, pilot: { ...p, mining: { ...p.mining, claimed } },
  }, site);
}

// Info: (20261226 - Luphia) SDK 只證實實際跑過的項目。其餘案例需有同一輪、同一範圍的獨立查核摘要，不能用預設通過值補齊。
export function pilotReport(scope: string, run: string, context: string, sdk: unknown, manual: unknown) {
  exact(sdk, "version checks outstanding run context");
  requireCondition(sdk.run === run && sdk.context === context && digest(context), "PILOT_RUN_CHANGED");
  exact(manual, "run scope sdkDigest evidence");
  const fields = requiredChecks(scope);
  const missing = fields.filter(key => !Object.hasOwn(sdk.checks ?? {}, key));
  const expected = ["issuer", "endpoints", "currentKey", "httpsCallbacks", "consent", "deny", "sameAccount",
    "accountsDistinct", "sitesDistinct", "claimAllowlist", ...(scope.includes("pairwise_id") ?
      ["samePerson", "differentPerson", "differentInstitution"] : [])];
  exact(sdk.checks, expected.join(" "));
  requireCondition(sdk.version === acceptanceVersion && hashOf(sdk.outstanding) === hashOf(missing) &&
    manual.run === run && manual.scope === scope && manual.sdkDigest === hashOf(sdk), "PILOT_RUN_CHANGED");
  exact(manual.evidence, missing.join(" "));
  const checks: Record<string, unknown> = { ...sdk.checks }, evidence: Record<string, string> = {};
  for (const key of expected) evidence[key] = hashOf([run, scope, key, manual.sdkDigest]);
  for (const key of missing) {
    const item = manual.evidence[key];
    exact(item, "passed failed digest");
    requireCondition(item.failed === 0 && typeof item.digest === "string" && digest(item.digest), "PILOT_CHECK_FAILED");
    checks[key] = item.passed;
    evidence[key] = item.digest;
  }
  const report = { version: acceptanceVersion, checks, run, evidence };
  validateChecks(scope, report, run);
  return report as NonNullable<Acceptance["report"]>;
}

export function prepareAcceptance(input: unknown, tags: unknown, result?: { sdk: unknown; manual: unknown }) {
  exact(input, "epoch anchor release issuer keys scope parties contracts expires target pilot");
  exact(tags, "testers");
  const draft = input as Omit<Acceptance, "issued" | "report" | "testers">;
  requireCondition(Array.isArray(tags.testers) && tags.testers.length === 3 && tags.testers.every(digest) &&
    new Set(tags.testers).size === 3 && [draft.anchor, draft.release, draft.keys].every(digest) &&
    Array.isArray(draft.parties) && draft.parties.length === 2 && new Set(draft.parties.map(p => p.origin)).size === 2 &&
    Number.isSafeInteger(draft.epoch) && draft.epoch >= 0 && (pilotScopes as readonly string[]).includes(draft.scope) && typeof draft.issuer === "string" &&
    URL.parse(draft.issuer)?.origin === draft.issuer && draft.issuer.startsWith("https://") &&
    digest(draft.contracts), "PILOT_CONTEXT_REQUIRED");
  for (const p of draft.parties) {
    exact(p, "id revision origin binding");
    requireCondition(digest(p.binding) && Number.isSafeInteger(p.revision) && p.revision > 0 && p.origin.startsWith("https://") &&
      URL.parse(p.origin)?.origin === p.origin && typeof p.id === "string" && /^cl_[\w-]+$/.test(p.id), "PILOT_CLIENT_REQUIRED");
  }
  const issued = Date.now();
  requireCondition(withinWindow(issued, draft.expires, day) && (result ? draft.pilot &&
    draft.parties.some(p => p.id === draft.target) : draft.target === null && draft.pilot === null), "PILOT_RUN_REQUIRED");
  return { ...draft, testers: tags.testers, issued,
    report: result ? pilotReport(draft.scope, draft.pilot!, resultContext(draft), result.sdk, result.manual) : null };
}
