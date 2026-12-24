import { p256 } from "@noble/curves/p256";
import { createHash, randomBytes } from "node:crypto";
import { bytesToHex, getAddress, hexToBytes, toHex, type Hex } from "viem";
import { actionDigest, type Fields, type Proof, type Purpose, type Ticket } from "@/lib/authorization";
import type { MandateFields } from "@/lib/mandate";
import { opaqueId, startSession } from "../server/access";
import { issueAction } from "../server/authorization";
import { rootKeyIdOf } from "../server/passkey-auth/identities";
import { authorityBasis, leaderBinding, type AuthorityFacts } from "../server/mandate";
import type { Store } from "../server/store";
import { addr } from "./sandbox";

export const origin = "https://id.cafeca.test";
export const org = getAddress(addr(1000));
export function memoryStore() {
  return { identities: {}, identityKeys: {}, kyc: {}, profiles: {}, entities: {}, staff: {} } as unknown as Store;
}

const hash = (v: string | Buffer) => createHash("sha256").update(v).digest();
export function authenticator() {
  const secret = p256.utils.randomPrivateKey();
  const pub = p256.getPublicKey(secret, false);
  const qx = bytesToHex(pub.slice(1, 33)), qy = bytesToHex(pub.slice(33));
  const keyId = rootKeyIdOf(qx, qy);
  const rp = hash(new URL(origin).hostname);
  const credentialId = randomBytes(32).toString("base64url");
  function assertion(d: Hex, flags = 5, from = origin) {
    const ad = Buffer.concat([rp, Buffer.from([flags, 0, 0, 0, 1])]);
    const cd = JSON.stringify({ type: "webauthn.get", challenge: Buffer.from(hexToBytes(d)).toString("base64url"), origin: from, crossOrigin: false });
    const sig = p256.sign(hash(Buffer.concat([ad, hash(cd)])), secret, { lowS: true });
    return {
      credential: { credentialId, clientDataJSON: Buffer.from(cd).toString("base64url"),
        authenticatorData: ad.toString("base64url"), signature: Buffer.from(sig.toDERRawBytes()).toString("base64url") },
      sig: { clientDataJSON: cd, authenticatorData: bytesToHex(ad), r: toHex(sig.r, { size: 32 }), s: toHex(sig.s, { size: 32 }),
        typeIndex: String(cd.indexOf('"type":')), challengeIndex: String(cd.indexOf('"challenge":')) },
    };
  }
  function sign(t: Ticket, flags = 5, from = origin): Proof {
    return { id: t.id, sig: assertion(actionDigest(t), flags, from).sig };
  }
  return { keyId, qx, qy, rpIdHash: bytesToHex(rp), credentialId, sign, assertion };
}

export function participant(s: Store, n: number, natural = n) {
  const address = getAddress(addr(n)), id = address.toLowerCase();
  const authent = authenticator();
  const { keyId, qx, qy, rpIdHash, credentialId } = authent;
  (s.identities ??= {})[id] ??= { id, rootKeyId: keyId, source: "register", factoryKind: "v3", createdAt: Date.now() } as never;
  ((s.identityKeys ??= {})[id] ??= {})[keyId] = { qx, qy, rpIdHash, credentialId, keyClass: 1, source: "register", addedAt: Date.now() };
  s.kyc[id] = { level: 2, idHash: toHex(natural, { size: 32 }) } as never;
  const actor = startSession(s, address, keyId, opaqueId());
  return { ...authent, actor, address, id, approve(p: Purpose, fields: Fields) {
    return authent.sign(issueAction(s, actor, origin, p, fields));
  } };
}

export function company(s: Store) {
  const rep = participant(s, 1), member = participant(s, 2);
  const now = Date.now(), expiresAt = now + 86_400_000;
  const application = opaqueId();
  const ubn = "12345678";
  const txHash = "0x" + "a".repeat(64);
  const gcis = { ubn, status: "核准設立", name: "合成公司", responsible: "申請人", changeDate: "1100101" };
  s.entities![org.toLowerCase()] = {
    entity: org, verified: { ubn, name: gcis.name, txHash }, monitor: { status: "ok", lastCheck: now },
    application: { id: application, applicant: rep.address, applicantName: "申請人", path: "letter", gcis,
      letter: "letter.pdf", evidenceHash: hash("letter").toString("hex"), ubn, status: "approved", review: { decision: "approved" },
      result: { txHash }, authority: { documentLimit: 1000, expiresAt, manageAgents: false, digest: "review" } },
  } as never;
  const fields: MandateFields = { company: org, member: member.address, category: "purchase", application, limit: "500", expiresAt: String(expiresAt - 5000), basis: "" };
  const facts: AuthorityFacts = { application, company: org, representative: rep.address, member: member.address,
    representativeRole: 2, memberRole: 1, checkedAt: now, validUntil: expiresAt,
    chainId: 31337, registry: addr(20), validator: addr(21), block: "5", blockHash: toHex(5, { size: 32 }),
    representativeVersion: "1", roleVersion: "1",
    credentials: [org, rep.address, member.address].map(account => ({ account, nonce: "1", signer: addr(444), issuedAt: now - 1, expiresAt })) };
  fields.basis = authorityBasis(facts);
  s.entities![org.toLowerCase()].application!.authority!.leader = leaderBinding(facts.chainId, facts.validator, facts.registry,
    facts.representativeVersion, facts.credentials[1]);
  return { rep, member, rec: s.entities![org.toLowerCase()], fields, facts };
}
