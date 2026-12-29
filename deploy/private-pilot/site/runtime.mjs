// deploy/private-pilot/runtime.mjs
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

// app/sdk/acceptance.ts
import { createHash as createHash2 } from "node:crypto";

// app/node_modules/jose/dist/webapi/lib/buffer_utils.js
var encoder = new TextEncoder();
var decoder = new TextDecoder();
var strictDecoder = new TextDecoder("utf-8", { fatal: true });
var UINT32_RANGE = 2 ** 32;
function concat(...buffers) {
  const size = buffers.reduce((acc, { length }) => acc + length, 0), buf = new Uint8Array(size);
  let i = 0;
  for (const buffer of buffers)
    buf.set(buffer, i), i += buffer.length;
  return buf;
}
var NON_ASCII = /[^\x00-\x7f]/;
function encode(string) {
  if (typeof string == "string" && string.length >= 128) {
    if (NON_ASCII.test(string))
      throw new TypeError("non-ASCII string encountered in encode()");
    return encoder.encode(string);
  }
  const bytes = new Uint8Array(string.length);
  for (let i = 0; i < string.length; i++) {
    const code = string.charCodeAt(i);
    if (code > 127)
      throw new TypeError("non-ASCII string encountered in encode()");
    bytes[i] = code;
  }
  return bytes;
}
function encodeBase64(input, url = false) {
  if (Uint8Array.prototype.toBase64)
    return input.toBase64({ alphabet: url ? "base64url" : "base64", omitPadding: url });
  const CHUNK_SIZE = 32768, arr = [];
  for (let i = 0; i < input.length; i += CHUNK_SIZE)
    arr.push(String.fromCharCode.apply(null, input.subarray(i, i + CHUNK_SIZE)));
  const encoded = btoa(arr.join(""));
  return url ? encoded.replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_") : encoded;
}
function decodeBase64(encoded, url = false) {
  if (Uint8Array.fromBase64)
    return Uint8Array.fromBase64(encoded, { alphabet: url ? "base64url" : "base64" });
  if (url) {
    if (encoded.includes("+") || encoded.includes("/"))
      throw new TypeError("Invalid base64url");
    encoded = encoded.replace(/-/g, "+").replace(/_/g, "/");
  }
  const binary = atob(encoded), bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++)
    bytes[i] = binary.charCodeAt(i);
  return bytes;
}
async function digest(algorithm, data) {
  return new Uint8Array(await crypto.subtle.digest(algorithm, data));
}

// app/node_modules/jose/dist/webapi/util/errors.js
var JOSEError = class extends Error {
  static code = "ERR_JOSE_GENERIC";
  code = "ERR_JOSE_GENERIC";
  constructor(message2, options) {
    super(message2, options), this.name = this.constructor.name, Error.captureStackTrace?.(this, this.constructor);
  }
};
var JWTClaimValidationFailed = class extends JOSEError {
  static code = "ERR_JWT_CLAIM_VALIDATION_FAILED";
  code = "ERR_JWT_CLAIM_VALIDATION_FAILED";
  claim;
  reason;
  payload;
  constructor(message2, payload, claim = "unspecified", reason = "unspecified") {
    super(message2, { cause: { claim, reason, payload } }), this.claim = claim, this.reason = reason, this.payload = payload;
  }
};
var JWTExpired = class extends JOSEError {
  static code = "ERR_JWT_EXPIRED";
  code = "ERR_JWT_EXPIRED";
  claim;
  reason;
  payload;
  constructor(message2, payload, claim = "unspecified", reason = "unspecified") {
    super(message2, { cause: { claim, reason, payload } }), this.claim = claim, this.reason = reason, this.payload = payload;
  }
};
var JOSEAlgNotAllowed = class extends JOSEError {
  static code = "ERR_JOSE_ALG_NOT_ALLOWED";
  code = "ERR_JOSE_ALG_NOT_ALLOWED";
};
var JOSENotSupported = class extends JOSEError {
  static code = "ERR_JOSE_NOT_SUPPORTED";
  code = "ERR_JOSE_NOT_SUPPORTED";
};
var JWSInvalid = class extends JOSEError {
  static code = "ERR_JWS_INVALID";
  code = "ERR_JWS_INVALID";
};
var JWTInvalid = class extends JOSEError {
  static code = "ERR_JWT_INVALID";
  code = "ERR_JWT_INVALID";
};
var JWKInvalid = class extends JOSEError {
  static code = "ERR_JWK_INVALID";
  code = "ERR_JWK_INVALID";
};
var JWKSInvalid = class extends JOSEError {
  static code = "ERR_JWKS_INVALID";
  code = "ERR_JWKS_INVALID";
};
var JWKSNoMatchingKey = class extends JOSEError {
  static code = "ERR_JWKS_NO_MATCHING_KEY";
  code = "ERR_JWKS_NO_MATCHING_KEY";
  constructor(message2 = "no applicable key found in the JSON Web Key Set", options) {
    super(message2, options);
  }
};
var JWKSMultipleMatchingKeys = class extends JOSEError {
  [Symbol.asyncIterator] = async function* () {
  };
  static code = "ERR_JWKS_MULTIPLE_MATCHING_KEYS";
  code = "ERR_JWKS_MULTIPLE_MATCHING_KEYS";
  constructor(message2 = "multiple matching keys found in the JSON Web Key Set", options) {
    super(message2, options);
  }
};
var JWSSignatureVerificationFailed = class extends JOSEError {
  static code = "ERR_JWS_SIGNATURE_VERIFICATION_FAILED";
  code = "ERR_JWS_SIGNATURE_VERIFICATION_FAILED";
  constructor(message2 = "signature verification failed", options) {
    super(message2, options);
  }
};

// app/node_modules/jose/dist/webapi/util/base64url.js
var invalid = "The input to be decoded is not correctly encoded.";
function decode(input) {
  try {
    return decodeBase64(typeof input == "string" ? input : decoder.decode(input), true);
  } catch (cause) {
    throw new TypeError(invalid, { cause });
  }
}
function encode2(input) {
  return encodeBase64(typeof input == "string" ? encoder.encode(input) : input, true);
}

// app/node_modules/jose/dist/webapi/lib/validate.js
function isObject(input) {
  if (typeof input != "object" || input === null || Object.prototype.toString.call(input) !== "[object Object]")
    return false;
  const prototype = Object.getPrototypeOf(input);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}
function isJwkSet(input) {
  return isObject(input) && Array.isArray(input.keys) && Array.from(input.keys).every(isObject);
}
function isDisjoint(...headers) {
  const parameters = /* @__PURE__ */ new Set();
  for (const header2 of headers)
    if (header2)
      for (const parameter of Object.keys(header2)) {
        if (parameters.has(parameter))
          return false;
        parameters.add(parameter);
      }
  return true;
}
function decodeBase64url(value, label, ErrorClass) {
  try {
    return decode(value);
  } catch (cause) {
    throw new ErrorClass(`Failed to base64url decode the ${label}`, { cause });
  }
}
function encodeAsciiMember(value, label, ErrorClass) {
  try {
    return encode(value);
  } catch (cause) {
    throw new ErrorClass(`The ${label} is not a valid base64url string`, { cause });
  }
}
function parseJoseHeader(encodedProtectedHeader, ErrorClass, message2) {
  let parsed;
  try {
    parsed = JSON.parse(strictDecoder.decode(decode(encodedProtectedHeader)));
  } catch (cause) {
    throw new ErrorClass(message2, { cause });
  }
  if (!isObject(parsed))
    throw new ErrorClass(message2);
  return parsed;
}
var JWS_RECOGNIZED = { __proto__: null, b64: true };
function validateAlgorithms(option, algorithms) {
  if (algorithms !== void 0 && (!Array.isArray(algorithms) || algorithms.some((s) => typeof s != "string")))
    throw new TypeError(`"${option}" option must be an array of strings`);
  return algorithms === void 0 ? void 0 : new Set(algorithms);
}
function validateCrit(Err, recognizedDefault, recognizedOption, protectedHeader, joseHeader) {
  if (joseHeader.crit !== void 0 && protectedHeader?.crit === void 0)
    throw new Err('"crit" (Critical) Header Parameter MUST be integrity protected');
  if (!protectedHeader || protectedHeader.crit === void 0)
    return [];
  if (!Array.isArray(protectedHeader.crit) || protectedHeader.crit.length === 0 || protectedHeader.crit.some((input) => typeof input != "string" || input.length === 0))
    throw new Err('"crit" (Critical) Header Parameter MUST be an array of non-empty strings when present');
  const recognized = recognizedOption === void 0 ? recognizedDefault : { __proto__: null, ...recognizedOption, ...recognizedDefault };
  for (const parameter of protectedHeader.crit) {
    if (!(parameter in recognized))
      throw new JOSENotSupported(`Extension Header Parameter "${parameter}" is not recognized`);
    if (!Object.hasOwn(joseHeader, parameter) || joseHeader[parameter] === void 0)
      throw new Err(`Extension Header Parameter "${parameter}" is missing`);
    if (recognized[parameter] && (!Object.hasOwn(protectedHeader, parameter) || protectedHeader[parameter] === void 0))
      throw new Err(`Extension Header Parameter "${parameter}" MUST be integrity protected`);
  }
  return protectedHeader.crit;
}
function validateB64(protectedHeader, extensions) {
  if (extensions.includes("b64")) {
    const b64 = protectedHeader.b64;
    if (typeof b64 != "boolean")
      throw new JWSInvalid('The "b64" (base64url-encode payload) Header Parameter must be a boolean');
    return b64;
  }
  return true;
}

