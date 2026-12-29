import {
  CoseKey, DeviceEngagement, DeviceResponse, DeviceSignedBuilder, Document, EDeviceKey, EReaderKey,
  Security, SessionTranscript, SignatureAlgorithm, Verifier,
} from "@owf/mdoc";
import { CompactEncrypt, compactDecrypt, decodeProtectedHeader } from "jose";
import {
  DOC, INTENT, WINDOW_MS, type Fact, type PublicPoint, dec, enc, ensure, exact, fingerprint, isFact,
  parseJSON, point, publicPoint, random, signingKey, subjects, text, utf8,
} from "./profile";
import { type Anchor, context, sourceFor } from "./trust";
import { type DocumentSlot, inspectDocument, options, verifySlot } from "./credential";
import { inspectEngagement, inspectResponse } from "./wire";

export const HELLO = "CFE1.";
export const REQUEST = "CFR1.";
export const RESPONSE = "CFP1.";
const challengeType = "cafeca-request+json";
const answerType = "cafeca-mdoc+cbor";
const skew = 15_000;

export type Credentials = { slot: DocumentSlot; jwk: JsonWebKey };
export type TrustLookup = (pin: string) => Promise<Anchor | undefined>;
export type Time = { now(): number; elapsed(): number };
const realTime = { now: () => Date.now(), elapsed: () => performance.now() };

async function ephemeral() {
  const { privateKey, publicKey } = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  return { privateKey, pub: point(await crypto.subtle.exportKey("jwk", publicKey)) };
}
function engagement(key: PublicPoint) {
  return DeviceEngagement.create({ version: "1.0", security: Security.create({
    cipherSuiteIdentifier: 1, eDeviceKey: EDeviceKey.fromJwk(key),
  }) });
}
function transcript(device: PublicPoint, reader: PublicPoint) {
  return SessionTranscript.forQrHandover({
    deviceEngagement: engagement(device), eReaderKey: EReaderKey.fromJwk(reader),
  });
}

async function encrypt(type: string, key: PublicPoint, bytes: Uint8Array) {
  return new CompactEncrypt(bytes).setProtectedHeader({
    alg: "ECDH-ES", enc: "A256GCM", typ: type,
  }).encrypt(key);
}

async function decrypt(prefix: string, typ: string, key: CryptoKey, payload: string) {
  ensure(payload.startsWith(prefix) && payload.length <= (prefix === REQUEST ? 1600 : 5000));
  const jwe = payload.slice(prefix.length);
  const header = decodeProtectedHeader(jwe);
  exact(header, "alg enc typ epk");
  ensure(header.typ === typ && header.alg === "ECDH-ES" && header.enc === "A256GCM");
  publicPoint(header.epk);
  return (await compactDecrypt(jwe, key, {
    keyManagementAlgorithms: ["ECDH-ES"], contentEncryptionAlgorithms: ["A256GCM"],
  })).plaintext;
}

// Info: (20261229 - Luphia) 一次性會話只存在記憶體。進入非同步驗證前就取走該步驟，失敗或取消均須重新開始。
function lifetime(clock: Time) {
  const started = clock.now(), startTick = clock.elapsed();
  let end = started + WINDOW_MS, cancelled = false;
  let step = 0;
  function check() {
    ensure(!cancelled, "used");
    const now = clock.now(), delta = clock.elapsed() - startTick;
    ensure(delta >= 0 && now >= started - 1000 && now + 2000 >= started + delta, "clock");
    ensure(now < end && started + delta < end, "expired");
    return now;
  }
  function enter(n: number) {
    ensure(step === n, "used");
    step++;
    return check();
  }
  function limit(issued: unknown, expires: unknown) {
    ensure(typeof issued === "number" && Number.isSafeInteger(issued) && typeof expires === "number" &&
      Number.isSafeInteger(expires) && expires === issued + WINDOW_MS);
    ensure(issued <= check() + skew, "clock");
    end = Math.min(end, expires);
    check();
  }
  return { check, enter, limit, expires: () => end, started, cancel: () => { cancelled = true; } };
}
function confirmCode(digest: string) {
  return (digest.slice(0, 4) + " " + digest.slice(4, 8)).toUpperCase();
}

