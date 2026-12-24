import "server-only";
import { getAddress, isAddress, type Address } from "viem";
import { DEPLOYMENT, IdentityStatus, NETWORK, SignerClass } from "@/lib/config";
import { categories, type Mandates, type MandateFields } from "@/lib/mandate";
import type { Proof } from "@/lib/authorization";
import { checkSession, accessVersion, closing, opaqueId, type Actor } from "./access";
import { takeAction, insist, type Authorization } from "./authorization";
import { identityState } from "./identity";
import { Role, membershipOf } from "./entity";
import { publicClient } from "./chain";
import { documentHash, authorityBasis } from "@/lib/document";
import { kycOf } from "./borg/owner";
import type { EntityRecord, Store } from "./store";

export type Mandate = MandateFields & {
  id: string; representative: string; createdAt: number; revokedAt?: number; memberVersion: number;
  approval: Authorization; cancellation?: Authorization;
};

export function currentCompany(rec: EntityRecord | undefined, now = Date.now()) {
  const a = rec?.application;
  const binding = rec?.verified;
  const monitor = rec?.monitor;
  return !!(a && binding && binding.txHash && a.status === "approved" && a.review?.decision === "approved" &&
    a.result?.txHash === binding.txHash && a.ubn === binding.ubn && a.authority && !a.authority.revocation && a.authority.expiresAt > now &&
    !a.moeaca?.testPki && monitor?.status === "ok" && monitor.lastCheck <= now && now - monitor.lastCheck < 48 * 3600_000);
}

export function person(s: Store, address: string) {
  const { l2, idHash } = kycOf(s, address);
  insist(l2 && idHash && !closing(s, address) && !s.identities?.[address.toLowerCase()]?.closedAt, "需要有效實名資料", 403);
  return idHash.toLowerCase();
}

type Credential = { account: string; nonce: string; signer: string; issuedAt: number; expiresAt: number };
export type AuthorityFacts = {
  application: string; company: string; representative: string; member: string;
  checkedAt: number; validUntil: number; representativeRole: Role; memberRole: Role;
  chainId: number; registry: string; validator: string; block: string; blockHash: string;
  representativeVersion: string; roleVersion: string;
  credentials: Credential[]; counterparty?: Credential;
};

export { authorityBasis } from "@/lib/document";

export function leaderBinding(chain: number, validator: string, registry: string, version: string, credential: Credential) {
  return documentHash(["CAFECA representative v1", chain, validator, registry, version, credential]);
}

async function qualificationBlock(checkedAt: number) {
  const [chainId, block] = await Promise.all([publicClient.getChainId(), publicClient.getBlock({ blockTag: "latest" })]);
  const { memberValidator, identityRegistry } = DEPLOYMENT;
  insist(chainId === NETWORK.chainId && memberValidator && identityRegistry && block.timestamp * 1000n >= BigInt(checkedAt - 120_000) &&
    block.timestamp * 1000n <= BigInt(checkedAt + 30_000), "無法確認最新的資格區塊，請檢查網路及節點", 503);
  return { chainId, block, memberValidator, identityRegistry };
}

function activeCredential(account: Address, st: Awaited<ReturnType<typeof identityState>>, company: boolean): Credential {
  insist(st && st.subjectType === (company ? 1 : 0) && st.status === IdentityStatus.ACTIVE &&
    st.effectiveLevel >= 2 && st.signerClass === SignerClass.PRODUCTION && st.expiry * 1000 > Date.now(),
  "企業授權需要正式有效的實名資格", 403);
  return { account, nonce: st.nonce.toString(), signer: st.signer, issuedAt: st.issuedAt, expiresAt: st.expiry * 1000 };
}

// Info: (20261224 - Luphia) 核准代表權時先固定本人資格與任期。公司資格尚待該案簽發，後續每次使用時另查。
export async function loadLeader(entity: string, applicant: string, checkCompany: boolean) {
  const checkedAt = Date.now(), account = getAddress(applicant), org = getAddress(entity);
  const { chainId, block, memberValidator, identityRegistry } = await qualificationBlock(checkedAt);
  const [role, personal, corporate] = await Promise.all([
    membershipOf(account, org, block.number), identityState(account, block.number),
    checkCompany ? identityState(org, block.number) : null,
  ]);
  insist(role.role === Role.ADMIN && role.version !== "0" && Date.now() - checkedAt < 15_000, "代表人的任期或資格已改變", 403);
  if (checkCompany) activeCredential(org, corporate, true);
  return leaderBinding(chainId, memberValidator, identityRegistry, role.version, activeCredential(account, personal, false));
}

