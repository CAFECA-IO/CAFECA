// Info: (20261229 - Luphia) 獨立參考查驗器。只使用 Node.js、cborg 和 jose，不匯入網站、CAFECA 證明或 OWF mdoc 程式。
import { X509Certificate, createPublicKey, createHash, verify, randomBytes } from "node:crypto";
import { inflateSync } from "node:zlib";
import { decode, encode, Tagged } from "cborg";
import { CompactEncrypt, compactDecrypt, jwtVerify } from "jose";

const docType = "io.cafeca.proof.1", factNs = "io.cafeca.fact.1", requestNs = "io.cafeca.request.1";
const purposes = new Map([["age_over_18", "活動入場"], ["verified_name", "核對領件人"]]);
const hash = data => createHash("sha256").update(data).digest("hex");
const b64 = data => Buffer.from(data).toString("base64url");
const tagged = bytes => new Tagged(24, bytes);

function check(condition) {
  if (!condition) throw new Error("PROOF_NOT_VERIFIED");
}
function bytes(str, max = 4096) {
  check(typeof str === "string" && str.length <= max && str.length > 0);
  const result = Buffer.from(str, "base64url");
  check(b64(result) === str);
  return result;
}
function cbor(data) {
  check(data instanceof Uint8Array && data.length <= 4096);
  return decode(data, { useMaps: true, rejectDuplicateMapKeys: true, allowIndefinite: false,
    strict: true, allowUndefined: false, tags: Tagged.preserve(0, 24) });
}
function untag(value) {
  check(value instanceof Tagged && value.tag === 24);
  return cbor(value.value);
}
function map(value, ...labels) {
  check(value instanceof Map && value.size === labels.length && labels.every(k => value.has(k)));
  return value;
}
function array(value, length) {
  check(Array.isArray(value) && value.length === length);
  return value;
}
function jwk(value) {
  const k = map(value, 1, -1, -2, -3);
  check(k.get(1) === 2 && k.get(-1) === 1);
  for (const n of [-2, -3]) check(k.get(n) instanceof Uint8Array && k.get(n).length === 32);
  return { kty: "EC", crv: "P-256", x: b64(k.get(-2)), y: b64(k.get(-3)) };
}
function verifyCose(key, header, payload, signature) {
  check(signature instanceof Uint8Array && signature.length === 64);
  check(verify("sha256", encode(["Signature1", header, new Uint8Array(), payload]),
    { key, dsaEncoding: "ieee-p1363" }, signature));
}
function time(tag) {
  check(tag instanceof Tagged && tag.tag === 0 && typeof tag.value === "string");
  return Date.parse(tag.value);
}

async function root(bulletin, pin, now) {
  check(bulletin.format === "cafeca-status-1" && bulletin.token.length <= 48000);
  const der = bytes(bulletin.certificate);
  check(hash(der) === pin);
  const cert = new X509Certificate(der);
  const organization = cert.subject.split("\n").find(s => s.startsWith("OU="));
  check(cert.raw.equals(der) && cert.verify(cert.publicKey) && cert.publicKey.asymmetricKeyDetails?.namedCurve === "prime256v1");
  check(organization === "OU=CAFECA SAMPLE" || organization === "OU=CAFECA DIRECT");
  check(cert.validFromDate.getTime() <= now && now < cert.validToDate.getTime());
  const uri = "https://status.invalid/" + pin;
  const { payload, protectedHeader } = await jwtVerify(bulletin.token, cert.publicKey, {
    subject: uri, algorithms: ["ES256"], typ: "statuslist+jwt", currentDate: new Date(now),
  });
  check(protectedHeader.x5c?.length === 1 && protectedHeader.x5c[0] === der.toString("base64"));
  const { iat, exp, status_list: list } = payload;
  check(Number.isSafeInteger(iat) && Number.isSafeInteger(exp) && iat * 1000 <= now && now < exp * 1000 &&
    exp - iat <= 86400 && iat * 1000 >= cert.validFromDate.getTime() && exp * 1000 <= cert.validToDate.getTime());
  check(list.bits === 1);
  const bits = inflateSync(bytes(list.lst, 48000), { maxOutputLength: 16384 });
  check(bits.length === 16384);
  return { uri, pin, cert, bits, issued: iat * 1000, expires: exp * 1000, sample: organization === "OU=CAFECA SAMPLE" };
}

