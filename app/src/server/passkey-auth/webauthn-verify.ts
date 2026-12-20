import { p256 } from "@noble/curves/p256";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, decodeAbiParameters, hexToBytes, type Address, type Hex } from "viem";

/**
 * Info: (20261207 - Luphia)
 * WebAuthn（ES256）斷言的鏈下驗證：與合約 WebAuthnLib.verify 規則完全相同，
 * 讓登入與 Passkey 簽章驗證不需要呼叫區塊鏈（計畫 I-1：身分不依賴鏈的可用性）。
 *
 * 規則：rpIdHash 相符、UP 與 UV 旗標、不帶 attested credential data、
 * clientDataJSON 在指定位置含 "type":"webauthn.get" 與 "challenge":"<base64url(challenge)>"、
 * low-s、P-256 簽章對 sha256(authenticatorData ‖ sha256(clientDataJSON))。
 */

export type WebAuthnSig = {
  authenticatorData: Hex;
  clientDataJSON: string;
  challengeIndex: bigint;
  typeIndex: bigint;
  r: Hex;
  s: Hex;
};

const P256_N_DIV_2 = 0x7fffffff800000007fffffffffffffffde737d56d38bcf4279dce5617e3192a8n;
const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;
const TYPE_GET = new TextEncoder().encode('"type":"webauthn.get"');

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function containsAt(hay: Uint8Array, index: number, needle: Uint8Array): boolean {
  if (!Number.isSafeInteger(index) || index < 0 || index + needle.length > hay.length) return false;
  for (let i = 0; i < needle.length; i++) if (hay[index + i] !== needle[i]) return false;
  return true;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function verifyWebAuthn(challenge: Uint8Array, sig: WebAuthnSig, rpIdHash: Hex, qx: Hex, qy: Hex): boolean {
  try {
    const ad = hexToBytes(sig.authenticatorData);
    if (ad.length < 37) return false;
    if (bytesToHex(ad.slice(0, 32)).toLowerCase() !== rpIdHash.toLowerCase()) return false;
    const f = ad[32];
    if ((f & FLAG_UP) === 0 || (f & FLAG_UV) === 0) return false;
    if ((f & FLAG_AT) !== 0) return false;

    const cd = new TextEncoder().encode(sig.clientDataJSON);
    if (!containsAt(cd, Number(sig.typeIndex), TYPE_GET)) return false;
    const expected = new TextEncoder().encode(`"challenge":"${b64url(challenge)}"`);
    if (!containsAt(cd, Number(sig.challengeIndex), expected)) return false;

    const r = BigInt(sig.r);
    const s = BigInt(sig.s);
    if (r === 0n || s === 0n || s > P256_N_DIV_2) return false;

    const h = sha256(concat(ad, sha256(cd)));
    const pub = concat(new Uint8Array([0x04]), hexToBytes(qx), hexToBytes(qy));
    const compact = concat(hexToBytes(sig.r), hexToBytes(sig.s));
    return p256.verify(compact, h, pub, { lowS: true });
  } catch {
    return false;
  }
}

const SIG_TUPLE = {
  type: "tuple",
  components: [
    { name: "keyId", type: "bytes32" },
    {
      name: "sig",
      type: "tuple",
      components: [
        { name: "authenticatorData", type: "bytes" },
        { name: "clientDataJSON", type: "string" },
        { name: "challengeIndex", type: "uint256" },
        { name: "typeIndex", type: "uint256" },
        { name: "r", type: "bytes32" },
        { name: "s", type: "bytes32" },
      ],
    },
  ],
} as const;

/** Info: (20261207 - Luphia) ERC-1271 簽章格式：validator(20 bytes) ‖ abi.encode(SignatureData) */
export function decode1271(signature: Hex): { validator: Address; keyId: Hex; sig: WebAuthnSig } | null {
  try {
    const bytes = hexToBytes(signature);
    if (bytes.length < 20 + 64) return null;
    const validator = bytesToHex(bytes.slice(0, 20)) as Address;
    const [d] = decodeAbiParameters([SIG_TUPLE], bytesToHex(bytes.slice(20)));
    return { validator, keyId: d.keyId, sig: d.sig as WebAuthnSig };
  } catch {
    return null;
  }
}