// app/node_modules/jose/dist/webapi/lib/key.js
var tag = (key) => key[Symbol.toStringTag];
var jwkMatchesOp = (entry, key, usage) => {
  const { alg } = entry;
  if (key.use !== void 0) {
    const expected2 = usage === "sign" || usage === "verify" ? "sig" : "enc";
    if (key.use !== expected2)
      throw new TypeError(`Invalid key for this operation, its "use" must be "${expected2}" when present`);
  }
  if (key.kty === "AKP" && key.alg === void 0)
    throw new TypeError('missing "alg" (Algorithm) Parameter value');
  if (key.alg !== void 0 && key.alg !== alg)
    throw new TypeError(`Invalid key for this operation, its "alg" must be "${alg}" when present`);
  if (Array.isArray(key.key_ops)) {
    const expectedKeyOp = usage === "encrypt" || usage === "decrypt" ? entry.ops?.[usage === "encrypt" ? 0 : 1] : usage;
    if (expectedKeyOp && !key.key_ops.includes(expectedKeyOp))
      throw new TypeError(`Invalid key for this operation, its "key_ops" must include "${expectedKeyOp}" when present`);
  }
};
async function prepareKey(entry, key, usage) {
  const { alg, secret } = entry, requiresPrivateKey = usage === "decrypt" || usage === "sign";
  if (secret && key instanceof Uint8Array)
    return key;
  let normalized, keyObject;
  if (isObject(key)) {
    if (normalized = normalizeJwk(key), typeof normalized.kty != "string")
      throw invalidKeyType(alg, key, secret);
    if (!(secret ? normalized.kty === "oct" && typeof normalized.k == "string" : normalized.kty !== "oct" && (requiresPrivateKey ? normalized.kty === "AKP" && typeof normalized.priv == "string" || typeof normalized.d == "string" : normalized.d === void 0 && normalized.priv === void 0)))
      throw new TypeError(secret ? 'JSON Web Key for symmetric algorithms must have JWK "kty" (Key Type) equal to "oct" and the JWK "k" (Key Value) present' : `JSON Web Key for this operation must be a ${requiresPrivateKey ? "private" : "public"} JWK`);
    if (jwkMatchesOp(entry, normalized, usage), normalized.kty === "oct")
      return decode(normalized.k);
    if (!Object.isFrozen(key)) {
      const { key_ops } = key;
      Array.isArray(key_ops) && Object.freeze(key_ops), Object.freeze(key);
    }
  } else {
    if (!isKeyLike(key))
      throw invalidKeyType(alg, key, secret);
    const expectedType = secret ? "secret" : requiresPrivateKey ? "private" : "public";
    if (key.type !== expectedType && (secret || ["secret", "public", "private"].includes(key.type)))
      throw new TypeError(`${tag(key)} instances must be of type "${expectedType}" for the ${alg} algorithm`);
    if (isCryptoKey(key))
      return key;
    if (keyObject = key, keyObject.type === "secret")
      return keyObject.export();
  }
  cache ||= /* @__PURE__ */ new WeakMap();
  const cacheKey = key;
  let cached = cache.get(cacheKey);
  if (cached?.[alg])
    return cached[alg];
  if (cached || cache.set(cacheKey, cached = {}), keyObject && typeof keyObject.toCryptoKey == "function") {
    const isPublic = keyObject.type === "public", crv = nist[keyObject.asymmetricKeyDetails?.namedCurve], params = entry.resolve?.({ crv, asymmetricKeyType: keyObject.asymmetricKeyType }) ?? entry.subtle;
    return cached[alg] = keyObject.toCryptoKey(params, isPublic, entry.usages[isPublic ? 0 : 1]);
  }
  return normalized ??= keyObject.export({ format: "jwk" }), normalized.alg = alg, cached[alg] = await jwkToKey(entry, normalized);
}
var cache;
var nist = {
  __proto__: null,
  prime256v1: "P-256",
  secp384r1: "P-384",
  secp521r1: "P-521"
};
var isCryptoKey = (key) => {
  if (key?.[Symbol.toStringTag] === "CryptoKey")
    return true;
  try {
    return key instanceof CryptoKey;
  } catch {
    return false;
  }
};
var isKeyObject = (key) => key?.[Symbol.toStringTag] === "KeyObject";
var isKeyLike = (key) => isCryptoKey(key) || isKeyObject(key);
function message(msg, actual, ...types) {
  if (types.length > 2) {
    const last = types.pop();
    msg += `one of type ${types.join(", ")}, or ${last}.`;
  } else types.length === 2 ? msg += `one of type ${types[0]} or ${types[1]}.` : msg += `of type ${types[0]}.`;
  return actual == null ? msg += ` Received ${actual}` : typeof actual == "function" && actual.name ? msg += ` Received function ${actual.name}` : typeof actual == "object" && actual != null && actual.constructor?.name && (msg += ` Received an instance of ${actual.constructor.name}`), msg;
}
var invalidKeyInput = (actual, ...types) => message("Key must be ", actual, ...types);
function invalidKeyType(alg, actual, secret) {
  const types = ["CryptoKey", "KeyObject", "JSON Web Key"];
  return secret && types.push("Uint8Array"), new TypeError(message(`Key for the ${alg} algorithm must be `, actual, ...types));
}
var unusable = (name, prop = "algorithm.name") => new TypeError(`CryptoKey does not support this operation, its ${prop} must be ${name}`);
function checkUsage(key, usage) {
  if (usage && !key.usages.includes(usage))
    throw new TypeError(`CryptoKey does not support this operation, its usages must include ${usage}.`);
}
function checkModulusLength(alg, key) {
  const { modulusLength } = key.algorithm;
  if (typeof modulusLength != "number" || modulusLength < 2048)
    throw new TypeError(`${alg} requires key modulusLength to be 2048 bits or larger`);
}
function checkCryptoKey(key, expected2, usage) {
  const algorithm = key.algorithm;
  if (algorithm.name !== expected2.name)
    throw unusable(expected2.name);
  if (expected2.hash && algorithm.hash?.name !== expected2.hash)
    throw unusable(expected2.hash, "algorithm.hash");
  if (expected2.namedCurve && algorithm.namedCurve !== expected2.namedCurve)
    throw unusable(expected2.namedCurve, "algorithm.namedCurve");
  if (expected2.length !== void 0 && algorithm.length !== expected2.length)
    throw unusable(expected2.length, "algorithm.length");
  checkUsage(key, usage);
}
function snapshotJwk(jwk) {
  return { __proto__: null, ...jwk };
}
function normalizeJwk(jwk) {
  const normalized = snapshotJwk(jwk);
  if (normalized.ext !== void 0 && typeof normalized.ext != "boolean")
    throw new TypeError('"ext" (Extractable) Parameter must be a boolean');
  if (normalized.key_ops !== void 0) {
    const value = normalized.key_ops, keyOps = Array.isArray(value) ? [...value] : void 0;
    if (!keyOps || keyOps.some((operation) => typeof operation != "string") || new Set(keyOps).size !== keyOps.length)
      throw new TypeError('"key_ops" (Key Operations) Parameter must be an array of unique strings');
    normalized.key_ops = keyOps;
  }
  return normalized;
}
async function jwkToKey(entry, jwk, extractable) {
  if (!entry.kty.includes(jwk.kty))
    throw new JOSENotSupported('Invalid or unsupported JWK "alg" (Algorithm) Parameter value');
  const algorithm = entry.resolve?.({ kty: jwk.kty, crv: jwk.crv }) ?? entry.subtle, isPrivate = !!(jwk.d || jwk.priv), keyData = { ...jwk, ext: extractable ?? jwk.ext };
  return keyData.kty !== "AKP" && delete keyData.alg, delete keyData.use, crypto.subtle.importKey("jwk", keyData, algorithm, keyData.ext ?? !isPrivate, jwk.key_ops ?? entry.usages[isPrivate ? 1 : 0]);
}
async function rawKey(key, expected2, usage, extractable = false) {
  return key instanceof Uint8Array && (key = await crypto.subtle.importKey("raw", key, expected2, extractable, [usage])), checkCryptoKey(key, expected2, usage), key;
}

// app/node_modules/jose/dist/webapi/lib/key_descriptor.js
function table(entries) {
  const out = { __proto__: null };
  for (const alg in entries)
    out[alg] = { ...entries[alg], alg };
  return out;
}

