import { CoseKey, DeviceKey, Issuer, KeyAuthorizations, SignatureAlgorithm } from "@owf/mdoc";
import { StatusList } from "@owf/token-status-list";
import { createCertificate } from "@owf/x509";
import { SignJWT } from "jose";
import { type Grant, validateApplication } from "./enrollment";
import { DAY, DOC, FIELD, INTENT, SIZE, enc, ensure, es, fingerprint, localSigner, point, random, signingKey, validName } from "./profile";
import { type Bulletin, DIRECT, SAMPLE, base64Der, context, readCertificate, statusUri, thumbprint } from "./trust";

export type Authority = {
  certificate: string;
  jwk: JsonWebKey;
  allocations: Record<string, { slots: number[]; keys: string[]; request: string }>;
  revoked: number[];
};

export async function createAuthority(name: string, sample: boolean, now = Date.now()): Promise<Authority> {
  ensure(validName(name));
  const { jwk, publicKey } = await localSigner();
  const key = await signingKey(jwk);
  const certificate = await createCertificate({
    subject: [["countryName", "TW"], ["organizationalUnitName", sample ? SAMPLE : DIRECT], ["commonName", name]],
    subjectPublicKey: publicKey, serialNumber: random(16),
    notBefore: new Date(Math.floor(now / DAY) * DAY - DAY), notAfter: new Date(now + 365 * DAY), signatureAlgorithm: "ES256",
    signer: async bytes => new Uint8Array(await crypto.subtle.sign(es, key, new Uint8Array(bytes))),
  });
  return { certificate: enc(certificate.der), jwk, allocations: {}, revoked: [] };
}

export async function publish(authority: Authority, now = Date.now()): Promise<Bulletin> {
  const { certificate, jwk, revoked } = authority;
  const { pin, der, cert, key } = await readCertificate(certificate, now);
  ensure(key.x === jwk.x && key.y === jwk.y);
  const list = new StatusList(Array<number>(SIZE).fill(0), 1);
  for (const slot of revoked) list.setStatus(slot, 1);
  const token = await new SignJWT({ status_list: { bits: 1, lst: enc(list.compressStatusListToBytes()) } })
    .setProtectedHeader({ alg: "ES256", typ: "statuslist+jwt", x5c: [base64Der(der)] })
    .setSubject(statusUri(pin)).setIssuedAt(Math.floor(now / 1000))
    .setExpirationTime(Math.floor(Math.min(now + DAY, cert.notAfter.getTime()) / 1000))
    .sign(await signingKey(jwk));
  return { format: "cafeca-status-1", certificate, token };
}

// Info: (20261229 - Luphia) 審查人從已查核的來源另行提供事實。申請封包只能要求某欄，不能自填簽發值。
export async function issue(authority: Authority, application: unknown, approved: { age_over_18: true } | { verified_name: string }, now = Date.now()) {
  const pin = await thumbprint(authority.certificate);
  const { ticket, fact, points } = await validateApplication(application, pin, now);
  const info = await readCertificate(authority.certificate, now);
  const value = "age_over_18" in approved ? approved.age_over_18 : approved.verified_name;
  ensure(fact === "age_over_18" ? value === true : validName(value), "scope");
  ensure(!Object.hasOwn(authority.allocations, ticket), "used");
  const used = new Set(Object.values(authority.allocations).flatMap(v => v.keys));
  const keys = await Promise.all(points.map(p => fingerprint(p.x)));
  ensure(keys.every(key => !used.has(key)), "used");
  const allocated = new Set(Object.values(authority.allocations).flatMap(v => v.slots));
  ensure(allocated.size + points.length < SIZE / 2);
  const slots = points.map(() => {
    let idx: number;
    do { idx = crypto.getRandomValues(new Uint32Array(1))[0] % SIZE; } while (allocated.has(idx));
    allocated.add(idx);
    return idx;
  });
  const publicKey = point(authority.jwk);
  ensure(info.key.x === publicKey.x && info.key.y === publicKey.y);
  const ctx = context(undefined, { key: await signingKey(authority.jwk), publicKey });
  const day = Math.floor(now / DAY) * DAY;
  const signed = new Date(day);
  const validUntil = new Date(Math.min(day + 7 * DAY, info.cert.notAfter.getTime()));
  const documents = await Promise.all(points.map(async (pub, i) => {
    const credential = await new Issuer(DOC, ctx).addIssuerNamespace(FIELD, { [fact]: value }).sign({
      signingKey: CoseKey.fromJwk(publicKey), algorithm: SignatureAlgorithm.ES256, digestAlgorithm: "SHA-256",
      certificates: [info.der], includeX5t: true,
      validityInfo: { signed, validFrom: signed, validUntil },
      deviceKeyInfo: {
        deviceKey: DeviceKey.fromJwk(pub),
        keyAuthorizations: KeyAuthorizations.create({ dataElements: new Map([[INTENT, ["request_digest"]]]) }),
      },
      status: { statusList: { uri: statusUri(pin), idx: slots[i] } },
    });
    return enc(credential.encode());
  }));
  const grant: Grant = { format: "cafeca-grant-1", documents, ticket };
  const request = await fingerprint(JSON.stringify(application));
  return { grant, authority: { ...authority, allocations: { ...authority.allocations, [ticket]: { slots, keys, request } } } };
}

export function revoke(authority: Authority, ticket: string) {
  ensure(Object.hasOwn(authority.allocations, ticket));
  return { ...authority, revoked: Array.from(new Set([...authority.revoked, ...authority.allocations[ticket].slots])) };
}
