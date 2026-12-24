import "server-only";
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { contentDigest, ticketSubject } from "@/lib/authorization";
import { authorityBasis, canonical, documentFields, documentHash, signingOrder, type Manifest, type Packet, type Signature } from "@/lib/document";
import { checkEvidence, type Authorization } from "./authorization";

export function publicKeyId(key: KeyObject) {
  if (key.type !== "public" || key.asymmetricKeyType !== "ed25519") throw new Error("需要 Ed25519 公鑰");
  return createHash("sha256").update(key.export({ format: "der", type: "spki" })).digest("hex");
}

function proofMatches(proof: Authorization, account: string, site: string, purpose: string, fields: Record<string, string>, at?: number) {
  const t = proof.ticket;
  return t.purpose === purpose && t.origin === site && t.subject === ticketSubject(account, t.id) &&
    t.expiresAt - t.issuedAt === 180_000 && (at === undefined || (t.issuedAt <= at && at < t.expiresAt)) &&
    t.digest === contentDigest(fields) && checkEvidence(proof);
}

export function verifyMandate(m: Manifest, grant: Authorization | null, site: string) {
  const c = m.company;
  if (!c) return !grant && m.grant === "";
  const { company, member, category, application, limit, expiresAt, basis } = c;
  return !!grant && member === m.author && c.representative !== member && m.grant === c.id && m.category === category &&
    Number(m.amount) <= Number(limit) && m.deadline <= Number(expiresAt) && documentHash(grant) === c.mandate &&
    proofMatches(grant, c.representative, site, "company.delegate", { company, member, category, application, limit, expiresAt, basis });
}

export function verifySignature(m: Manifest, prior: Signature[], current: Signature, site: string) {
  const expected = signingOrder(m)[prior.length];
  const { actor, step, at, evidence, checked } = current;
  if (!expected || expected.step !== step || expected.actor !== actor || at < (prior.at(-1)?.at ?? m.createdAt) ||
      at >= m.deadline || prior.some(v => v.evidence.ticket.keyId === evidence.ticket.keyId) ||
      !proofMatches(evidence, actor, site, step, documentFields(m, step, actor, documentHash(prior)), at)) return false;
  if (!m.company) return checked === null;
  const f = m.company;
  return !!checked && checked.application === f.application && checked.company === f.company && authorityBasis(checked) === f.basis &&
    checked.member === m.author && checked.representative === f.representative && checked.representativeRole === 2 &&
    [1, 2].includes(checked.memberRole) && checked.checkedAt <= at && at - checked.checkedAt < 15000 &&
    checked.validUntil > at && (step === "document.accept"
      ? checked.counterparty?.account === m.counterparty && checked.counterparty.expiresAt > at
      : !checked.counterparty) && checked.credentials.length === 3 && checked.credentials.every((v, i) =>
      v.account === [f.company, f.representative, m.author][i] && v.expiresAt > at) &&
    prior.every(p => documentHash(p.checked?.credentials) === documentHash(checked.credentials));
}

// Info: (20261224 - Luphia) 查驗者必須從獨立管道取得簽發公鑰與預期網站。封存包不提供信任根。
export function verifyPacket(packet: Packet, pinned: string | Buffer | KeyObject, site: string) {
  try {
    const key = typeof pinned === "string" || Buffer.isBuffer(pinned) ? createPublicKey(pinned) : pinned;
    const { receipt: r, seal } = packet;
    if (seal.kid !== publicKeyId(key) || !verify(null, Buffer.from(canonical(r)), key, Buffer.from(seal.signature, "base64url"))) return false;
    const m = r.manifest;
    const order = signingOrder(m);
    return r.format === "cafeca/receipt-v1" && r.site === site && m.format === "cafeca/text-v1" && m.currency === "TWD" &&
      m.consent === "electronic-contract-v1" && new Set(order.map(x => x.actor.toLowerCase())).size === order.length &&
      r.digest === documentHash(m) && verifyMandate(m, r.mandate, site) && r.signatures.length === order.length &&
      r.signatures.at(-1)?.at === r.completedAt &&
      r.signatures.every((e, i) => verifySignature(m, r.signatures.slice(0, i), e, site));
  } catch {
    return false;
  }
}