export async function beginShowing(fact: Fact, clock: Time = realTime) {
  ensure(isFact(fact));
  const { pub, privateKey } = await ephemeral();
  const session = lifetime(clock);
  const hello = HELLO + enc(utf8(JSON.stringify({
    device: enc(engagement(pub).encode()), issued: session.started, expires: session.expires(),
  })));
  return Object.freeze({
    hello, fact, cancel: session.cancel, expires: session.expires(),
    async receive(request: string) {
      session.enter(0);
      const bytes = await decrypt(REQUEST, challengeType, privateKey, request);
      const body = parseJSON(text(bytes), 900);
      exact(body, "hello nonce reader fact purpose retain issued expires");
      const reader = publicPoint(body.reader);
      ensure(dec(body.nonce, 43).length === 32 && body.hello === await fingerprint(hello), "mismatch");
      ensure(body.fact === fact && body.retain === false && body.purpose === subjects[fact].purpose, "scope");
      session.limit(body.issued, body.expires);
      const digest = await fingerprint(request);
      const code = confirmCode(digest);
      return Object.freeze({
        fact, code, expires: session.expires(), cancel: session.cancel,
        async preview(credential: Credentials, anchor: Anchor | undefined) {
          const now = session.enter(1);
          const { slot, jwk } = structuredClone(credential);
          ensure(slot.fact === fact && jwk.x === slot.key.x && jwk.y === slot.key.y, "mismatch");
          const { value, validUntil, src, doc } = await verifySlot(slot, anchor, now);
          session.check();
          return Object.freeze({
            value, validUntil, fact, issuer: src.name, pin: src.pin, sample: src.sample, asOf: src.issued,
            code, expires: session.expires(), cancel: session.cancel,
            async release(confirmed: boolean, consume: (id: string) => Promise<void>) {
              session.enter(2);
              ensure(confirmed, "scope");
              const key = await signingKey(jwk);
              const builder = new DeviceSignedBuilder(DOC, context(src, { key, publicKey: slot.key }));
              const deviceSigned = await builder.addDeviceNamespace(INTENT, { request_digest: digest }).sign({
                signingKey: CoseKey.fromJwk(slot.key), algorithm: SignatureAlgorithm.ES256,
                sessionTranscript: transcript(pub, reader),
              });
              const response = DeviceResponse.createSimple({ documents: [
                Document.create({ docType: DOC, issuerSigned: doc, deviceSigned }),
              ] });
              const encrypted = RESPONSE + await encrypt(answerType, reader, response.encode());
              ensure(session.check() < Math.min(validUntil, src.expires), "expired");
              await consume(slot.id);
              session.check();
              return encrypted;
            },
          });
        },
      });
    },
  });
}

// Info: (20261229 - Luphia) 查驗人保留自己的原請求、裝置金鑰與信任選擇。回應無權指定信任來源或下載路徑。
export async function beginChecking(hello: string, fact: Fact, lookup: TrustLookup, clock: Time = realTime) {
  ensure(isFact(fact) && hello.startsWith(HELLO));
  const session = lifetime(clock);
  const body = parseJSON(text(dec(hello.slice(HELLO.length), 500)));
  exact(body, "device issued expires");
  session.limit(body.issued, body.expires);
  const bytes = dec(body.device, 300);
  inspectEngagement(bytes);
  const device = DeviceEngagement.decode(bytes);
  const devicePoint = point(device.security.eDeviceKey.jwk);
  ensure(body.device === enc(engagement(devicePoint).encode()));
  const { pub, privateKey } = await ephemeral();
  const request = REQUEST + await encrypt(challengeType, devicePoint, utf8(JSON.stringify({
    hello: await fingerprint(hello), nonce: enc(random()), reader: pub, fact,
    purpose: subjects[fact].purpose, retain: false, issued: session.started, expires: session.started + WINDOW_MS,
  })));
  const digest = await fingerprint(request);
  session.check();
  return Object.freeze({
    request, fact, code: confirmCode(digest), expires: session.expires(), cancel: session.cancel,
    async verify(payload: string) {
      const now = session.enter(0);
      const bytes = await decrypt(RESPONSE, answerType, privateKey, payload);
      inspectResponse(bytes);
      const response = DeviceResponse.decode(bytes);
      ensure(response.version === "1.0" && response.status === 0 && response.documents?.length === 1 && !response.documentErrors);
      const [doc] = response.documents;
      ensure(doc.docType === DOC && !doc.errors);
      const { deviceAuth, deviceNamespaces } = doc.deviceSigned;
      ensure(deviceAuth.deviceSignature?.algorithm === SignatureAlgorithm.ES256 && !deviceAuth.deviceMac);
      const items = deviceNamespaces.getDeviceNamespace(INTENT)?.deviceSignedItems;
      ensure(deviceNamespaces.deviceNamespaces.size === 1 && items?.size === 1 && items.get("request_digest") === digest, "mismatch");
      const pin = await fingerprint(doc.issuerSigned.issuerAuth.certificate);
      const source = await sourceFor(await lookup(pin), fact, now);
      ensure(pin === source.pin, "unknown");
      const { value, validUntil } = inspectDocument(doc.issuerSigned, source, fact, now);
      const result = await Verifier.verifyDeviceResponse({
        deviceResponse: response, sessionTranscript: transcript(devicePoint, pub), ...options(source, now),
      }, context(source));
      ensure(result.documents.length === 1);
      const checkedAt = session.check();
      ensure(checkedAt < Math.min(validUntil, source.expires), "expired");
      return Object.freeze({ value, fact, sample: source.sample, issuer: source.name, pin,
        asOf: source.issued, statusUntil: source.expires, validUntil, checkedAt });
    },
  });
}

export type Showing = Awaited<ReturnType<typeof beginShowing>>;
export type Challenge = Awaited<ReturnType<Showing["receive"]>>;
export type Preview = Awaited<ReturnType<Challenge["preview"]>>;
export type Checking = Awaited<ReturnType<typeof beginChecking>>;
export type Verdict = Awaited<ReturnType<Checking["verify"]>>;