function verifyDocument(raw, transcript, digest, fact, anchor, now) {
  const response = map(cbor(raw), "version", "status", "documents");
  check(response.get("version") === "1.0" && response.get("status") === 0);
  const doc = map(array(response.get("documents"), 1)[0], "docType", "deviceSigned", "issuerSigned");
  check(doc.get("docType") === docType);
  const issuer = map(doc.get("issuerSigned"), "issuerAuth", "nameSpaces");
  const [protectedBytes, extra, payload, signature] = array(issuer.get("issuerAuth"), 4);
  const headers = map(cbor(protectedBytes), 1, 34);
  const [algorithm, thumb] = array(headers.get(34), 2);
  check(headers.get(1) === -7 && algorithm === -16 && Buffer.from(thumb).toString("hex") === anchor.pin);
  check(anchor.cert.raw.equals(map(extra, 33).get(33)));
  verifyCose(anchor.cert.publicKey, protectedBytes, payload, signature);
  const mso = map(untag(cbor(payload)), "version", "digestAlgorithm", "valueDigests", "deviceKeyInfo",
    "docType", "validityInfo", "status");
  check(mso.get("docType") === docType && mso.get("version") === "1.0" && mso.get("digestAlgorithm") === "SHA-256");
  const validity = map(mso.get("validityInfo"), "signed", "validFrom", "validUntil");
  const signed = time(validity.get("signed")), until = time(validity.get("validUntil"));
  check(signed === time(validity.get("validFrom")) && signed % 86400000 === 0 && signed <= anchor.issued && now < until &&
    signed >= anchor.cert.validFromDate.getTime() && until <= Math.min(signed + 604800000, anchor.cert.validToDate.getTime()));
  const status = map(map(mso.get("status"), "status_list").get("status_list"), "uri", "idx");
  const index = status.get("idx");
  check(status.get("uri") === anchor.uri && Number.isInteger(index) && index >= 0 && index < 131072 &&
    (anchor.bits[index >> 3] & (1 << (index % 8))) === 0);
  const [entry] = array(map(issuer.get("nameSpaces"), factNs).get(factNs), 1);
  const item = map(untag(entry), "digestID", "random", "elementIdentifier", "elementValue");
  const id = item.get("digestID");
  const itemHash = map(map(mso.get("valueDigests"), factNs).get(factNs), id).get(id);
  check(Number.isSafeInteger(id) && id >= 0 && hash(encode(entry)) === Buffer.from(itemHash).toString("hex"));
  check(item.get("elementIdentifier") === fact && item.get("random") instanceof Uint8Array && item.get("random").length === 32);
  const value = item.get("elementValue");
  check(fact === "age_over_18" ? value === true : typeof value === "string" && value.length <= 60 &&
    value.trim() === value && value.normalize("NFC") === value && /^[\p{L}][\p{L}\p{M} .’'·・-]*$/u.test(value));
  const keyInfo = map(mso.get("deviceKeyInfo"), "deviceKey", "keyAuthorizations");
  const elements = map(keyInfo.get("keyAuthorizations"), "dataElements").get("dataElements");
  check(array(map(elements, requestNs).get(requestNs), 1)[0] === "request_digest");
  const devicePub = createPublicKey({ key: jwk(keyInfo.get("deviceKey")), format: "jwk" });
  const device = map(doc.get("deviceSigned"), "deviceAuth", "nameSpaces");
  const names = device.get("nameSpaces");
  check(map(map(untag(names), requestNs).get(requestNs), "request_digest").get("request_digest") === digest);
  const [h, u, p, sig] = array(map(device.get("deviceAuth"), "deviceSignature").get("deviceSignature"), 4);
  map(u);
  check(map(cbor(h), 1).get(1) === -7 && p === null);
  const authentication = encode(tagged(encode(["DeviceAuthentication", transcript, docType, names])));
  verifyCose(devicePub, h, authentication, sig);
  return { fact, value, issuerFingerprint: anchor.pin, statusAt: anchor.issued, expires: until, sample: anchor.sample };
}

export async function independentReader({ hello, fact, pinnedFingerprint, bulletin }) {
  const time0 = Date.now(), elapsed0 = performance.now();
  check(purposes.has(fact) && hello.startsWith("CFE1."));
  const anchor = await root(bulletin, pinnedFingerprint, time0);
  const body = JSON.parse(bytes(hello.slice(5), 500).toString("utf8"));
  check(Object.keys(body).length === 3 && Number.isSafeInteger(body.issued) && body.issued <= time0 + 15000 &&
    body.expires === body.issued + 90000 && body.expires > time0);
  const engagement = bytes(body.device, 300);
  const deviceInfo = map(cbor(engagement), 0, 1);
  const [suite, point] = array(deviceInfo.get(1), 2);
  check(deviceInfo.get(0) === "1.0" && suite === 1);
  const recipient = jwk(untag(point));
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const { x, y } = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const reader = { kty: "EC", crv: "P-256", x, y };
  const publicKey = encode(new Map([[1, 2], [-1, 1], [-2, bytes(x)], [-3, bytes(y)]]));
  const transcript = [tagged(engagement), tagged(publicKey), null];
  const req = JSON.stringify({ hello: hash(hello), nonce: b64(randomBytes(32)), reader, fact,
    purpose: purposes.get(fact), retain: false, issued: time0, expires: time0 + 90000 });
  const request = "CFR1." + await new CompactEncrypt(Buffer.from(req))
    .setProtectedHeader({ alg: "ECDH-ES", enc: "A256GCM", typ: "cafeca-request+json" }).encrypt(recipient);
  const digest = hash(request);
  let used = false;
  return { request, code: (digest.slice(0, 4) + " " + digest.slice(4, 8)).toUpperCase(), async verify(answer) {
    check(!used);
    used = true;
    check(answer.startsWith("CFP1.") && answer.length <= 5000);
    const { plaintext, protectedHeader } = await compactDecrypt(answer.slice(5), pair.privateKey, {
      keyManagementAlgorithms: ["ECDH-ES"], contentEncryptionAlgorithms: ["A256GCM"],
    });
    check(protectedHeader.typ === "cafeca-mdoc+cbor" && Object.keys(protectedHeader).length === 4);
    const now = Date.now(), delta = performance.now() - elapsed0;
    check(now >= time0 - 1000 && now + 2000 >= time0 + delta && now < Math.min(body.expires, time0 + 90000, anchor.expires)
      && delta < 90000);
    return verifyDocument(plaintext, transcript, digest, fact, anchor, now);
  } };
}
