import "server-only";
import { directoryValue } from "@/server/activation/directory-material";
import { createHmac } from "crypto";
import { secp256k1 } from "@noble/curves/secp256k1";
import { p256 } from "@noble/curves/p256";
import { hashTypedData, recoverAddress, serializeSignature, toHex, type Address, type Hex, type TypedDataDefinition } from "viem";
import { privateKeyToAccount, publicKeyToAddress } from "viem/accounts";
import { pkcs11DigestSigner, pkcs11Mac, pkcs11P256 } from "./keys-pkcs11";

/**
 * Info: (20261224 - Luphia)
 * 伺服器金鑰介面（規格 §16.6 P3-A1）：簽章一律透過這裡，之後改用 KMS／HSM 只需要新增一個實作。
 *
 *   kycSigner()        secp256k1：Attested／Suspended／Revoked、KycCredential（EIP-712）
 *   disclosureSigner() P-256：資料調閱資料包的 ES256 JWS
 *   loginSigner()      P-256 機構登入簽章，與調閱分開
 *   pairwiseMac()      僅供本機示範，私密登入的同人代號由加密目錄指派
 *
 * KEY_BACKEND=local（預設）從 .env.local 讀金鑰；KEY_BACKEND=pkcs11 使用 HSM（keys-pkcs11.ts）；其他實作在 BACKENDS 註冊。
 * KMS 回傳的 secp256k1 簽章通常是 DER 且可能是 high-s，請用 secp256k1FromDer 轉成 OpenZeppelin ECDSA 接受的 65 bytes。
 */

export interface DigestSigner {
  readonly backend: string;
  address(): Promise<Address>;
  /** Info: (20260930 - Luphia) 對 32-byte digest 簽章，回傳 r‖s‖v（low-s） */
  signDigest(digest: Hex): Promise<Hex>;
}
export interface P256Signer {
  readonly backend: string;
  publicXY(): Promise<{ x: Uint8Array; y: Uint8Array }>;
  /** Info: (20260930 - Luphia) 對 SHA-256(data) 簽章，回傳 64 bytes r‖s（JWS ES256 格式） */
  signSha256(data: Uint8Array): Promise<Uint8Array>;
}
export interface Mac {
  readonly backend: string;
  hmacHex(data: string): Promise<Hex>;
}

type Backend = {
  kycSigner(slot: "current" | "next"): DigestSigner;
  disclosureSigner(): P256Signer | null;
  pairwiseMac(slot: "current" | "next"): Mac | null;
  /** Info: (20261210 - Luphia) Borg 主人身分憑證的發行者金鑰（secp256k1，ADR-15） */
  borgIssuer(): DigestSigner | null;
  /** Info: (20261210 - Luphia) Borg 主人合約 salt 與工作階段金鑰的推導金鑰 */
  borgMac(): Mac | null;
};

// Info: (20260930 - Luphia) ───────────────────────── local：金鑰在 .env.local ─────────────────────────

type LocalValues = Readonly<Record<string, string | undefined>>;

function localDigestSigner(envName: string, source: LocalValues = process.env): DigestSigner {
  const pk = source[envName] as Hex | undefined;
  if (!pk || !/^0x[0-9a-fA-F]{64}$/.test(pk)) throw new Error(`缺少環境變數 ${envName}`);
  const acct = privateKeyToAccount(pk);
  return { backend: "local", address: async () => acct.address, signDigest: (h) => acct.sign({ hash: h }) };
}

function localP256(envName: string, source: LocalValues = process.env): P256Signer | null {
  const hex = source[envName];
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  const d = Buffer.from(hex, "hex");
  const pub = p256.getPublicKey(d, false);
  return {
    backend: "local",
    publicXY: async () => ({ x: pub.slice(1, 33), y: pub.slice(33) }),
    signSha256: async (data) => p256.sign(data, d, { prehash: true, lowS: false }).toCompactRawBytes(),
  };
}

function localMac(envName: string, source: LocalValues = process.env): Mac | null {
  const k = source[envName];
  if (!k) return null;
  return { backend: "local", hmacHex: async (data) => `0x${createHmac("sha256", k).update(data).digest("hex")}` as Hex };
}

// Info: (20261221 - Luphia) 演練用的簽章者僅限於單次稽核，不改寫常駐程序或背景工作的金鑰。
export function rehearsalSigners(source: LocalValues) {
  return {
    signer: localDigestSigner("KYC_SIGNER_KEY", source),
    disclosure: localP256("DISCLOSURE_SIGNING_KEY", source),
    pairwise: localMac("KYC_PAIRWISE_KEY", source),
  };
}

const local: Backend = {
  kycSigner: (slot) => localDigestSigner(slot === "next" ? "NEXT_KYC_SIGNER_KEY" : "KYC_SIGNER_KEY"),
  disclosureSigner: () => localP256("DISCLOSURE_SIGNING_KEY"),
  pairwiseMac: (slot) => localMac(slot === "next" ? "NEXT_KYC_PAIRWISE_KEY" : "KYC_PAIRWISE_KEY"),
  borgIssuer: () => (process.env.BORG_ISSUER_KEY ? localDigestSigner("BORG_ISSUER_KEY") : null),
  borgMac: () => localMac("BORG_SECRET"),
};

