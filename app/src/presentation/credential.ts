import { Holder, IssuerSigned, SignatureAlgorithm } from "@owf/mdoc";
import { DAY, DOC, FIELD, INTENT, SIZE, type Fact, type PublicPoint, dec, enc, ensure, exact,
  fingerprint, point, validName } from "./profile";
import { type Anchor, type Source, context, sourceFor, statusUri } from "./trust";
import { inspectCredential } from "./wire";

export type DocumentSlot = { fact: Fact; pin: string; key: PublicPoint; encoded: string; id: string };
export const deviceId = (key: PublicPoint) => fingerprint(key.x);
export function options(source: Source, now: number) {
  return { trustedCertificates: [{ issuance: [source.der], status: [source.der] }],
    status: { maxDecompressedBytes: SIZE / 8 }, now: new Date(now), skewSeconds: 0 };
}

// Info: (20261229 - Luphia) 僅接受單一欄位、單一裝置金鑰及本次請求的摘要，不允許出示帳戶或其他欄位。
export function inspectDocument(credential: IssuerSigned, source: Source, fact: Fact, now: number) {
  const auth = credential.issuerAuth;
  const mso = auth.mobileSecurityObject;
  const { deviceKey, keyAuthorizations, keyInfo } = mso.deviceKeyInfo;
  const { signed, validFrom, validUntil } = mso.validityInfo;
  ensure(mso.docType === DOC && mso.digestAlgorithm === "SHA-256" && auth.algorithm === SignatureAlgorithm.ES256);
  ensure(auth.certificateChain.length === 1 && enc(auth.certificate) === source.bulletin.certificate, "unknown");
  ensure(!deviceKey.d && !deviceKey.k && !deviceKey.keyId && !keyInfo);
  ensure(keyAuthorizations?.dataElements?.size === 1 && !keyAuthorizations.namespaces &&
    keyAuthorizations.dataElements.get(INTENT)?.length === 1 &&
    keyAuthorizations.dataElements.get(INTENT)?.[0] === "request_digest");
  const digests = mso.valueDigests.valueDigests;
  const items = credential.getIssuerNamespace(FIELD);
  ensure(digests.size === 1 && digests.get(FIELD)?.size === 1 && credential.issuerNamespaces?.issuerNamespaces.size === 1 &&
    items?.length === 1 && items[0].elementIdentifier === fact, "scope");
  const value = items[0].elementValue;
  ensure((fact === "age_over_18" && value === true) || (fact === "verified_name" && validName(value)));
  ensure(signed.getTime() === validFrom.getTime() && signed.getTime() % DAY === 0 &&
    signed.getTime() >= source.cert.notBefore.getTime() && validFrom.getTime() <= now && validUntil.getTime() > now &&
    validUntil.getTime() <= Math.min(validFrom.getTime() + 7 * DAY, source.cert.notAfter.getTime()), "expired");
  const status = mso.status?.statusList;
  ensure(status && !mso.status?.identifierList && !status.certificate && status.uri === statusUri(source.pin) &&
    Number.isSafeInteger(status.idx) && status.idx >= 0 && status.idx < SIZE);
  ensure(source.issued >= signed.getTime() && source.expires > now, "stale");
  ensure(source.statuses.getStatus(status.idx) === 0, "revoked");
  return { value: value as string | true, key: point(deviceKey.jwk), validUntil: validUntil.getTime(), index: status.idx };
}

export async function verifySlot(slot: DocumentSlot, anchor: Anchor | undefined, now = Date.now()) {
  const src = await sourceFor(anchor, slot.fact, now);
  ensure(src.pin === slot.pin && slot.id === await deviceId(slot.key), "mismatch");
  const bytes = dec(slot.encoded, 4096);
  inspectCredential(bytes);
  const doc = IssuerSigned.decode(bytes);
  const checked = inspectDocument(doc, src, slot.fact, now);
  ensure(checked.key.x === slot.key.x && checked.key.y === slot.key.y, "mismatch");
  await Holder.verifyIssuerSigned({ issuerSigned: doc, ...options(src, now) }, context(src));
  return { ...checked, doc, src };
}

export type Pending = { pin: string; ticket: string; fact: Fact; keys: PublicPoint[] };
export async function acceptGrant(raw: unknown, enrollment: Pending, anchor: Anchor, now = Date.now()) {
  exact(raw, "format ticket documents");
  const { ticket, documents } = raw;
  ensure(raw.format === "cafeca-grant-1" && ticket === enrollment.ticket && Array.isArray(documents) &&
    documents.length > 0 && documents.length <= 8 && documents.length === enrollment.keys.length, "mismatch");
  const seen = new Set<number>();
  const slots: DocumentSlot[] = [];
  for (const [i, encoded] of documents.entries()) {
    const key = enrollment.keys[i];
    const slot = { pin: enrollment.pin, key, fact: enrollment.fact, encoded, id: await deviceId(key) };
    const checked = await verifySlot(slot, anchor, now);
    ensure(!seen.has(checked.index) && !slots.some(s => s.id === slot.id), "used");
    seen.add(checked.index);
    slots.push(slot);
  }
  return slots;
}
