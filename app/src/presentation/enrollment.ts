import { CompactEncrypt, CompactSign, compactDecrypt, compactVerify, decodeProtectedHeader } from "jose";
import { DAY, MAX_BUNDLE, type Fact, type PublicPoint, dec, enc, ensure, exact, isFact, localSigner, parseJSON, point, publicPoint,
  random, signingKey, text, utf8, verificationKey } from "./profile";

export type Application = { format: "cafeca-enroll-1"; proofs: string[] };
export type Grant = { format: "cafeca-grant-1"; ticket: string; documents: string[] };

export async function applyForProof(pin: string, fact: Fact, count: number, now = Date.now()) {
  ensure(/^[a-f0-9]{64}$/.test(pin) && isFact(fact) && Number.isInteger(count) && count > 0 && count <= 8);
  const ticket = enc(random());
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const receiver = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const recipient = point(receiver);
  const keys = await Promise.all(Array.from({ length: count }, () => localSigner()));
  const proofs = await Promise.all(keys.map(async ({ jwk, publicKey }, i) =>
    new CompactSign(utf8(JSON.stringify({ pin, ticket, fact, count, i, created: now, recipient })))
      .setProtectedHeader({ typ: "cafeca-enroll+jwt", alg: "ES256", jwk: publicKey })
      .sign(await signingKey(jwk))));
  const application: Application = { format: "cafeca-enroll-1", proofs };
  return { application, ticket, fact, pin, keys, receiver };
}

export async function validateApplication(raw: unknown, pin: string, now: number) {
  exact(raw, "format proofs");
  ensure(raw.format === "cafeca-enroll-1" && Array.isArray(raw.proofs) && raw.proofs.length > 0 && raw.proofs.length <= 8);
  const proofs: unknown[] = raw.proofs;
  const keys = await Promise.all(proofs.map(async (proof, i) => {
    ensure(typeof proof === "string" && proof.length < 1600);
    const header = decodeProtectedHeader(proof);
    exact(header, "typ alg jwk");
    ensure(header.typ === "cafeca-enroll+jwt" && header.alg === "ES256");
    const publicKey = publicPoint(header.jwk);
    const result = await compactVerify(proof, await verificationKey(publicKey), { algorithms: ["ES256"] });
    const payload = parseJSON(text(result.payload));
    exact(payload, "pin ticket fact count i created recipient");
    const { fact, ticket, created } = payload;
    ensure(isFact(fact) && typeof ticket === "string" && dec(ticket, 43).length === 32 && payload.pin === pin);
    ensure(payload.count === proofs.length && payload.i === i && typeof created === "number" && Number.isSafeInteger(created));
    ensure(created <= now && now < created + DAY, "expired");
    return { fact, ticket, publicKey, recipient: publicPoint(payload.recipient) };
  }));
  const { ticket, fact, recipient } = keys[0];
  ensure(keys.every(k => k.ticket === ticket && k.fact === fact && k.recipient.x === recipient.x && k.recipient.y === recipient.y));
  const points = keys.map(k => point(k.publicKey));
  ensure(new Set([...points, recipient].map(p => p.x)).size === points.length + 1);
  return { ticket, fact, points, recipient };
}

// Info: (20261229 - Luphia) 簽發檔只交給原申請裝置。額外的收件金鑰不會加入給查驗人的 mdoc。
export async function sealGrant(grant: Grant, recipient: PublicPoint) {
  const envelope = await new CompactEncrypt(utf8(JSON.stringify(grant)))
    .setProtectedHeader({ alg: "ECDH-ES", enc: "A256GCM", typ: "cafeca-grant+json" }).encrypt(recipient);
  return { format: "cafeca-encrypted-1", envelope };
}

export async function openGrant(input: unknown, receiver: JsonWebKey) {
  exact(input, "format envelope");
  const { envelope } = input;
  ensure(input.format === "cafeca-encrypted-1" && typeof envelope === "string" && envelope.length < MAX_BUNDLE);
  const header = decodeProtectedHeader(envelope);
  exact(header, "typ alg enc epk");
  ensure(header.typ === "cafeca-grant+json" && header.alg === "ECDH-ES" && header.enc === "A256GCM");
  publicPoint(header.epk);
  const key = await crypto.subtle.importKey("jwk", receiver, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const result = await compactDecrypt(envelope, key, { keyManagementAlgorithms: ["ECDH-ES"], contentEncryptionAlgorithms: ["A256GCM"] });
  try {
    return parseJSON(text(result.plaintext));
  } finally {
    result.plaintext.fill(0);
  }
}