/** Info: (20261004 - Luphia) PKCS#11 HSM（KEY_BACKEND=pkcs11，見 keys-pkcs11.ts） */
const pkcs11: Backend = {
  kycSigner: (slot) => pkcs11DigestSigner(slot === "next" ? "PKCS11_NEXT_KYC_SIGNER_LABEL" : "PKCS11_KYC_SIGNER_LABEL"),
  disclosureSigner: () => pkcs11P256("PKCS11_DISCLOSURE_LABEL"),
  pairwiseMac: (slot) => pkcs11Mac(slot === "next" ? "PKCS11_NEXT_PAIRWISE_LABEL" : "PKCS11_PAIRWISE_LABEL"),
  borgIssuer: () => (process.env.PKCS11_BORG_ISSUER_LABEL ? pkcs11DigestSigner("PKCS11_BORG_ISSUER_LABEL") : null),
  borgMac: () => pkcs11Mac("PKCS11_BORG_MAC_LABEL"),
};

/** Info: (20260930 - Luphia) 新增 KMS／HSM 實作時在這裡註冊（例如 "aws-kms": awsKmsBackend） */
const BACKENDS: Record<string, Backend> = { local, pkcs11 };

/** Info: (20261004 - Luphia) current 用 KEY_BACKEND；next（切換時的下一把）可用 KEY_BACKEND_NEXT 指定不同實作，例如從 local 換到 pkcs11 */
function backend(slot: "current" | "next" = "current"): Backend {
  const name = (slot === "next" ? process.env.KEY_BACKEND_NEXT : undefined) ?? process.env.KEY_BACKEND ?? "local";
  const b = BACKENDS[name];
  if (!b) throw new Error(`KEY_BACKEND=${name} 尚未實作（可用：${Object.keys(BACKENDS).join("、")}）`);
  return b;
}

export const kycSigner = (slot: "current" | "next" = "current") => backend(slot).kycSigner(slot);
export const disclosureSigner = () => backend().disclosureSigner();
// Info: (20261222 - Luphia) 登入、調閱與鏈上資格使用不同的簽章用途。可先發布下一版登入公鑰。
export function loginSigner(next = false) {
  if (backendName() === "pkcs11") {
    const label = next ? "PKCS11_NEXT_LOGIN_LABEL" : "PKCS11_LOGIN_LABEL";
    return process.env[label] ? pkcs11P256(label) : null;
  }
  if (backendName() !== "local" || process.env.CAFECA_MODE === "production") return null;
  return next ? localP256("NEXT_LOGIN_SIGNING_KEY") :
    localP256("LOGIN_SIGNING_KEY", { LOGIN_SIGNING_KEY: directoryValue("LOGIN_SIGNING_KEY") });
}
export const pairwiseMac = (slot: "current" | "next" = "current") => backend(slot).pairwiseMac(slot);
export const borgIssuer = () => backend().borgIssuer();
export const borgMac = () => backend().borgMac();
export const backendName = (slot: "current" | "next" = "current") => (slot === "next" ? process.env.KEY_BACKEND_NEXT : undefined) ?? process.env.KEY_BACKEND ?? "local";

/** Info: (20260930 - Luphia) EIP-712 簽章（KycCredential）：先算 digest，再交給簽章者 */
export async function signTypedDataWith(s: DigestSigner, td: TypedDataDefinition): Promise<Hex> {
  return s.signDigest(hashTypedData(td));
}

/**
 * Info: (20260930 - Luphia)
 * KMS 常見的 DER 簽章 → 65 bytes r‖s‖v：s 正規化為 low-s，v 以還原位址比對決定。
 * OpenZeppelin ECDSA 會拒絕 high-s，KMS 不保證 low-s，所以一定要經過這一步。
 */
export async function secp256k1FromDer(der: Uint8Array, digest: Hex, expected: Address): Promise<Hex> {
  const sig = secp256k1.Signature.fromDER(der).normalizeS();
  for (const v of [27, 28]) {
    const out = serializeSignature({ r: toHex(sig.r, { size: 32 }), s: toHex(sig.s, { size: 32 }), v: BigInt(v) });
    if ((await recoverAddress({ hash: digest, signature: out })).toLowerCase() === expected.toLowerCase()) return out;
  }
  throw new Error("KMS 簽章無法還原成預期的簽章者位址");
}

/** Info: (20260930 - Luphia) 由 KMS 回傳的公鑰（SPKI 結尾的 65 bytes 未壓縮點）推算以太坊位址 */
export function addressFromPublicKey(uncompressed: Uint8Array): Address {
  const pt = secp256k1.ProjectivePoint.fromHex(uncompressed.slice(-65));
  return publicKeyToAddress(toHex(pt.toRawBytes(false)));
}