// app/node_modules/jose/dist/webapi/lib/jws_algorithms.js
var sig = [["verify"], ["sign"]];
function hmac(bits) {
  const subtle = { name: "HMAC", hash: `SHA-${bits}` };
  return { kty: ["oct"], secret: true, subtle, signing: subtle, usages: sig };
}
function rsa(bits, saltLength) {
  const subtle = { name: saltLength ? "RSA-PSS" : "RSASSA-PKCS1-v1_5", hash: `SHA-${bits}` };
  return {
    kty: ["RSA"],
    subtle,
    signing: saltLength ? { ...subtle, saltLength } : subtle,
    usages: sig,
    minRsaBits: 2048
  };
}
function ecdsa(crv, bits) {
  return {
    kty: ["EC"],
    crv,
    rawKeyFormats: ["raw"],
    subtle: { name: "ECDSA", namedCurve: crv },
    signing: { name: "ECDSA", hash: `SHA-${bits}` },
    usages: sig
  };
}
function eddsa() {
  const subtle = { name: "Ed25519" };
  return {
    kty: ["OKP"],
    crv: "Ed25519",
    rawKeyFormats: ["raw"],
    subtle,
    signing: subtle,
    usages: sig
  };
}
function mldsa(parameterSet) {
  const subtle = { name: `ML-DSA-${parameterSet}` };
  return {
    kty: ["AKP"],
    rawKeyFormats: ["raw-public", "raw-seed"],
    subtle,
    signing: subtle,
    usages: sig
  };
}
var JWS = table({
  HS256: hmac(256),
  HS384: hmac(384),
  HS512: hmac(512),
  RS256: rsa(256),
  RS384: rsa(384),
  RS512: rsa(512),
  PS256: rsa(256, 32),
  PS384: rsa(384, 48),
  PS512: rsa(512, 64),
  ES256: ecdsa("P-256", 256),
  ES384: ecdsa("P-384", 384),
  ES512: ecdsa("P-521", 512),
  EdDSA: eddsa(),
  Ed25519: eddsa(),
  "ML-DSA-44": mldsa(44),
  "ML-DSA-65": mldsa(65),
  "ML-DSA-87": mldsa(87)
});
function jwsAlgorithm(alg) {
  const entry = typeof alg == "string" ? JWS[alg] : void 0;
  if (!entry)
    throw new JOSENotSupported(`alg ${alg} is not supported either by JOSE or your javascript runtime`);
  return entry;
}

// app/node_modules/jose/dist/webapi/lib/jws_verify.js
function prepareVerify(options) {
  return [options && validateAlgorithms("algorithms", options.algorithms), options?.crit];
}
function parseProtectedHeader(encodedProtectedHeader) {
  return encodedProtectedHeader === void 0 ? {} : parseJoseHeader(encodedProtectedHeader, JWSInvalid, "JWS Protected Header is invalid");
}
function encodeCompactUnencodedPayload(payload) {
  try {
    return encode(payload);
  } catch (cause) {
    throw new JWSInvalid("JWS Compact Serialization payload must use only ASCII characters", {
      cause
    });
  }
}
async function verifySignature(jws, shared, key, encodeUnencodedPayload, parsedProtected) {
  const { protected: encodedProtectedHeader, header: header2, payload: inputPayload } = jws, protectedHeader = parsedProtected ?? parseProtectedHeader(encodedProtectedHeader);
  if (!isDisjoint(protectedHeader, header2))
    throw new JWSInvalid("JWS Protected and JWS Unprotected Header Parameter names must be disjoint");
  const joseHeader = { ...protectedHeader, ...header2 }, b64 = validateB64(protectedHeader, validateCrit(JWSInvalid, JWS_RECOGNIZED, shared[1], protectedHeader, joseHeader)), { alg } = joseHeader;
  if (typeof alg != "string" || !alg)
    throw new JWSInvalid('JWS "alg" (Algorithm) Header Parameter missing or invalid');
  if (shared[0] && !shared[0].has(alg))
    throw new JOSEAlgNotAllowed('"alg" (Algorithm) Header Parameter value not allowed');
  if (b64) {
    if (typeof inputPayload != "string")
      throw new JWSInvalid("JWS Payload must be a string");
  } else if (typeof inputPayload != "string" && !(inputPayload instanceof Uint8Array))
    throw new JWSInvalid("JWS Payload must be a string or an Uint8Array instance");
  const signingPayload = b64 || typeof inputPayload != "string" ? inputPayload : encodeUnencodedPayload(inputPayload);
  let resolvedKey = false;
  typeof key == "function" && (key = await key(protectedHeader, jws), resolvedKey = true);
  const entry = jwsAlgorithm(alg), signingInput = concat(encodedProtectedHeader !== void 0 ? encode(encodedProtectedHeader) : new Uint8Array(), encode("."), typeof signingPayload == "string" ? shared[2] ??= encodeAsciiMember(signingPayload, "payload", JWSInvalid) : signingPayload), signature = decodeBase64url(jws.signature, "signature", JWSInvalid), verificationKey = await prepareKey(entry, key, "verify"), cryptoKey = await rawKey(verificationKey, entry.subtle, "verify");
  entry.minRsaBits && checkModulusLength(entry.alg, cryptoKey);
  let verified = false;
  try {
    verified = await crypto.subtle.verify(entry.signing, cryptoKey, signature, signingInput);
  } catch (cause) {
    throw new JWSSignatureVerificationFailed(void 0, { cause });
  }
  if (!verified)
    throw new JWSSignatureVerificationFailed();
  const result = { payload: typeof signingPayload == "string" ? decodeBase64url(signingPayload, "payload", JWSInvalid) : signingPayload };
  return encodedProtectedHeader !== void 0 && (result.protectedHeader = protectedHeader), header2 !== void 0 && (result.unprotectedHeader = header2), resolvedKey ? [{ ...result, key: verificationKey }, b64] : [result, b64];
}
async function verifyCompact(jws, shared, key) {
  if (jws instanceof Uint8Array && (jws = decoder.decode(jws)), typeof jws != "string")
    throw new JWSInvalid("Compact JWS must be a string or Uint8Array");
  const { 0: protectedHeader, 1: payload, 2: signature, length } = jws.split(".");
  if (length !== 3)
    throw new JWSInvalid("Invalid Compact JWS");
  return verifySignature({ payload, protected: protectedHeader, signature }, shared, key, encodeCompactUnencodedPayload);
}

// app/node_modules/jose/dist/webapi/lib/jwt_claims_set.js
var epoch = (date) => Math.floor(date.getTime() / 1e3);
var multipliers = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
  w: 604800,
  y: 31557600
};
var REGEX = /^(\+|\-)? ?(\d+|\d+\.\d+) ?(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)(?: (ago|from now))?$/i;
var checkFailed = "check_failed";
function invalidDuration() {
  throw new TypeError("Invalid time period format");
}
function secs(str) {
  typeof str != "string" && invalidDuration();
  const matched = REGEX.exec(str);
  (!matched || matched[4] && matched[1]) && invalidDuration();
  const value = parseFloat(matched[2]), durationSeconds = Math.round(value * multipliers[matched[3][0].toLowerCase()]);
  return Number.isFinite(durationSeconds) || invalidDuration(), matched[1] === "-" || matched[4]?.toLowerCase() === "ago" ? -durationSeconds : durationSeconds;
}
function validateInput(label, input) {
  if (!Number.isFinite(input))
    throw new TypeError(`Invalid ${label} input`);
  return input;
}
var normalizeTyp = (value) => {
  const normalized = value.toLowerCase();
  return value.includes("/") ? normalized : `application/${normalized}`;
};
var checkAudiencePresence = (audPayload, audOption) => {
  if (typeof audOption == "string")
    audOption = [audOption];
  else if (!Array.isArray(audOption))
    return false;
  return typeof audPayload == "string" ? audOption.includes(audPayload) : Array.isArray(audPayload) ? audOption.some((aud) => typeof aud == "string" && audPayload.includes(aud)) : false;
};
function validateNumericDate(claimsSet, claim, required = false) {
  const value = claimsSet[claim];
  if (!(value === void 0 && !required)) {
    if (typeof value != "number")
      throw new JWTClaimValidationFailed(`"${claim}" claim must be a number`, claimsSet, claim, "invalid");
    return value;
  }
}
function unexpectedClaim(claimsSet, claim) {
  throw new JWTClaimValidationFailed(`unexpected "${claim}" claim value`, claimsSet, claim, checkFailed);
}
function validateClaimsSet(protectedHeader, claimsSetBytes, options = {}) {
  let claimsSet;
  try {
    claimsSet = JSON.parse(strictDecoder.decode(claimsSetBytes));
  } catch (cause) {
    throw new JWTInvalid("JWT Claims Set must be a top-level JSON object", { cause });
  }
  if (!isObject(claimsSet))
    throw new JWTInvalid("JWT Claims Set must be a top-level JSON object");
  const { typ } = options;
  if (typ !== void 0 && (typeof protectedHeader.typ != "string" || normalizeTyp(protectedHeader.typ) !== normalizeTyp(typ)))
    throw new JWTClaimValidationFailed('unexpected "typ" JWT header value', claimsSet, "typ", checkFailed);
  const { requiredClaims = [], issuer: issuer2, subject, audience, maxTokenAge } = options, presenceCheck = [...requiredClaims];
  maxTokenAge !== void 0 && presenceCheck.push("iat"), audience !== void 0 && presenceCheck.push("aud"), subject !== void 0 && presenceCheck.push("sub"), issuer2 !== void 0 && presenceCheck.push("iss");
  for (const claim of new Set(presenceCheck.reverse()))
    if (!Object.hasOwn(claimsSet, claim))
      throw new JWTClaimValidationFailed(`missing required "${claim}" claim`, claimsSet, claim, "missing");
  issuer2 !== void 0 && !(Array.isArray(issuer2) ? issuer2 : [issuer2]).includes(claimsSet.iss) && unexpectedClaim(claimsSet, "iss"), subject !== void 0 && claimsSet.sub !== subject && unexpectedClaim(claimsSet, "sub"), audience !== void 0 && !checkAudiencePresence(claimsSet.aud, audience) && unexpectedClaim(claimsSet, "aud");
  const { clockTolerance } = options;
  let tolerance = 0;
  if (typeof clockTolerance == "string")
    tolerance = secs(clockTolerance);
  else if (clockTolerance !== void 0) {
    if (typeof clockTolerance != "number")
      throw new TypeError("Invalid clockTolerance option type");
    tolerance = clockTolerance;
  }
  if (validateInput("clockTolerance option", tolerance), tolerance < 0)
    throw new TypeError("Invalid clockTolerance option input");
  const { currentDate } = options, now = validateInput("currentDate option", epoch(currentDate === void 0 ? /* @__PURE__ */ new Date() : currentDate)), iat = validateNumericDate(claimsSet, "iat", maxTokenAge !== void 0), nbf = validateNumericDate(claimsSet, "nbf");
  if (nbf !== void 0 && nbf > now + tolerance)
    throw new JWTClaimValidationFailed('"nbf" claim timestamp check failed', claimsSet, "nbf", checkFailed);
  const exp = validateNumericDate(claimsSet, "exp");
  if (exp !== void 0 && exp <= now - tolerance)
    throw new JWTExpired('"exp" claim timestamp check failed', claimsSet, "exp", checkFailed);
  if (maxTokenAge !== void 0) {
    const age = now - iat, max = validateInput("maxTokenAge option", typeof maxTokenAge == "number" ? maxTokenAge : secs(maxTokenAge));
    if (max < 0)
      throw new TypeError("Invalid maxTokenAge option input");
    if (age - tolerance > max)
      throw new JWTExpired('"iat" claim timestamp check failed (too far in the past)', claimsSet, "iat", checkFailed);
    if (age < -tolerance)
      throw new JWTClaimValidationFailed('"iat" claim timestamp check failed (it should be in the past)', claimsSet, "iat", checkFailed);
  }
  return claimsSet;
}

