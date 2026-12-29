import { decode, Tagged } from "cborg";
import { DOC, FIELD, INTENT, ensure } from "./profile";

// Info: (20261229 - Luphia) 在一般 mdoc 解碼器之前逐層限定可揭露的結構，拒絕重複鍵、額外未簽欄位與不屬於本格式的 CBOR 標記。
function unpack(data: unknown): unknown {
  ensure(data instanceof Uint8Array && data.length > 0 && data.length <= 4096);
  return decode(data, { useMaps: true, strict: true, rejectDuplicateMapKeys: true, allowIndefinite: false,
    allowUndefined: false, allowNaN: false, allowInfinity: false, tags: Tagged.preserve(0, 24) });
}
function tagged(data: unknown): unknown {
  ensure(data instanceof Tagged && data.tag === 24);
  return unpack(data.value);
}
function fields(data: unknown, ...keys: (string | number)[]): Map<unknown, unknown> {
  ensure(data instanceof Map && data.size === keys.length && keys.every(k => data.has(k)), "scope");
  return data;
}
function tuple(data: unknown, length: number): unknown[] {
  ensure(Array.isArray(data) && data.length === length, "scope");
  return data;
}
function coordinates(data: unknown) {
  const key = fields(data, 1, -1, -2, -3);
  ensure(key.get(1) === 2 && key.get(-1) === 1);
  for (const k of [-2, -3]) {
    const bytes = key.get(k);
    ensure(bytes instanceof Uint8Array && bytes.length === 32);
  }
}
export function inspectEngagement(bytes: Uint8Array) {
  const engagement = fields(unpack(bytes), 0, 1);
  const [suite, device] = tuple(engagement.get(1), 2);
  ensure(suite === 1 && engagement.get(0) === "1.0");
  coordinates(tagged(device));
}
function strictIssuer(input: unknown) {
  const issuer = fields(input, "nameSpaces", "issuerAuth");
  const [header, unprotected, raw, signature] = tuple(issuer.get("issuerAuth"), 4);
  ensure(signature instanceof Uint8Array && signature.length === 64);
  const protectedHeaders = fields(unpack(header), 1, 34);
  ensure(protectedHeaders.get(1) === -7 && tuple(protectedHeaders.get(34), 2)[0] === -16);
  ensure(fields(unprotected, 33).get(33) instanceof Uint8Array);
  const mso = fields(tagged(unpack(raw)), "version", "digestAlgorithm", "valueDigests", "deviceKeyInfo", "docType", "validityInfo", "status");
  ensure(mso.get("version") === "1.0" && mso.get("docType") === DOC && mso.get("digestAlgorithm") === "SHA-256");
  const info = fields(mso.get("deviceKeyInfo"), "deviceKey", "keyAuthorizations");
  coordinates(info.get("deviceKey"));
  const scopes = fields(info.get("keyAuthorizations"), "dataElements");
  ensure(tuple(fields(scopes.get("dataElements"), INTENT).get(INTENT), 1)[0] === "request_digest");
  fields(fields(mso.get("status"), "status_list").get("status_list"), "uri", "idx");
  const times = fields(mso.get("validityInfo"), "signed", "validFrom", "validUntil");
  for (const time of times.values()) ensure(time instanceof Tagged && time.tag === 0 && typeof time.value === "string");
  const items = fields(issuer.get("nameSpaces"), FIELD);
  const [item] = tuple(items.get(FIELD), 1);
  const element = fields(tagged(item), "digestID", "random", "elementIdentifier", "elementValue");
  const salt = element.get("random"), id = element.get("digestID");
  ensure(salt instanceof Uint8Array && salt.length === 32 && typeof id === "number" && Number.isSafeInteger(id) && id >= 0);
  fields(fields(mso.get("valueDigests"), FIELD).get(FIELD), id);
}
export function inspectCredential(bytes: Uint8Array) {
  strictIssuer(unpack(bytes));
}
export function inspectResponse(bytes: Uint8Array) {
  const response = fields(unpack(bytes), "version", "documents", "status");
  const document = fields(tuple(response.get("documents"), 1)[0], "docType", "issuerSigned", "deviceSigned");
  strictIssuer(document.get("issuerSigned"));
  const signed = fields(document.get("deviceSigned"), "nameSpaces", "deviceAuth");
  const [header, unprotected, payload, signature] = tuple(fields(signed.get("deviceAuth"), "deviceSignature").get("deviceSignature"), 4);
  fields(unprotected);
  ensure(payload === null && signature instanceof Uint8Array && signature.length === 64 && fields(unpack(header), 1).get(1) === -7);
  fields(fields(tagged(signed.get("nameSpaces")), INTENT).get(INTENT), "request_digest");
}
