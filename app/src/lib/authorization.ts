import { sha256, stringToHex, type Hex } from "viem";

export const purposes = [
  "security.loss", "security.logout", "security.add", "security.remove", "company.delegate", "company.revoke",
  "document.sign", "document.countersign", "document.accept", "document.cancel",
  "private.enroll", "private.trust", "private.remove", "private.block",
  "agent.connect", "agent.chat", "agent.manage", "agent.oauth",
  "federation.login", "federation.revoke",
  "borg.owner", "borg.credential", "borg.messaging",
] as const;
export type Purpose = (typeof purposes)[number];
export type Fields = Record<string, string>;
export type Ticket = {
  id: string;
  purpose: Purpose;
  origin: string;
  keyId: Hex;
  issuedAt: number;
  expiresAt: number;
  version: number;
  subject: Hex;
  digest: Hex;
};
export type Proof = {
  id: string;
  sig: { authenticatorData: Hex; clientDataJSON: string; challengeIndex: string; typeIndex: string; r: Hex; s: Hex };
};

export function fingerprint(value: unknown) {
  return sha256(stringToHex(JSON.stringify(value)));
}

// Info: (20261224 - Luphia) 只接受單層字串欄位，按欄名排序。有效期限、用途與網站一起簽，簽署者可在裝置上重算。
export const contentDigest = (fields: Fields) => fingerprint(Object.keys(fields).sort().map(k => [k, fields[k]]));
export const ticketSubject = (address: string, id: string) => fingerprint(["CAFECA subject v1", address.toLowerCase(), id]);
export const actionDigest = (t: Ticket) => fingerprint([
  "CAFECA approval v1", t.id, t.origin, t.subject, t.keyId, t.version, t.purpose, t.digest, t.issuedAt, t.expiresAt,
]);