// app/node_modules/jose/dist/webapi/jwt/verify.js
async function jwtVerify(jwt, key, options) {
  const [verified, b64] = await verifyCompact(jwt, prepareVerify(options), key);
  if (!b64)
    throw new JWTInvalid("JWTs MUST NOT use unencoded payload");
  const payload = validateClaimsSet(verified.protectedHeader, verified.payload, options);
  return { ...verified, payload };
}

// app/node_modules/jose/dist/webapi/key/export.js
async function exportJWK(key) {
  if (isKeyObject(key))
    if (key.type === "secret")
      key = key.export();
    else
      return key.export({ format: "jwk" });
  if (key instanceof Uint8Array)
    return {
      kty: "oct",
      k: encode2(key)
    };
  if (!isCryptoKey(key))
    throw new TypeError(invalidKeyInput(key, "CryptoKey", "KeyObject", "Uint8Array"));
  if (!key.extractable)
    throw new TypeError("non-extractable CryptoKey cannot be exported as a JWK");
  const jwk = await crypto.subtle.exportKey("jwk", key);
  delete jwk.ext, delete jwk.key_ops, delete jwk.use, jwk.kty !== "AKP" && delete jwk.alg;
  for (const parameter of Object.keys(jwk))
    jwk[parameter] === void 0 && delete jwk[parameter];
  return jwk;
}

// app/node_modules/jose/dist/webapi/jwk/thumbprint.js
var digestNames = {
  sha256: "SHA-256",
  sha384: "SHA-384",
  sha512: "SHA-512",
  "sha3-256": "SHA3-256",
  "sha3-384": "SHA3-384",
  "sha3-512": "SHA3-512"
};
var check = (value, description) => {
  if (typeof value != "string" || !value)
    throw new JWKInvalid(`${description} missing or invalid`);
};
async function calculateJwkThumbprint(key, digestAlgorithm) {
  let jwk;
  if (isObject(key)) {
    if (jwk = snapshotJwk(key), typeof jwk.kty != "string")
      throw new TypeError(invalidKeyInput(key, "CryptoKey", "KeyObject", "JSON Web Key"));
  } else if (isKeyLike(key))
    jwk = snapshotJwk(await exportJWK(key));
  else
    throw new TypeError(invalidKeyInput(key, "CryptoKey", "KeyObject", "JSON Web Key"));
  if (digestAlgorithm ??= "sha256", typeof digestAlgorithm != "string" || !Object.hasOwn(digestNames, digestAlgorithm))
    throw new TypeError('digestAlgorithm must be one of "sha256", "sha384", "sha512", "sha3-256", "sha3-384", or "sha3-512"');
  let requiredMembers;
  switch (jwk.kty) {
    case "AKP":
      check(jwk.alg, '"alg" (Algorithm) Parameter'), check(jwk.pub, '"pub" (Public key) Parameter'), requiredMembers = { alg: jwk.alg, kty: jwk.kty, pub: jwk.pub };
      break;
    case "EC":
      check(jwk.crv, '"crv" (Curve) Parameter'), check(jwk.x, '"x" (X Coordinate) Parameter'), check(jwk.y, '"y" (Y Coordinate) Parameter'), requiredMembers = { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y };
      break;
    case "OKP":
      check(jwk.crv, '"crv" (Subtype of Key Pair) Parameter'), check(jwk.x, '"x" (Public Key) Parameter'), requiredMembers = { crv: jwk.crv, kty: jwk.kty, x: jwk.x };
      break;
    case "RSA":
      check(jwk.e, '"e" (Exponent) Parameter'), check(jwk.n, '"n" (Modulus) Parameter'), requiredMembers = { e: jwk.e, kty: jwk.kty, n: jwk.n };
      break;
    case "oct":
      if (typeof jwk.k != "string")
        throw new JWKInvalid('"k" (Key Value) Parameter missing or invalid');
      requiredMembers = { k: jwk.k, kty: jwk.kty };
      break;
    default:
      throw new JOSENotSupported('"kty" (Key Type) Parameter missing or unsupported');
  }
  const thumbprintInput = encode(JSON.stringify(requiredMembers));
  return encode2(await digest(digestNames[digestAlgorithm], thumbprintInput));
}

// app/node_modules/jose/dist/webapi/jwks/local.js
function isUsableJWK(jwk, entry, alg, kid) {
  const { kty, key_ops: keyOps, ext, kid: jwkKid, alg: jwkAlg, use, crv } = jwk;
  return (ext === void 0 || typeof ext == "boolean") && (keyOps === void 0 || Array.isArray(keyOps) && keyOps.every((operation, index) => typeof operation == "string" && keyOps.indexOf(operation) === index) && keyOps.includes("verify")) && entry.kty.includes(kty) && (kid === void 0 || typeof kid == "string" && kid === jwkKid) && (jwkAlg === void 0 ? kty !== "AKP" : alg === jwkAlg) && (use === void 0 || use === "sig") && (!entry.crv || crv === entry.crv);
}
async function importWithAlgCache(cache2, jwk, entry) {
  const cached = cache2.get(jwk) || cache2.set(jwk, {}).get(jwk), { alg } = entry;
  if (cached[alg] === void 0) {
    const pending = jwkToKey(entry, jwk, true).then((key) => {
      if (key.type !== "public")
        throw new JWKSInvalid("JSON Web Key Set members must be public keys");
      return cached[alg] = key, key;
    }).catch((error) => {
      throw cached[alg] === pending && delete cached[alg], error;
    });
    cached[alg] = pending;
  }
  return cached[alg];
}
function createLocalJWKSet(jwks) {
  let snapshot;
  try {
    snapshot = structuredClone(jwks);
  } catch (cause) {
    throw new JWKSInvalid("JSON Web Key Set malformed", { cause });
  }
  if (!isJwkSet(snapshot))
    throw new JWKSInvalid("JSON Web Key Set malformed");
  const metadata = snapshot.keys.map((jwk) => {
    const normalized = snapshotJwk(jwk);
    return Array.isArray(normalized.key_ops) && (normalized.key_ops = [...normalized.key_ops]), normalized;
  }), cached = /* @__PURE__ */ new WeakMap();
  return Object.defineProperty(async (protectedHeader, token2) => {
    const { alg, kid } = { ...protectedHeader, ...token2?.header }, entry = typeof alg == "string" ? JWS[alg] : void 0;
    if (!entry || entry.secret)
      throw new JOSENotSupported('Unsupported "alg" value for a JSON Web Key Set');
    const candidates = snapshot.keys.filter((_, index) => isUsableJWK(metadata[index], entry, alg, kid)), { 0: jwk, length } = candidates;
    if (!length)
      throw new JWKSNoMatchingKey();
    if (length !== 1) {
      const error = new JWKSMultipleMatchingKeys();
      throw error[Symbol.asyncIterator] = async function* () {
        for (const jwk2 of candidates)
          try {
            yield await importWithAlgCache(cached, jwk2, entry);
          } catch {
          }
      }, error;
    }
    return importWithAlgCache(cached, jwk, entry);
  }, "jwks", {
    value: () => structuredClone(snapshot)
  });
}

// app/src/lib/acceptance.ts
var acceptanceVersion = "private-a/2";

