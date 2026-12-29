import { type MdocContext, CoseKey, SignatureAlgorithm } from "@owf/mdoc";
import { StatusList } from "@owf/token-status-list";
import { parseCertificate, verifyCertificateSignature } from "@owf/x509";
import { jwtVerify } from "jose";
import {
  DAY, SIZE, MAX_BUNDLE, type Fact, type PublicPoint, dec, enc, ensure, es, exact, fingerprint,
  isFact, point, random, sha256, validName, verificationKey,
} from "./profile";

export type Bulletin = { format: "cafeca-status-1"; certificate: string; token: string };
export type Anchor = { bulletin: Bulletin; allowed: Fact[] };
export type Source = Awaited<ReturnType<typeof inspectBulletin>>;
export const statusUri = (pin: string) => "https://status.invalid/" + pin;
export const base64Der = (der: Uint8Array) => btoa(String.fromCharCode(...der));
export const thumbprint = (certificate: string) => fingerprint(dec(certificate, 4096));
export const SAMPLE = "CAFECA SAMPLE";
export const DIRECT = "CAFECA DIRECT";

export async function readCertificate(encoded: string, now: number) {
  const der = dec(encoded, 4096);
  const cert = parseCertificate(der);
  const { subject, publicKey } = cert;
  ensure(enc(cert.der) === encoded && cert.signatureAlgorithmName === "ES256" &&
    subject.countryName && validName(subject.commonName) && publicKey.jwk);
  ensure(subject.organizationalUnitNames.length === 1 && [SAMPLE, DIRECT].includes(subject.organizationalUnitNames[0]));
  ensure(cert.notBefore.getTime() <= now && now < cert.notAfter.getTime(), "expired");
  const key = point(publicKey.jwk);
  const pub = await verificationKey(key);
  ensure(await verifyCertificateSignature(cert, der, async ({ data, signatureP1363 }) =>
    !!signatureP1363 && crypto.subtle.verify(es, pub, new Uint8Array(signatureP1363), new Uint8Array(data))));
  return { name: subject.commonName, sample: subject.organizationalUnitNames[0] === SAMPLE,
    pin: await fingerprint(der), key, cert, pub, der };
}

// Info: (20261229 - Luphia) 查驗人須透過獨立管道核對這張簽發憑證的完整指紋。簽章正確本身不建立信任。
export async function inspectBulletin(raw: unknown, now = Date.now()) {
  exact(raw, "format certificate token");
  const { certificate, token, format } = raw;
  ensure(format === "cafeca-status-1" && typeof certificate === "string" && typeof token === "string" && token.length <= MAX_BUNDLE);
  const info = await readCertificate(certificate, now);
  const { payload, protectedHeader } = await jwtVerify(token, info.pub, {
    algorithms: ["ES256"], typ: "statuslist+jwt", subject: statusUri(info.pin),
    requiredClaims: ["iat", "exp", "sub", "status_list"], currentDate: new Date(now),
  }).catch((err: unknown) => {
    ensure(!(err instanceof Error && err.name === "JWTExpired"), "stale");
    throw err;
  });
  exact(protectedHeader, "alg typ x5c");
  ensure(protectedHeader.x5c?.length === 1 && protectedHeader.x5c[0] === base64Der(info.der));
  exact(payload, "iat exp sub status_list");
  const { iat, exp, status_list: list } = payload;
  ensure(typeof iat === "number" && Number.isSafeInteger(iat) && typeof exp === "number" && Number.isSafeInteger(exp));
  const issued = iat * 1000, expires = exp * 1000;
  ensure(issued >= info.cert.notBefore.getTime() && issued <= now && expires > issued && expires <= issued + DAY &&
    expires <= info.cert.notAfter.getTime() && now < expires, "stale");
  exact(list, "bits lst");
  ensure(list.bits === 1);
  const statuses = StatusList.decompressStatusListFromBytes(dec(list.lst, MAX_BUNDLE), 1, undefined, { maxDecompressedBytes: SIZE / 8 });
  ensure(statuses.totalStatuses === SIZE);
  const bulletin: Bulletin = { certificate, format, token };
  return { ...info, issued, expires, bulletin, statuses };
}

export function checkUpdate(previous: Source, next: Source) {
  ensure(previous.pin === next.pin && (next.issued > previous.issued ||
    (next.issued === previous.issued && next.bulletin.token === previous.bulletin.token)), "clock");
  const old = previous.statuses.statusList, fresh = next.statuses.statusList;
  ensure(old.every((s, i) => s === 0 || fresh[i] === 1), "revoked");
}

export async function sourceFor(anchor: Anchor | undefined, fact: Fact, now: number) {
  ensure(anchor, "unknown");
  ensure(isFact(fact) && anchor.allowed.includes(fact), "scope");
  return inspectBulletin(anchor.bulletin, now);
}

// Info: (20261229 - Luphia) 只接受事先採信的單張簽發證書，不建構來自出示者的其他憑證鏈。狀態 URI 僅用來索引本機簽章快照。
export function context(source?: Source, signer?: { key: CryptoKey; publicKey: PublicPoint }): MdocContext {
  function pinned(bytes: Uint8Array) {
    ensure(source && enc(bytes) === source.bulletin.certificate, "unknown");
    return source;
  }
  return {
    async fetch(input, _init, context) {
      ensure(source && context.type === "statusList" && input === statusUri(source.pin));
      return new Response(source.bulletin.token, { headers: { "content-type": "application/statuslist+jwt" } });
    },
    crypto: {
      random,
      digest({ digestAlgorithm, bytes }) {
        ensure(digestAlgorithm === "SHA-256");
        return sha256(bytes);
      },
    },
    cose: { sign1: {
      async sign({ key, algorithm, toBeSigned }) {
        ensure(signer && algorithm === SignatureAlgorithm.ES256 &&
          JSON.stringify(point(key.jwk)) === JSON.stringify(signer.publicKey));
        return new Uint8Array(await crypto.subtle.sign(es, signer.key, new Uint8Array(toBeSigned)));
      },
      async verify({ key, algorithm, toBeVerified, signature }) {
        ensure(algorithm === SignatureAlgorithm.ES256 && signature.length === 64 && !key.d && !key.k);
        return crypto.subtle.verify(es, await verificationKey(key.jwk), new Uint8Array(signature), new Uint8Array(toBeVerified));
      },
    } },
    x509: {
      async verifyCertificateChain({ trustedCertificates, x5chain }) {
        ensure(x5chain.length === 1 && trustedCertificates.length === 1);
        pinned(trustedCertificates[0]);
        return { chain: [pinned(x5chain[0]).der] };
      },
      async getPublicKey({ certificate, algorithm }) {
        ensure(algorithm === SignatureAlgorithm.ES256);
        return CoseKey.fromJwk(pinned(certificate).key);
      },
      getSubjectNameField({ certificate, field }) {
        const { subject } = pinned(certificate).cert;
        return field === "C" && subject.countryName ? [subject.countryName] : [];
      },
      getCertificateData({ certificate }) {
        const { cert, pin } = pinned(certificate);
        return { issuerName: cert.issuer.rfc4514, subjectName: cert.subject.rfc4514, thumbprint: pin,
          notBefore: cert.notBefore, notAfter: cert.notAfter, serialNumber: cert.serialNumber, pem: cert.pem };
      },
    },
  };
}
