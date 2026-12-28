import "server-only";
import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, generateKeyPairSync, hkdfSync,
  randomBytes, sign, type KeyObject } from "node:crypto";
import { CompactEncrypt, compactDecrypt } from "jose";
import type { Hex } from "viem";
import type { Release } from "./approval";
import type { Vault } from "./managed-wallet";
import { planPin, plans } from "./pilot";
import { unsignedBatch } from "./transactions";
import { exact, hashOf, requireCondition, signedBytes, type Certificate } from "./trust";
import { policyVault, readEntry, writeEntry } from "./web-files";
import { checkMandate, verifyMandate, webPurpose, type Delegate, type Mandate, type WebMandate } from "./web-mandate";

export type Governance = Record<string, Hex[]>;
export type Commission = { certificate: Mandate; sealed: string };
export type Recipient = Delegate & { publicKey: string };
type Authority = { signer: KeyObject; recipient: KeyObject };
type Box = { iv: string; tag: string; ciphertext: string };

function context(v: Vault, r: Release) {
  requireCondition(v.role === "deploy" && v.wrap.length === 32 && v.anchor === r.anchor, "WEB_VAULT");
  const aad = Buffer.from(JSON.stringify(["CAFECA/web-v1", v.anchor, hashOf(r)]));
  const key = Buffer.from(hkdfSync("sha256", v.wrap, aad, "CAFECA/authority/1", 32));
  return { key, aad };
}

const serializeKey = (key: KeyObject) => key.export({ format: "der", type: "pkcs8" }).toString("base64");
const parseKey = (der: string) => createPrivateKey({ key: Buffer.from(der, "base64"), type: "pkcs8", format: "der" });
const boxFile = (r: Release) => "authority-" + hashOf(r) + ".json";
export const packageFile = (r: Release) => "package-" + hashOf(r) + ".json";

function identity(a: Authority): Recipient {
  const publicKey = createPublicKey(a.recipient).export({ format: "der", type: "spki" }).toString("base64url");
  return { signer: createPublicKey(a.signer).export({ format: "jwk" }).x!, recipient: hashOf(publicKey), publicKey };
}

// Info: (20261228 - Luphia) 隔離端的短期鑰匙只對應本版授權，換版不覆寫舊資料。部署錢包本身不簽工單或證明。
export function provisionAuthority(v: Vault, r: Release) {
  const { key, aad } = context(v, r);
  const a = { signer: generateKeyPairSync("ed25519").privateKey,
    recipient: generateKeyPairSync("rsa", { modulusLength: 3072 }).privateKey };
  const content = Buffer.from(JSON.stringify([serializeKey(a.signer), serializeKey(a.recipient)]));
  try {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(content), cipher.final()]).toString("base64");
    writeEntry(policyVault(), boxFile(r), { iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext }, true);
    const result = identity(openAuthority(v, r));
    requireCondition(hashOf(result) === hashOf(identity(a)), "WEB_VAULT");
    return result;
  } finally { content.fill(0); key.fill(0); }
}

function openAuthority(v: Vault, r: Release): Authority {
  const box = readEntry<Box>(policyVault(), boxFile(r));
  exact(box, "iv tag ciphertext");
  const { key, aad } = context(v, r);
  try {
    const c = createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "hex"));
    c.setAAD(aad);
    c.setAuthTag(Buffer.from(box.tag, "hex"));
    const plain = c.update(Buffer.from(box.ciphertext, "base64"));
    try {
      requireCondition(!c.final().length, "WEB_VAULT");
      const [signer, recipient] = JSON.parse(plain.toString("utf8"));
      return { signer: parseKey(signer), recipient: parseKey(recipient) };
    } finally { plain.fill(0); }
  } finally { key.fill(0); }
}

export const recipientOf = (v: Vault, r: Release) => identity(openAuthority(v, r));

export async function checkGovernance(m: WebMandate, signatures: Governance) {
  const { wallet } = plans(m.plan);
  requireCondition(hashOf(signatures) === m.governance && Object.keys(signatures).length === 6, "WEB_GOVERNANCE");
  await unsignedBatch(wallet, 0, m.plan.chainId, signatures);
}

const contents = (m: WebMandate) => hashOf({ ...m, envelope: null });

// Info: (20261228 - Luphia) 發布端核實六項操作的目標、內容、順序及兩席簽章，再用隔離端公開金鑰封裝。外層不含任何可執行的治理簽章。
export async function sealGovernance(r: Release, m: WebMandate, publicKey: string, signatures: Governance) {
  checkMandate(m, r);
  requireCondition(hashOf(publicKey) === m.recipient, "WEB_RECIPIENT");
  const recipient = createPublicKey({ key: Buffer.from(publicKey, "base64url"), format: "der", type: "spki" });
  requireCondition(recipient.asymmetricKeyType === "rsa" && recipient.asymmetricKeyDetails?.modulusLength === 3072, "WEB_RECIPIENT");
  await checkGovernance(m, signatures);
  const plain = Buffer.from(JSON.stringify({ mandate: contents(m), signatures }));
  try {
    return await new CompactEncrypt(plain).setProtectedHeader({ alg: "RSA-OAEP-256", enc: "A256GCM", kid: m.recipient })
      .encrypt(recipient);
  } finally { plain.fill(0); }
}

function checkedPackage(v: Vault, r: Release, pkg: Commission) {
  exact(pkg, "certificate sealed");
  const m = verifyMandate(pkg.certificate, r), a = openAuthority(v, r);
  const info = identity(a);
  requireCondition(info.signer === m.signer && info.recipient === m.recipient && typeof pkg.sealed === "string" &&
    hashOf(pkg.sealed) === m.envelope && pkg.sealed.length <= 32_768 && pkg.sealed.split(".").length === 5, "WEB_RECIPIENT");
  return { m, a };
}

export function installAuthority(v: Vault, r: Release, pkg: Commission) {
  const { m } = checkedPackage(v, r, pkg);
  writeEntry(policyVault(), packageFile(r), pkg, true);
  requireCondition(hashOf(readEntry(policyVault(), packageFile(r))) === hashOf(pkg), "WEB_VAULT");
  return { pin: planPin(m.plan), digest: hashOf(m) };
}

export function openCommission(v: Vault, r: Release, expected: WebMandate) {
  const pkg = readEntry<Commission>(policyVault(), packageFile(r));
  requireCondition(pkg, "WEB_NOT_PROVISIONED");
  const { m, a } = checkedPackage(v, r, pkg);
  requireCondition(hashOf(m) === hashOf(expected), "WEB_AUTHORITY_MISMATCH");
  return {
    certify<T>(purpose: "deployment" | "contracts" | "owner" | "dispatch", body: T): Certificate<T> {
      requireCondition(Date.now() < m.expires, "WEB_EXPIRED");
      return { body, proofs: [sign(null, signedBytes(webPurpose(purpose), body), a.signer).toString("base64url")] };
    },
    async governance() {
      const opened = await compactDecrypt(pkg.sealed, a.recipient, {
        keyManagementAlgorithms: ["RSA-OAEP-256"], contentEncryptionAlgorithms: ["A256GCM"],
      });
      try {
        const value = JSON.parse(Buffer.from(opened.plaintext).toString("utf8"));
        exact(value, "mandate signatures");
        requireCondition(opened.protectedHeader.kid === m.recipient && value.mandate === contents(m), "WEB_GOVERNANCE");
        const signatures = value.signatures as Governance;
        await checkGovernance(m, signatures);
        return signatures;
      } finally { opened.plaintext.fill(0); }
    },
  };
}