// app/sdk/cafeca-private.ts
import { createHash, randomBytes } from "node:crypto";
var ref = () => randomBytes(32).toString("base64url");
var sha = (s) => createHash("sha256").update(s).digest();
var opaque = (v) => typeof v === "string" && /^[\w-]{43}$/.test(v);
function requireValid(value) {
  if (!value) throw new Error("CAFECA 驗證未通過");
}
function onlyFields(data, names) {
  requireValid(data && typeof data === "object" && !Array.isArray(data) && Object.keys(data).length === names.length && names.every((key) => Object.hasOwn(data, key)));
}
function checkConfig(config) {
  const { issuer: issuer2, redirect, clientId, secret } = config;
  const u = new URL(redirect);
  requireValid(new URL(issuer2).origin === issuer2 && issuer2.startsWith("https://") && u.protocol === "https:" && u.origin + u.pathname === redirect && /^cl_[\w-]{43}$/.test(clientId) && opaque(secret));
}
async function backend(c, path, form2) {
  checkConfig(c);
  const r = await fetch(c.issuer + "/api/federation/" + path, {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(15e3),
    ...form2 && {
      method: "POST",
      headers: { authorization: "Basic " + Buffer.from(c.clientId + ":" + c.secret).toString("base64") },
      body: new URLSearchParams(form2)
    }
  });
  requireValid(r.ok && r.headers.get("content-type")?.startsWith("application/json"));
  return r.json();
}
async function beginLogin(c, want = {}) {
  const scope = ["openid", (want.l2 || want.pairwise) && "l2", want.pairwise && "pairwise_id", want.receipt && "receipt"].filter(Boolean).join(" ");
  return begin(c, scope);
}
async function begin(c, scope) {
  const attempt = {
    issuer: c.issuer,
    clientId: c.clientId,
    redirect: c.redirect,
    nonce: ref(),
    state: ref(),
    verifier: ref(),
    scope,
    expires: Date.now() + 3e5
  };
  const data = await backend(c, "par", {
    redirect_uri: c.redirect,
    client_id: c.clientId,
    response_type: "code",
    state: attempt.state,
    nonce: attempt.nonce,
    scope,
    code_challenge_method: "S256",
    code_challenge: sha(attempt.verifier).toString("base64url"),
    mode: "A",
    action: "login"
  });
  onlyFields(data, ["request_uri", "expires_in"]);
  requireValid(/^urn:ietf:params:oauth:request_uri:[\w-]{43}$/.test(data.request_uri) && Number.isSafeInteger(data.expires_in) && data.expires_in > 0 && data.expires_in <= 240);
  return { attempt, url: c.issuer + "/authorize?" + new URLSearchParams({ client_id: c.clientId, request_uri: data.request_uri }) };
}
async function verifyLogin(jwt, access, a, keys) {
  const now = Math.floor(Date.now() / 1e3);
  requireValid(opaque(access) && a.expires > Date.now() && opaque(a.nonce) && keys.keys.length === 1 && opaque(keys.cafeca_active_kid) && keys.keys[0].kid === keys.cafeca_active_kid);
  const { payload: p, protectedHeader: h } = await jwtVerify(jwt, createLocalJWKSet(keys), {
    typ: "cafeca-id+jwt",
    algorithms: ["ES256"],
    issuer: a.issuer,
    audience: a.clientId,
    maxTokenAge: 120,
    requiredClaims: ["iat", "exp", "sub", "auth_time", "nonce", "mode", "action", "at_hash"]
  });
  const jwk = keys.keys.find((key) => key.kid === h.kid);
  requireValid(jwk && jwk.kty === "EC" && jwk.crv === "P-256" && jwk.use === "sig" && jwk.alg === "ES256" && !jwk.d && h.kid === await calculateJwkThumbprint(jwk) && Object.keys(h).every((k) => ["alg", "kid", "typ"].includes(k)));
  const scopes = a.scope.split(" ");
  const allowed = ["iss", "aud", "sub", "iat", "exp", "auth_time", "nonce", "mode", "action", "at_hash"];
  requireValid(p.action === "login" && scopes.includes("openid") && scopes.every((s) => ["openid", "l2", "pairwise_id", "receipt"].includes(s)));
  for (const key of ["l2", "pairwise_id", "receipt"]) if (scopes.includes(key)) allowed.push(key);
  requireValid(Object.keys(p).every((k) => allowed.includes(k)) && p.aud === a.clientId && p.nonce === a.nonce && opaque(p.sub) && p.mode === "A" && p.at_hash === sha(access).subarray(0, 16).toString("base64url") && typeof p.iat === "number" && typeof p.exp === "number" && typeof p.auth_time === "number" && [p.iat, p.exp, p.auth_time].every(Number.isSafeInteger) && p.exp - p.iat <= 120 && p.iat <= now && p.auth_time <= p.iat && p.auth_time > p.iat - 60 && (!scopes.includes("l2") || p.l2 === true) && (!scopes.includes("pairwise_id") || p.l2 === true && typeof p.pairwise_id === "string" && /^0x[a-f0-9]{64}$/i.test(p.pairwise_id)) && (!scopes.includes("receipt") || opaque(p.receipt)));
  return {
    issuer: a.issuer,
    sub: p.sub,
    expires: p.exp,
    l2: p.l2 === true,
    pairwise_id: p.pairwise_id,
    receipt: p.receipt
  };
}
async function finishLogin(c, callbackUrl, take) {
  checkConfig(c);
  const u = new URL(callbackUrl);
  const p = u.searchParams;
  const state = p.get("state");
  requireValid(!u.username && !u.password && u.origin + u.pathname === c.redirect && !u.hash && p.size === 3 && p.get("iss") === c.issuer && opaque(state));
  const a = await take(state);
  const code = p.get("code");
  requireValid(a && a.issuer === c.issuer && a.clientId === c.clientId && a.redirect === c.redirect && state === a.state && a.expires > Date.now() && opaque(code));
  const t = await backend(c, "token", { code, code_verifier: a.verifier, redirect_uri: a.redirect, grant_type: "authorization_code" });
  onlyFields(t, ["id_token", "access_token", "token_type", "scope", "expires_in"]);
  requireValid(t.token_type === "Bearer" && t.scope === a.scope && opaque(t.access_token) && Number.isSafeInteger(t.expires_in) && t.expires_in > 0 && t.expires_in <= 120);
  const verified = await verifyLogin(t.id_token, t.access_token, a, await backend(c, "jwks"));
  return { ...verified, access: t.access_token };
}
async function active(c, sub, access, requireL2) {
  requireValid(opaque(sub) && opaque(access));
  const r = await backend(c, "status", { sub, access_token: access });
  if (r.active !== true) return false;
  onlyFields(r, r.l2 === true ? ["active", "sub", "l2"] : ["active", "sub"]);
  return r.sub === sub && (!requireL2 || r.l2 === true);
}
function currentLogin(c, sub, access) {
  return active(c, sub, access, false);
}
function currentL2(c, sub, access) {
  return active(c, sub, access, true);
}

// app/sdk/acceptance.ts
function requireTest(value) {
  if (!value) throw new Error("ACCEPTANCE_FAILED");
}
var exact = (item, keys) => requireTest(Object.keys(item).length === keys.length && keys.every((k) => Object.hasOwn(item, k)));
var opaque2 = (v) => /^[\w-]{43}$/.test(v);
async function verifyDiscovery(issuer2) {
  requireTest(new URL(issuer2).origin === issuer2 && issuer2.startsWith("https://"));
  const get = async (path) => {
    const response = await fetch(issuer2 + path, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12e3) });
    requireTest(response.ok && response.headers.get("content-type")?.startsWith("application/json") && response.headers.get("cache-control")?.includes("no-store") && response.headers.get("referrer-policy") === "no-referrer");
    return response.json();
  };
  const [first, second, keys] = await Promise.all([
    get("/.well-known/cafeca-configuration"),
    get("/.well-known/openid-configuration"),
    get("/api/federation/jwks")
  ]);
  const expected2 = {
    issuer: issuer2,
    authorization_endpoint: issuer2 + "/authorize",
    token_endpoint: issuer2 + "/api/federation/token",
    pushed_authorization_request_endpoint: issuer2 + "/api/federation/par",
    require_pushed_authorization_requests: true,
    jwks_uri: issuer2 + "/api/federation/jwks",
    cafeca_status_endpoint: issuer2 + "/api/federation/status",
    cafeca_disclosure_jwks_uri: issuer2 + "/api/federation/disclosure-keys",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    id_token_signing_alg_values_supported: ["ES256"],
    subject_types_supported: ["pairwise"],
    token_endpoint_auth_methods_supported: ["client_secret_basic"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: ["openid", "l2", "pairwise_id", "receipt"],
    cafeca_modes_supported: ["A"]
  };
  for (const [source2, template] of [[first, { ...expected2, protocol: "cafeca-private", enabled: true, versions: [2] }], [second, expected2]]) {
    exact(source2, Object.keys(template));
    for (const [k, v] of Object.entries(template)) requireTest(JSON.stringify(source2[k]) === JSON.stringify(v));
  }
  exact(keys, ["keys", "cafeca_active_kid", "cafeca_next_keys"]);
  requireTest(keys.keys.length === 1 && Array.isArray(keys.cafeca_next_keys) && keys.cafeca_next_keys.length <= 1 && keys.cafeca_active_kid === keys.keys[0].kid && keys.cafeca_active_kid !== keys.cafeca_next_keys[0]?.kid);
  for (const k of [...keys.keys, ...keys.cafeca_next_keys]) {
    exact(k, ["x", "y", "kid", "kty", "crv", "use", "alg"]);
    requireTest(k.kty === "EC" && k.crv === "P-256" && k.use === "sig" && k.alg === "ES256" && opaque2(k.x) && opaque2(k.y) && k.kid === await calculateJwkThumbprint(k));
  }
  return keys.cafeca_active_kid;
}
var schedule = ["A", "B", "C", "A"];
async function exerciseStation({ institution: c, authorize }, scope) {
  const want = { pairwise: scope.includes("pairwise_id"), l2: scope.includes("l2"), receipt: scope.includes("receipt") };
  const samples = [];
  for (const account of [...schedule, "deny"]) {
    const { attempt, url } = await beginLogin(c, want);
    requireTest(attempt.scope === scope && attempt.state !== attempt.nonce);
    const callback = await authorize(url, account === "deny" ? "A" : account, account !== "deny", structuredClone(attempt));
    let used = false;
    const take = async (state) => {
      if (used || state !== attempt.state) return null;
      used = true;
      return attempt;
    };
    if (account === "deny") {
      requireTest(new URL(callback).searchParams.get("error") === "access_denied");
      const rejected = await finishLogin(c, callback, take).then(() => false, () => true);
      requireTest(rejected && used);
      continue;
    }
    const login = await finishLogin(c, callback, take);
    requireTest(used && login.l2 === want.l2 && await currentLogin(c, login.sub, login.access));
    if (want.l2) requireTest(await currentL2(c, login.sub, login.access));
    requireTest(await finishLogin(c, callback, take).then(() => false, () => true));
    samples.push({ sub: login.sub, pair: login.pairwise_id, receipt: login.receipt });
  }
  return samples;
}
var runHash = (run, field2, value) => createHash2("sha256").update(JSON.stringify(["cafeca/private-pilot/1", run, field2, value])).digest();
var source = (run, issuer2, client, redirect) => runHash(run, "source", [issuer2, client, redirect]).toString("hex");
var pilotScope = (scope) => ["openid", "openid l2", "openid l2 pairwise_id"].includes(scope);
async function exerciseInstitution(runner, scope, run) {
  const { issuer: issuer2, clientId, redirect } = runner.institution;
  const url = new URL(redirect);
  requireTest(opaque2(run) && pilotScope(scope) && url.protocol === "https:" && !url.port && url.origin + "/callback" === redirect && url.hostname !== new URL(issuer2).hostname);
  const kid = await verifyDiscovery(issuer2);
  const samples = await exerciseStation(runner, scope);
  requireTest(kid === await verifyDiscovery(issuer2));
  const tags = samples.map((s) => {
    requireTest(opaque2(s.sub) && !s.receipt && (scope.includes("pairwise_id") ? s.pair && /^0x[0-9a-f]{64}$/i.test(s.pair) && !/^0x0+$/.test(s.pair) : !s.pair));
    return {
      sub: runHash(run, "sub", s.sub).toString("base64url"),
      ...s.pair ? { pair: "0x" + runHash(run, "pair", s.pair.toLowerCase()).toString("hex") } : {}
    };
  });
  requireTest(tags[0].sub === tags[3].sub && new Set(tags.map((s) => s.sub)).size === 3);
  return { version: acceptanceVersion, run, scope, source: source(run, issuer2, clientId, redirect), kid, tags };
}