// Info: (20261224 - Luphia) 只接受伺服器查得的正式資格。送件者傳來的角色、公司狀態與簽發者均不採信。
export async function loadAuthority(s: Store, company: string, member: string, counterparty?: string): Promise<AuthorityFacts> {
  const rec = s.entities?.[company.toLowerCase()];
  insist(rec?.application && currentCompany(rec), "公司核驗待更新或已失效", 409);
  const representative = getAddress(rec.application.applicant);
  const org = getAddress(company), other = getAddress(member);
  const accounts = [org, representative, other, ...(counterparty ? [getAddress(counterparty)] : [])];
  const checkedAt = Date.now();
  const { chainId, block, memberValidator, identityRegistry } = await qualificationBlock(checkedAt);
  const [rep, employee, ...info] = await Promise.all([
    membershipOf(representative, org, block.number), membershipOf(other, org, block.number),
    ...accounts.map(a => identityState(a, block.number)),
  ]);
  const credentials = info.map((st, i) => activeCredential(accounts[i], st, i === 0));
  return { company: org, representative, member: other, checkedAt, application: rec.application.id,
    validUntil: Math.min(...credentials.slice(0, 3).map(c => c.expiresAt)),
    chainId, block: block.number.toString(), blockHash: block.hash, registry: identityRegistry, validator: memberValidator,
    representativeRole: rep.role, memberRole: employee.role, representativeVersion: rep.version, roleVersion: employee.version,
    credentials: credentials.slice(0, 3), ...(counterparty && { counterparty: credentials[3] }) };
}

export function checkAuthority(s: Store, f: AuthorityFacts, terms: MandateFields, now = Date.now()) {
  const rec = s.entities?.[f.company.toLowerCase()];
  const a = rec?.application;
  insist(a?.authority && currentCompany(rec, now) && a.id === f.application && a.id === terms.application &&
    getAddress(a.applicant) === f.representative && f.representativeRole === Role.ADMIN && f.memberRole !== Role.NONE &&
    f.representativeVersion !== "0" && f.roleVersion !== "0" && terms.basis === authorityBasis(f) &&
    a.authority.leader === leaderBinding(f.chainId, f.validator, f.registry, f.representativeVersion, f.credentials[1]) &&
    f.company === terms.company && f.member === terms.member && f.checkedAt <= now && now - f.checkedAt < 15_000 && f.validUntil > now,
  "代表權、成員資格或公司狀態已改變", 409);
  insist(person(s, f.member) !== person(s, f.representative), "代表人與簽署人必須是不同的自然人", 403);
  insist(Object.hasOwn(categories, terms.category) && /^[1-9]\d{0,9}$/.test(terms.limit) &&
    Number(terms.limit) <= a.authority.documentLimit && /^\d{13}$/.test(terms.expiresAt) &&
    Number(terms.expiresAt) > now && Number(terms.expiresAt) <= Math.min(a.authority.expiresAt, f.validUntil),
  "文件類別、金額或期限超出代表人授權", 409);
}

export function liveGrant(s: Store, g: Mandate, now = Date.now()) {
  const rec = s.entities?.[g.company.toLowerCase()];
  return !g.revokedAt && currentCompany(rec, now) && g.application === rec?.application?.id &&
    Number(g.expiresAt) > now && accessVersion(s, g.representative) === g.approval.ticket.version &&
    g.memberVersion === accessVersion(s, g.member);
}

export function mandates(s: Store, viewer: Actor, company: Address): Mandates {
  checkSession(s, viewer);
  const rec = s.entities?.[company.toLowerCase()];
  const a = rec?.application;
  insist(rec?.verified && a?.authority, "尚無已複核的代表權", 404);
  const representative = getAddress(a.applicant);
  const grants = Object.values(s.mandates ?? {}).filter(g => g.company === company &&
    (g.representative === viewer.address || g.member === viewer.address)).map(g => ({
    id: g.id, company, application: g.application, representative: g.representative, member: g.member, basis: g.basis,
    category: g.category, limit: g.limit, expiresAt: g.expiresAt, createdAt: g.createdAt, revokedAt: g.revokedAt, current: liveGrant(s, g),
  }));
  return { company, name: rec.verified.name, application: a.id, representative, maximum: a.authority.documentLimit,
    expiresAt: a.authority.expiresAt, managesAgents: a.authority.manageAgents, available: currentCompany(rec), grants };
}

export function grantMandate(s: Store, actor: Actor, origin: string, fields: MandateFields, proof: Proof, facts: AuthorityFacts) {
  insist(isAddress(fields.member) && actor.address === facts.representative, "僅經複核的代表人可委任", 403);
  checkAuthority(s, facts, fields);
  const grants = s.mandates ??= {};
  insist(!Object.values(grants).some(g => g.company === fields.company && g.member === fields.member &&
    g.category === fields.category && liveGrant(s, g)), "已有相同用途的委任，請先撤銷", 409);
  const approval = takeAction(s, actor, origin, "company.delegate", fields, proof);
  const id = opaqueId();
  grants[id] = { ...fields, id, representative: actor.address, approval, memberVersion: accessVersion(s, fields.member), createdAt: Date.now() };
  return id;
}

export function revokeMandate(s: Store, actor: Actor, origin: string, company: string, id: string, proof: Proof) {
  const g = s.mandates?.[id];
  insist(g && g.company === company && !g.revokedAt && [g.representative, g.member].includes(actor.address), "無法撤銷這筆委任", 403);
  g.cancellation = takeAction(s, actor, origin, "company.revoke", { company, id }, proof);
  g.revokedAt = Date.now();
}
