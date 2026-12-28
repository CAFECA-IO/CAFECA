import "server-only";
import { BORG_NODE } from "@/server/borg-node";
import type { Staff, Store } from "@/server/store";
import { PILOT_CHAIN, type Deployment } from "@/lib/config";
import type { Address } from "viem";
import type { Release } from "./approval";
import { address, components, type Roles } from "./contract-policy";
import { program, type Program } from "./program";
import { digestPattern, exact, hashOf, requireCondition, webDeployment, type Station } from "./trust";

// Info: (20261226 - Luphia) 只接受兩位保管金鑰另簽的 Caloud 試辦發布。站台用途、卷和世代仍由原認領指紋決定。
export const pilotBudget = 23_000_000_000_000_000n;
export const pilotScopes = ["openid", "openid l2", "openid l2 pairwise_id"] as const;
// Info: (20261228 - Luphia) 領款只允許固定的一席與一筆代付。獎勵由協定送到該席登記的部署地址。
export const claimGas = 120_000n;
export const claimGasPrice = 30_000_000n;
export const claimBudget = claimGas * claimGasPrice;
export type MiningPolicy = { seat: 1; owner: Address; sponsor: Address; until: number; feeWei: string; claimed?: string };
export type PilotPolicy = {
  mining?: MiningPolicy;
  v: 1; origin: string; project: string; chainId: number; genesis: string; budgetWei: string;
  credentials: string[]; callbacks: string[]; scopes: string[]; wallet: Program; owner: Program;
};

export type PlanScope = Pick<PilotPolicy, "chainId" | "genesis" | "wallet" | "owner" | "mining">;

function pilotBinding(site: Station) {
  return site.purpose === "pilot" && site.environment === "production" && site.origin === "https://" + site.rpId &&
    /^[a-z0-9][a-z0-9-]{0,62}\.caloud\.tw$/.test(site.rpId);
}

export function pilotSite(site: Station) {
  return pilotBinding(site) && process.env.CAFECA_MODE !== "production" &&
    process.env.CAFECA_ENV !== "production" && process.env.CAFECA_BORG_NODE === "1" &&
    process.env.BORG_CHAIN_ID === String(BORG_NODE.chainId);
}

export function credentialPins(st: Staff) {
  return st.passkeys.filter(k => k.verifiedAt && k.publicKey).map(k => hashOf(k.credentialId)).sort();
}

export function verifySoloRoster(s: Store, r: Release, st: Staff) {
  const p = r.pilot;
  requireCondition(p && st.active && !s.activation?.recovery?.active && s.activation?.claimed.staff === st.id &&
    (!s.activation.pilotPlans || s.activation.pilotPlans === planPin(p)) &&
    (!s.activation.pilotClients || s.activation.pilotClients === hashOf([...p.callbacks].sort())) &&
    Object.values(s.staff ?? {}).filter(v => v.active && v.roles.includes("admin")).length === 1 &&
    st.roles.length === 1 && st.roles[0] === "admin" &&
    hashOf(credentialPins(st)) === hashOf(p.credentials) &&
    new Set(st.passkeys.filter(k => k.verifiedAt && k.publicKey).map(k => k.qx.toLowerCase() + k.qy.toLowerCase())).size === p.credentials.length,
  "PILOT_ROSTER_CHANGED", 403);
}

// Info: (20261226 - Luphia) 一份政策一次綁定兩張工單及所有 nonce。續接只能扣掉已終局的前綴，換發布不能重新取得另一筆額度。
export const planPin = (p: PlanScope) => hashOf([p.chainId, p.genesis, p.wallet, p.owner,
  ...(p.mining ? [p.mining.seat, p.mining.owner, p.mining.sponsor] : [])]);
let cached: { pin: string; wallet: ReturnType<typeof program>; owner: ReturnType<typeof program> } | undefined;
export function plans(p: PlanScope) {
  const pin = planPin(p);
  if (cached?.pin === pin) return cached;
  const wallet = program(p.wallet, p.chainId), owner = program(p.owner, p.chainId);
  const a = wallet.plan.roles, b = owner.plan.roles;
  requireCondition(p.wallet.kind === "wallet" && p.owner.kind === "owner" && a.threshold === 2 && a.members.length === 3 &&
    wallet.steps.length === 29 && owner.steps.length === 1 &&
    b.threshold === a.threshold && b.deployer === a.deployer && hashOf(b.members) === hashOf(a.members) &&
    p.owner.nonce === p.wallet.nonce + wallet.steps.length &&
    BigInt(p.wallet.maximum) === wallet.ceiling && BigInt(p.owner.maximum) === owner.ceiling &&
    wallet.ceiling + owner.ceiling <= pilotBudget, "PILOT_BUDGET_OR_COUNCIL");
  cached = { pin, wallet, owner };
  return cached;
}

export function pilotLimits(p: PilotPolicy) {
  const { wallet, owner } = plans(p);
  const maximum = wallet.ceiling + owner.ceiling;
  return {
    maximum: String(maximum), claimFee: p.mining?.feeWei, remaining: String(pilotBudget - maximum - (p.mining ? claimBudget : 0n)), limit: p.budgetWei,
    deposit: p.wallet.roles.wallet!.deposit, stake: p.wallet.roles.wallet!.stake,
    orders: [wallet, owner].map(b => ({ kind: b.plan.kind, digest: b.digest, nonce: b.plan.nonce, count: b.steps.length,
      principal: String(b.principal), fee: String(b.fee), maximum: String(b.ceiling) })),
  };
}