// deploy/private-pilot/session.mjs
import { createHash as createHash4 } from "node:crypto";

// deploy/private-pilot/vault.mjs
import { createCipheriv, createDecipheriv, createHash as createHash3, hkdfSync, randomBytes as randomBytes2, timingSafeEqual } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { join } from "node:path";
var issuer = "https://a1txikal.caloud.tw";
var hosts = ["rp-a-pilot.cafeca.io", "rp-b-pilot.cafeca.com.tw"];
var expires = Date.parse("2027-01-04T17:11:00Z");
var opaque3 = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
var token = () => randomBytes2(32).toString("base64url");
var requireOk = (value) => {
  if (!value) throw new Error("PILOT_HOLD");
};
function settings(env) {
  if (env.CALOUD_ENV !== "production") return null;
  const { RP_HOST: host, RP_GATE_DIGEST: digest2, RP_WRAP: wrap } = env;
  requireOk(hosts.includes(host) && /^[0-9a-f]{64}$/.test(digest2) && !/^0+$/.test(digest2) && /^[A-Za-z0-9]{32}$/.test(wrap) && new Set(wrap).size >= 10);
  return { host, issuer, label: hosts[0] === host ? "甲" : "乙", expires, digest: digest2, wrap };
}
function gateDigest(host, code) {
  return createHash3("sha256").update(JSON.stringify(["cafeca/rp/access/1", host, code])).digest("hex");
}
function unlock(policy, code) {
  if (!opaque3(code) || !timingSafeEqual(
    Buffer.from(policy.digest, "hex"),
    Buffer.from(gateDigest(policy.host, code), "hex")
  )) return null;
  return Buffer.from(hkdfSync(
    "sha256",
    Buffer.from(policy.wrap),
    Buffer.from(code),
    Buffer.from("cafeca/rp/seal/1/" + policy.host),
    32
  ));
}
function checkFile(s) {
  requireOk(s.isFile() && s.nlink === 1 && s.uid === process.getuid() && (s.mode & 511) === 384 && s.size > 28 && s.size <= 4096);
}
function privateStore(folder, policy) {
  const parent = lstatSync(folder);
  requireOk(parent.isDirectory() && parent.uid === process.getuid() && (parent.mode & 511) === 448 && realpathSync(folder) === folder);
  function file(name) {
    requireOk(["institution", "run", "packet"].includes(name));
    return join(folder, name + ".sealed");
  }
  const binding = (name) => Buffer.from(JSON.stringify([
    "cafeca/rp/1",
    policy.host,
    policy.issuer,
    policy.expires,
    policy.digest,
    name
  ]));
  function read(name, key) {
    const path = file(name);
    let fd;
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    try {
      const stat = fstatSync(fd);
      checkFile(stat);
      const bytes = readFileSync(fd);
      requireOk(bytes.length === stat.size);
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      decipher.setAAD(binding(name));
      decipher.setAuthTag(bytes.subarray(-16));
      const clear = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
      try {
        return JSON.parse(clear.toString("utf8"));
      } finally {
        clear.fill(0);
      }
    } finally {
      closeSync(fd);
    }
  }
  function write(name, value, key) {
    const path = file(name);
    const iv = randomBytes2(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(binding(name));
    const clear = Buffer.from(JSON.stringify(value));
    let payload;
    try {
      payload = Buffer.concat([iv, cipher.update(clear), cipher.final(), cipher.getAuthTag()]);
    } finally {
      clear.fill(0);
    }
    requireOk(payload.length <= 4096);
    const tmp = join(folder, ".pending-" + token());
    const fd = openSync(tmp, "wx", 384);
    try {
      writeFileSync(fd, payload);
      fsyncSync(fd);
      checkFile(fstatSync(fd));
      linkSync(tmp, path);
    } finally {
      closeSync(fd);
      unlinkSync(tmp);
    }
    const dir = openSync(folder, constants.O_RDONLY | constants.O_DIRECTORY);
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
    requireOk(JSON.stringify(read(name, key)) === JSON.stringify(value));
  }
  return { read, write };
}

// deploy/private-pilot/view.mjs
var style = `
*{box-sizing:border-box}html{font:16px/1.65 -apple-system,BlinkMacSystemFont,"PingFang TC","Noto Sans TC",sans-serif;background:#f7f6f9;color:#241f2c}
body{margin:0;min-height:100svh;display:grid;place-items:center;padding:clamp(16px,4vw,44px)}
article{width:min(100%,476px);min-width:0}header,footer,.line{display:flex;align-items:center;justify-content:space-between;gap:10px}
header{padding:0 4px 20px;font-weight:750;letter-spacing:1.8px;font-size:19px}header span{display:flex;align-items:center;gap:9px}
svg{width:28px;height:28px;fill:var(--ink)}b{font-size:14px;font-weight:600;letter-spacing:.04em;color:var(--ink);background:var(--tint);border-radius:10px;padding:6px 12px}
main{padding:clamp(20px,6vw,36px);border:1px solid #e5e1ea;border-radius:24px;background:white;box-shadow:0 12px 32px #31214109}
h1{margin:8px 0 10px;letter-spacing:-.025em;font-size:clamp(23px,5.5vw,29px);line-height:1.35}
p{margin:0;color:#595262;overflow-wrap:anywhere}.stage{color:var(--ink);font-weight:650;font-size:14px}
label{display:block;font-size:15px;font-weight:600;margin-top:18px}input,button{display:block;border-radius:12px;width:100%;font:inherit}
input{font-size:16px;font-weight:400;margin:6px 0 0;padding:12px 14px;border:1px solid #c7bfcd;min-width:0;color:#241f2c}
button{appearance:none;border:0;background:var(--ink);color:white;padding:13px 15px;margin:24px 0 0;font-weight:650;cursor:pointer}
button:hover{filter:brightness(.93)}:focus-visible{outline:3px solid #db9225;outline-offset:3px}
footer{color:#64596d;font-size:13px;padding:15px 3px 0;flex-wrap:wrap}
footer button,a{background:none;color:var(--ink);font-weight:600;text-decoration:underline;margin:0;width:auto;padding:5px 0}
code{font:13px/1.5 ui-monospace,monospace;overflow-wrap:anywhere}
.progress{display:flex;gap:5px;margin:12px 0 21px}.progress i{flex:1;height:5px;border-radius:9px;background:#ece8ef}
.progress .done{background:var(--ink)}.progress .now{background:var(--ink);opacity:.5}
.note{padding:12px 15px;margin-top:17px;border:1px solid var(--tint);background:var(--tint);border-radius:12px;color:var(--ink);font-size:14px}
@media(max-width:365px){header{font-size:16px;letter-spacing:1px}header span{gap:6px}svg{width:22px;height:22px}b{font-size:13px;padding:6px 9px}}
[role=alert]{margin:12px 0;color:#91243b;font-weight:550}
`;
var privacy = {
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow, noarchive",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "permissions-policy": "camera=(), microphone=(), geolocation=()"
};
var field = (name, label, length, secret = false) => `<label>${label}<input name="${name}" type="${secret ? "password" : "text"}" autocomplete="off"
    spellcheck="false" autocapitalize="off" required minlength="${length}" maxlength="${length}" pattern="[a-zA-Z0-9_\\-]{${length}}"></label>`;
var form = (path, csrf, text, inputs = "") => `<form method="post" action="/${path}" autocomplete="off">${csrf ? '<input type="hidden" name="csrf" value="' + csrf + '">' : ""}
   ${inputs}<button type="submit">${text}</button></form>`;
function screen(s) {
  if (!s) return [
    "限定測試人員",
    "輸入本站進入碼",
    "請使用這家機構專屬的進入碼。兩家機構的進入碼不能互用。",
    form("access", null, "進入驗收站", field("code", "進入碼", 43, true))
  ];
  if (s.packet) return [
    "五次操作已完成",
    "本站驗收摘要已備妥",
    "已核對三個測試身分、一次重複登入與一次取消。請將摘要交給驗收人員，兩站結果會分開核對。",
    form("download", s.csrf, "下載本站摘要")
  ];
  if (s.busy) return ["驗證進行中", "請返回原本的分頁", "正在核對登入結果。請回到原本的分頁查看進度。", ""];
  if (s.step?.sent) return [
    "等待登入結果",
    "請回到 CAFECA",
    "這次登入已開始。如果已關閉原分頁，請先結束這次請求，再從身分 A 重新開始。",
    form("abandon", s.csrf, "結束這次請求")
  ];
  if (s.step) {
    const { index, label, allow } = s.step;
    const title = allow ? "用測試身分 " + label + " 登入" : "取消這次登入";
    const text = allow ? index === 3 ? "這次請選回第一次使用的 A，確認同一家機構可辨識重複登入。" : "在 CAFECA 選擇測試身分 " + label + " 的 Passkey，確認機構名稱後同意登入。" : "到 CAFECA 按「取消並返回網站」。這次不需使用 Passkey。";
    const progress = '<div class="progress" aria-hidden="true">' + Array.from({ length: 5 }, (_, i) => '<i class="' + (i < index ? "done" : i === index ? "now" : "") + '"></i>').join("") + "</div>";
    return ["第 " + (index + 1) + " 步，共 5 步" + progress, title, text, form("next", s.csrf, allow ? "前往 CAFECA 登入" : "前往 CAFECA 取消登入")];
  }
  if (!s.client) return [
    "機構設定",
    "連結這家機構",
    "請從 CAFECA 機構管理頁取得本站的兩個欄位，確認回呼網址後再儲存。密鑰只會在該頁顯示一次。",
    form("enroll", s.csrf, "加密儲存", field("client", "客戶端代號（Client ID）", 46) + field("secret", "機構密鑰", 43, true))
  ];
  if (s.failed) return ["本輪尚未完成", "驗證已停止", "請核對試辦是否有效、回呼與身分是否正確。已停止本次請求，沒有產生通過紀錄。", form("retry", s.csrf, "回到本輪準備頁")];
  return [
    s.run ? "已保存本輪代號" : "機構設定已加密保存",
    s.run ? "重新開始本輪驗收" : "準備三個驗收身分",
    "使用專用 Passkey 依序登入 A、B、C、A，最後取消一次。請勿使用管理員或正式會員身分。",
    form("start", s.csrf, s.run ? "從 A 重新開始" : "開始驗收", s.run ? "" : field("run", "開站管理頁的本輪代號", 43))
  ];
}
function page(policy, s = null, warning = "") {
  const nonce = token();
  const [stage, title, text, button] = screen(s);
  const color = policy.label === "甲" ? "--ink:#77338a;--tint:#f6ecf8" : "--ink:#0c6760;--tint:#e7f6f2";
  const action = s?.step && !s.busy ? " " + policy.issuer : "";
  const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title} · ${policy.label}站 · CAFECA</title><style nonce="${nonce}">:root{${color}}${style}</style></head>
    <body><article><header><span><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M30 8 16 0 2 8v16l14 8 14-8-6-3.4-8 4.6-8-4.6v-9.2l8-4.6 8 4.6z"/><circle cx="16" cy="16" r="4"/></svg>CAFECA</span><b>${policy.label}站 · 私密登入</b></header>
    <main><div class="stage">${stage}</div><h1>${title}</h1><p>${text}</p>
    ${s && !s.client ? '<div class="note">回呼網址<br><code>https://' + policy.host + "/callback</code></div>" : ""}
    ${warning ? '<p role="alert">' + warning + "</p>" : ""}${button}</main>
    <footer><span>僅限 openid · 不提供錢包地址</span>${s && !s.busy ? form("logout", s.csrf, "離開本站") : ""}</footer>
    </article></body></html>`;
  return new Response(html, { status: warning ? 400 : 200, headers: {
    ...privacy,
    "content-type": "text/html; charset=utf-8",
    "referrer-policy": "same-origin",
    "content-security-policy": "default-src 'none'; style-src 'nonce-" + nonce + "'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" + action
  } });
}

// deploy/private-pilot/session.mjs
var cookie = "__Host-cafecaRP";
var sessionMs = 15 * 6e4;
var exact2 = (o, names) => o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length === names.length && names.every((n) => Object.hasOwn(o, n));
var clientValid = (c) => exact2(c, ["clientId", "secret"]) && /^cl_[\w-]{43}$/.test(c.clientId) && opaque3(c.secret);
var plain = (status, text) => new Response(text, {
  status,
  headers: { ...privacy, "content-type": "text/plain; charset=utf-8" }
});
var back = (location = "/", headers = {}) => new Response(null, {
  status: 303,
  headers: { ...privacy, location, ...headers }
});
var denied = () => new Response(
  '<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>回到機構驗收</title><main><h1>這個步驟已失效</h1><a href="/">回本站首頁確認進度</a></main></html>',
  { status: 403, headers: { ...privacy, "content-type": "text/html; charset=utf-8" } }
);
var expired = () => plain(410, "本次試辦已結束。");
var bad = () => plain(503, "暫時無法安全讀取設定，請聯絡驗收人員。");
var header = (id) => cookie + "=" + id + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + (id ? sessionMs / 1e3 : 0);
var expected = (obj, names) => names.length === obj.size && names.every((k) => obj.getAll(k).length === 1);
var authorized = (req, id) => {
  const cookies = (req.headers.get("cookie") ?? "").split(/;\s*/).filter((k) => k.startsWith(cookie + "="));
  return cookies.length === 1 && cookies[0] === cookie + "=" + id;
};
function packetValid(p, s, policy) {
  const source2 = createHash4("sha256").update(JSON.stringify([
    "cafeca/private-pilot/1",
    s.run,
    "source",
    [policy.issuer, s.client.clientId, "https://" + policy.host + "/callback"]
  ])).digest("hex");
  return exact2(p, ["version", "run", "scope", "source", "kid", "tags"]) && p.version === "private-a/2" && p.run === s.run && p.scope === "openid" && p.source === source2 && opaque3(p.kid) && Array.isArray(p.tags) && p.tags.length === 4 && p.tags.every((t) => exact2(t, ["sub"]) && opaque3(t.sub)) && p.tags[0].sub === p.tags[3].sub && new Set(p.tags.map((t) => t.sub)).size === 3;
}
function callbackValid(u, state, allow, issuer2) {
  const fields = u.searchParams;
  return expected(fields, ["state", "iss", allow ? "code" : "error"]) && fields.get("state") === state && fields.get("iss") === issuer2 && (allow ? opaque3(fields.get("code")) : fields.get("error") === "access_denied");
}
function formData(req, origin) {
  requireOk(req.headers.get("origin") === origin && [null, "same-origin"].includes(req.headers.get("sec-fetch-site")) && req.headers.get("content-type")?.split(";")[0] === "application/x-www-form-urlencoded" && !req.headers.has("content-encoding") && Number(req.headers.get("content-length") ?? "0") <= 512);
  return req.text().then((body) => {
    requireOk(Buffer.byteLength(body) <= 512);
    return new URLSearchParams(body);
  });
}
function waitForStep(s) {
  s.busy = true;
  return new Promise((resolve) => {
    s.resume = () => {
      s.busy = false;
      resolve();
    };
  });
}
function portal(policy, folder, exercise, now = Date.now) {
  const store = privateStore(folder, policy);
  const origin = "https://" + policy.host;
  const redirect = origin + "/callback";
  const failures = [];
  let session = null;
  const live = (s) => s && s === session && s.until > now() && policy.expires > now();
  function end() {
    const s = session;
    session = null;
    if (s) {
      s.key.fill(0);
      s.step?.abort();
      s.resume?.();
      s.client = s.step = null;
    }
  }
  function sweep() {
    if (!live(session)) end();
    else if (session.step && session.step.until <= now()) session.step.abort();
  }
  function rotate(s, to = "/") {
    requireOk(live(s));
    s.sid = token();
    s.csrf = token();
    s.until = Math.min(now() + sessionMs, policy.expires);
    return back(to, { "set-cookie": header(s.sid) });
  }
  function access(code) {
    while (failures.length && failures[0] <= now() - 6e4) failures.shift();
    if (failures.length >= 10) return plain(429, "請稍候一分鐘再試。");
    const key = unlock(policy, code);
    if (!key) {
      failures.push(now());
      return page(policy, null, "進入碼無法使用，請核對站名與進入碼。");
    }
    if (session) {
      key.fill(0);
      return plain(409, "本站已有使用中的驗收頁。請回到原瀏覽器，或等候工作階段到期。");
    }
    try {
      const client = store.read("institution", key);
      const run = store.read("run", key);
      const packet = store.read("packet", key);
      const s = { key, until: now() + sessionMs, client, run, packet };
      requireOk((client === null || clientValid(client)) && (run === null || client && opaque3(run)) && (packet === null || run && packetValid(packet, s, policy)));
      session = s;
      return rotate(s);
    } catch {
      key.fill(0);
      return bad();
    }
  }
  async function start(s, run) {
    let index = 0;
    const institution = { ...s.client, issuer: policy.issuer, redirect };
    const authorize = async (url, label, allow, attempt) => {
      const u = new URL(url);
      requireOk(live(s) && s.busy && !s.step && attempt.scope === "openid" && opaque3(attempt.state) && attempt.redirect === redirect && attempt.issuer === policy.issuer && attempt.clientId === s.client.clientId && u.origin === policy.issuer && !u.username && !u.password && !u.hash && u.pathname === "/authorize" && expected(u.searchParams, ["client_id", "request_uri"]) && u.searchParams.get("client_id") === s.client.clientId && /^urn:ietf:params:oauth:request_uri:[\w-]{43}$/.test(u.searchParams.get("request_uri")) && label === ["A", "B", "C", "A", "A"][index] && allow === index < 4);
      if (!s.run) {
        store.write("run", run, s.key);
        s.run = run;
      }
      const until = Math.min(attempt.expires, now() + 235e3, policy.expires);
      requireOk(until > now());
      const answer = new Promise((done, fail) => {
        s.step = {
          label,
          allow,
          index: index++,
          url,
          state: attempt.state,
          until,
          done,
          abort: () => fail(new Error("CANCELLED"))
        };
      });
      s.resume();
      return answer;
    };
    try {
      const result = await exercise({ institution, authorize }, "openid", run);
      requireOk(live(s) && index === 5 && s.busy && !s.step && packetValid(result, s, policy));
      store.write("packet", result, s.key);
      s.packet = result;
    } catch {
      s.failed = true;
      s.step = null;
    } finally {
      s.resume();
    }
  }
  async function request(req) {
    sweep();
    const u = new URL(req.url);
    if (u.origin !== origin || u.hash || u.username || u.password) return denied();
    const callback = u.pathname === "/callback";
    const s = session;
    const own = live(s) && authorized(req, s.sid);
    if (callback) {
      if (!own || req.method !== "GET" || !s.step?.sent || s.step.until <= now() || s.busy || !callbackValid(u, s.step.state, s.step.allow, policy.issuer)) return back("/invalid");
      const step = s.step;
      s.step = null;
      const moved = waitForStep(s);
      step.done(u.href);
      await moved;
      return live(s) ? rotate(s) : back("/invalid");
    }
    if (policy.expires <= now()) return expired();
    if (u.search) return denied();
    if (req.method === "GET") {
      if (u.pathname === "/invalid") return denied();
      if (u.pathname !== "/") return plain(404, "找不到頁面");
      return page(policy, own ? s : null);
    }
    if (req.method !== "POST") return denied();
    let form2;
    try {
      form2 = await formData(req, origin);
    } catch {
      return denied();
    }
    if (policy.expires <= now()) return expired();
    if (u.pathname === "/access" && expected(form2, ["code"])) return access(form2.get("code"));
    if (!own || !live(s) || !authorized(req, s.sid) || s.busy || !s.csrf || form2.get("csrf") !== s.csrf) return denied();
    const fields = (names) => expected(form2, ["csrf", ...names]);
    if (u.pathname === "/logout" && fields([])) {
      end();
      return back("/", { "set-cookie": header("") });
    }
    if (u.pathname === "/enroll" && !s.client && fields(["client", "secret"])) {
      const client = { clientId: form2.get("client"), secret: form2.get("secret") };
      if (!clientValid(client)) return page(policy, s, "請確認 Client ID 和機構密鑰的格式。");
      store.write("institution", client, s.key);
      s.client = client;
      return rotate(s);
    }
    if (u.pathname === "/download" && s.packet && fields([])) {
      requireOk(packetValid(s.packet, s, policy));
      const filename = "station-" + (policy.label === "甲" ? "a" : "b") + ".json";
      return new Response(JSON.stringify(s.packet), { headers: {
        ...privacy,
        "content-type": "application/json",
        "content-disposition": 'attachment; filename="' + filename + '"'
      } });
    }
    if (!s.client || s.packet) return denied();
    if (u.pathname === "/abandon" && fields([]) && s.step?.sent) {
      const step = s.step;
      s.step = null;
      const stopped = waitForStep(s);
      step.abort();
      await stopped;
      if (!live(s)) return expired();
      s.failed = false;
      return rotate(s);
    }
    if (u.pathname === "/retry" && fields([]) && s.failed) {
      s.failed = false;
      return rotate(s);
    }
    if (u.pathname === "/start" && !s.step && !s.failed && fields(s.run ? [] : ["run"])) {
      const run = s.run ?? form2.get("run");
      if (!opaque3(run)) return page(policy, s, "請確認本輪代號。");
      const moved = waitForStep(s);
      void start(s, run);
      await moved;
      return live(s) ? rotate(s) : expired();
    }
    if (u.pathname === "/next" && fields([]) && s.step && !s.step.sent && s.step.until > now()) {
      s.step.sent = true;
      return rotate(s, s.step.url);
    }
    return denied();
  }
  return { async handle(req) {
    try {
      return await request(req);
    } catch {
      end();
      return new URL(req.url).pathname === "/callback" ? back("/invalid") : bad();
    }
  }, sweep, end };
}

// deploy/private-pilot/runtime.mjs
function plain2(res, status, text) {
  res.writeHead(status, { ...privacy, "content-type": "text/plain; charset=utf-8" });
  res.end(text);
}
async function incoming(req, res, policy, site) {
  const path = req.url;
  const health = req.method === "GET" && (path === "/" || path === "/health");
  if (!policy || path === "/health") return health ? plain2(res, 200, "OK") : plain2(res, 404, "");
  const headers = req.headersDistinct;
  const one = (name, value) => headers[name]?.length === 1 && headers[name][0] === value;
  if (!(one("host", policy.host) && one("x-forwarded-host", policy.host) && one("x-forwarded-proto", "https"))) {
    return plain2(res, health ? 200 : 404, health ? "OK" : "");
  }
  requireOk(["GET", "POST"].includes(req.method) && !headers["transfer-encoding"] && !headers["content-encoding"] && ["origin", "cookie", "content-type", "content-length", "sec-fetch-site"].every((h) => (headers[h]?.length ?? 0) <= 1));
  if (path.length > 1400 || !/^\/(?:[a-z]+|callback\?[a-zA-Z0-9_.~%=&:+-]+)?$/.test(path)) {
    if (path.startsWith("/callback")) {
      res.writeHead(303, { ...privacy, location: "/invalid" });
      return res.end();
    }
    return plain2(res, 404, "");
  }
  const post = req.method === "POST";
  const len = Number(req.headers["content-length"] ?? 0);
  requireOk(Number.isInteger(len) && (post ? len > 0 && len <= 512 : len === 0));
  const pieces = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    requireOk(size <= 512);
    pieces.push(part);
  }
  requireOk(size === len);
  const passed = new Headers();
  for (const name of ["cookie", "origin", "sec-fetch-site", "content-length", "content-type"]) {
    if (req.headers[name]) passed.set(name, req.headers[name]);
  }
  const request = new Request("https://" + policy.host + path, {
    method: req.method,
    headers: passed,
    body: post ? Buffer.concat(pieces) : void 0
  });
  const answer = await site.handle(request);
  res.writeHead(answer.status, Object.fromEntries(answer.headers));
  res.end(Buffer.from(await answer.arrayBuffer()));
}
function serverFor(policy, folder) {
  const site = policy && portal(policy, folder, exerciseInstitution);
  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 1e4, requestTimeout: 2e4 }, (req, res) => {
    incoming(req, res, policy, site).catch(() => {
      if (res.headersSent) res.destroy();
      else if (req.url?.startsWith("/callback")) {
        res.writeHead(303, { ...privacy, location: "/invalid" });
        res.end();
      } else plain2(res, 400, "");
    });
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  const timer = setInterval(() => site?.sweep(), 5e3).unref();
  server.once("close", () => {
    clearInterval(timer);
    site?.end();
  });
  return server;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.umask(63);
  try {
    const server = serverFor(settings(process.env), "/srv/records");
    server.on("error", () => {
      process.stderr.write("LISTEN_UNAVAILABLE\n");
      process.exit(1);
    });
    server.listen(10003, "0.0.0.0");
    process.on("SIGTERM", () => server.close());
  } catch {
    process.stderr.write("PILOT_SETTINGS_REQUIRED\n");
    process.exitCode = 1;
  }
}
export {
  expires,
  gateDigest,
  hosts,
  issuer,
  portal,
  privateStore,
  serverFor,
  settings,
  token,
  unlock
};