export function validateMining(p: PilotPolicy, window: Pick<Release, "issued" | "expires">) {
  const m = p.mining;
  const settled = !!m && Object.hasOwn(m, "claimed");
  exact(m, "seat owner sponsor until feeWei" + (settled ? " claimed" : ""));
  if (settled) requireCondition(webDeployment() && typeof m.claimed === "string" &&
    /^0x(?!0{64}$)[0-9a-f]{64}$/.test(m.claimed), "MINING_RECEIPT_INVALID");
  const { wallet, owner } = plans(p);
  const r = wallet.plan.roles;
  const reserved = [r.deployer, r.anchor, ...r.members, r.wallet!.kyc, r.wallet!.card, r.wallet!.guardian, r.wallet!.relay,
    r.wallet!.policySigner, ...[...wallet.steps, ...owner.steps].map(s => s.created)].filter(Boolean).map(x => x!.toLowerCase());
  requireCondition(p.chainId === PILOT_CHAIN && p.wallet.nonce === 0 && m.seat === 1 &&
    address(m.owner) && address(m.sponsor) && m.owner.toLowerCase() !== m.sponsor.toLowerCase() &&
    [m.owner, m.sponsor].every(x => BigInt(x) > 65535n && !reserved.includes(x.toLowerCase())) &&
    Number.isSafeInteger(m.until) && m.until > (settled ? 0 : window.issued) && m.until < window.expires &&
    m.feeWei === String(claimBudget) && wallet.ceiling + owner.ceiling + claimBudget <= pilotBudget,
  "MINING_POLICY_INVALID");
}

export function validatePilot(p: PilotPolicy, site: Station, window?: Pick<Release, "issued" | "expires">) {
  exact(p, "v origin project chainId genesis budgetWei credentials callbacks scopes wallet owner" + (Object.hasOwn(p, "mining") ? " mining" : ""));
  requireCondition(pilotBinding(site) && p.v === 1 && p.origin === site.origin && p.project === site.project &&
    p.chainId === BORG_NODE.chainId && /^0x(?!0{64}$)[0-9a-f]{64}$/.test(p.genesis) &&
    p.genesis === BORG_NODE.genesis && p.budgetWei === String(pilotBudget),
  "PILOT_SITE_MISMATCH", 403);
  requireCondition(Array.isArray(p.credentials) && p.credentials.length >= 2 && p.credentials.length <= 32 &&
    p.credentials.every((x, i) => typeof x === "string" && digestPattern.test(x) && (!i || x > p.credentials[i - 1])),
  "PILOT_BACKUP_REQUIRED");
  requireCondition(Array.isArray(p.scopes) && p.scopes.length >= 1 && p.scopes.length <= pilotScopes.length &&
    p.scopes.every((v, i) => v === pilotScopes[i]), "PILOT_SCOPE_INVALID");
  requireCondition(Array.isArray(p.callbacks) && [0, 2].includes(p.callbacks.length), "PILOT_CALLBACKS_REQUIRED");
  const hosts = new Set([site.rpId]);
  for (const uri of p.callbacks) {
    const u = typeof uri === "string" && URL.parse(uri);
    requireCondition(u && u.protocol === "https:" && !u.port && u.origin + "/callback" === uri && !hosts.has(u.hostname) &&
      /^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,63}$/.test(u.hostname) && !/\.(?:example|test|invalid|localhost|local)$/.test(u.hostname),
    "PILOT_CALLBACKS_INVALID");
    hosts.add(u.hostname);
  }
  plans(p);
  if (Object.hasOwn(p, "mining")) {
    requireCondition(window, "MINING_WINDOW_REQUIRED");
    validateMining(p, window);
  }
}

export function pilotOrder(p: PlanScope, b: ReturnType<typeof program>, revision: number) {
  const expected = plans(p);
  requireCondition((b.plan.kind === "wallet" && revision === 0 && expected.wallet.digest === b.digest) ||
    (b.plan.kind === "owner" && revision >= 1 && expected.owner.digest === b.digest), "PILOT_ORDER_CHANGED", 409);
}

export function pilotClient(p: PilotPolicy, client: { redirect?: unknown; login?: unknown; disclosureRp?: unknown }) {
  requireCondition(typeof client.redirect === "string" && p.callbacks.includes(client.redirect) &&
    client.login === "A" && !client.disclosureRp, "PILOT_CLIENT_NOT_ALLOWED", 403);
}

export function pilotWallet(p: PlanScope, d: Deployment, roles: Roles) {
  const { wallet } = plans(p);
  const fields = components(wallet.wallet as Deployment);
  requireCondition(d.deployed && hashOf(roles) === hashOf(p.wallet.roles) && fields.length === components(d).length &&
    fields.every(k => wallet.wallet[k]?.toLowerCase() === d[k]?.toLowerCase()), "PILOT_WALLET_CHANGED", 409);
}

export function pilotOwner(p: PlanScope, factory: string) {
  requireCondition(plans(p).owner.ownerFactory?.toLowerCase() === factory.toLowerCase(), "PILOT_FACTORY_CHANGED", 409);
}
