import "server-only";
import { createHash, createHmac, createPrivateKey, createPublicKey, randomBytes, sign, verify } from "node:crypto";
import { p256 } from "@noble/curves/p256";
import { recoverAddress, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { open, seal } from "../federation/vault";
import { pkcs11DigestSignerByLabel, pkcs11Extractable, pkcs11MacByLabel, pkcs11P256 } from "../keys-pkcs11";
import { check } from "./check";

// Info: (20261222 - Luphia) 只核對離線維護程序持有的服務金鑰，不讀取使用者、代理或 BORG 封存的私鑰。
const purposes = {
  CAFECA_DOCUMENT_STORAGE_KEY: "storage", CAFECA_DOCUMENT_SIGNING_KEY: "ed25519",
  SESSION_SECRET: "secret", CAFECA_RECORD_SECRET: "secret", CAFECA_IDENTITY_VAULT_KEY: "vault",
  CRON_SECRET: "secret", GUARDIAN_SEED: "seed", KYC_SIGNER_KEY: "account", LOGIN_SIGNING_KEY: "p256",
  DISCLOSURE_SIGNING_KEY: "p256", DEPLOYER_PRIVATE_KEY: "account", OPERATOR_PRIVATE_KEY: "account", ANCHOR_PRIVATE_KEY: "account",
  PAYMASTER_SIGNER_KEY: "account", CARD_ISSUER_KEY: "account", VISA_OPERATOR_KEY: "account", MERCHANT_KEY: "account",
  GUARDIAN_ROOT_KEY: "account", BORG_ISSUER_KEY: "account", BORG_RELAYER_KEY: "account", BORG_SECRET: "mac",
  KYC_PAIRWISE_KEY: "retire", AGENT_PAIRWISE_KEY: "retire", KYC_REVIEW_TOKEN: "retire", CAFECA_ADMIN_SETUP: "retire",
} as const;
type Role = keyof typeof purposes;
type Side = "source" | "target";
const roles = Object.keys(purposes) as Role[];
const labels: Partial<Record<Role, string>> = {
  KYC_SIGNER_KEY: "PKCS11_KYC_SIGNER_LABEL", LOGIN_SIGNING_KEY: "PKCS11_LOGIN_LABEL",
  DISCLOSURE_SIGNING_KEY: "PKCS11_DISCLOSURE_LABEL", BORG_ISSUER_KEY: "PKCS11_BORG_ISSUER_LABEL",
  BORG_RELAYER_KEY: "PKCS11_BORG_RELAYER_LABEL", BORG_SECRET: "PKCS11_BORG_MAC_LABEL",
  KYC_PAIRWISE_KEY: "PKCS11_PAIRWISE_LABEL",
};
type Proof = { state: "local" | "hsm" | "absent" | "invalid"; tags: string[] };
const tag = (key: Buffer, value: string) => createHmac("sha256", key).update("CAFECA/service-check/v1/" + value).digest("hex");
const normalize = (raw: string) => /^(?:0x)?[a-f0-9]{64}$/i.test(raw) ? raw.replace(/^0x/i, "").toLowerCase() : raw;
const lifetime = 30 * 60_000;

async function prove(role: Role, key: Buffer, challenge: Buffer): Promise<Proof> {
  const kind = purposes[role];
  const labelName = labels[role];
  const label = labelName && process.env[labelName];
  const raw = process.env[role];
  if (!label && !raw) return { state: "absent", tags: [] };
  check(!(raw && label), "AMBIGUOUS_KEY");
  if (label) check(process.env.KEY_BACKEND === "pkcs11" &&
    !await pkcs11Extractable(kind === "mac" || kind === "retire" ? "hmac" : "ec", label), "HSM_REQUIRED");
  else if (kind !== "retire") {
    check(raw && raw.trim() === raw && normalize(raw).length >= 24 && !/^0+$/.test(normalize(raw)), "KEY_MISSING");
    if (labelName && process.env.KEY_BACKEND === "pkcs11") check(false, "HSM_REQUIRED");
  }
  const tags = raw ? [tag(key, "local/" + normalize(raw))] : [];
  if (kind === "storage") {
    const bytes = Buffer.from(raw!, "base64url");
    check(bytes.length === 32 && !bytes.equals(Buffer.alloc(32)) && bytes.toString("base64url") === raw, "KEY_MISSING");
    tags.push(tag(key, "local/" + bytes.toString("hex")));
  } else if (kind === "ed25519") {
    const bytes = Buffer.from(raw!, "base64url");
    const secret = createPrivateKey({ key: bytes, format: "der", type: "pkcs8" });
    const pub = createPublicKey(secret);
    check(bytes.toString("base64url") === raw && secret.asymmetricKeyType === "ed25519" &&
      verify(null, challenge, pub, sign(null, challenge, secret)), "KEY_MISMATCH");
    tags.push(tag(key, "ed25519/" + pub.export({ type: "spki", format: "der" }).toString("hex")));
  } else if (kind === "account") {
    check(label || /^0x[a-f0-9]{64}$/i.test(raw!), "KEY_MISSING");
    const hash = toHex(challenge);
    const signer = label && pkcs11DigestSignerByLabel(label);
    const local = !signer && privateKeyToAccount(raw as Hex);
    const address = signer ? await signer.address() : local && local.address;
    const signature = signer ? await signer.signDigest(hash) : local && await local.sign({ hash });
    check(address && signature && await recoverAddress({ hash, signature }) === address, "KEY_MISMATCH");
    tags.push(tag(key, "account/" + address.toLowerCase()));
  } else if (kind === "p256") {
    check(label || /^[a-f0-9]{64}$/i.test(raw!), "KEY_MISSING");
    const signer = label && pkcs11P256(labelName!);
    const digest = createHash("sha256").update(challenge).digest();
    const xy = signer && await signer.publicXY();
    const pub = xy ? Buffer.from([4, ...xy.x, ...xy.y]) : Buffer.from(p256.getPublicKey(raw!, false));
    const sig = signer ? await signer.signSha256(challenge) : p256.sign(digest, raw!).toCompactRawBytes();
    check(p256.verify(sig, digest, pub, { lowS: false }), "KEY_MISMATCH");
    tags.push(tag(key, "p256/" + pub.toString("hex")));
  } else if (kind === "mac" || role === "KYC_PAIRWISE_KEY") {
    const probe = "CAFECA/service-check/mac/v1/" + tag(key, "mac");
    const proof = label ? await pkcs11MacByLabel(label).hmacHex(probe)
      : "0x" + createHmac("sha256", raw!).update(probe).digest("hex");
    check(/^0x[a-f0-9]{64}$/i.test(proof), "KEY_MISMATCH");
    tags.push(tag(key, "mac/" + proof.toLowerCase()));
  } else if (kind === "vault") check(/^[a-f0-9]{64}$/i.test(raw!), "KEY_MISSING");
  else if (kind === "seed") check(/^0x[a-f0-9]{64}$/i.test(raw!), "KEY_MISSING");
  return { state: label ? "hsm" : "local", tags };
}

// Info: (20261222 - Luphia) 比對金鑰由此次作業獨立產生。每筆只對固定用途的隨機挑戰作本機自我測試，輸出僅有一次性加密比對標記。
export async function serviceCheckPacket(side: Side, key: Buffer) {
  check(key.length === 32 && !key.equals(Buffer.alloc(32)) &&
    key.toString("base64url") !== process.env.CAFECA_DOCUMENT_STORAGE_KEY &&
    roles.every((role) => !process.env[role] || normalize(process.env[role]!) !== key.toString("hex")), "KEY_REUSED");
  const checks = {} as Record<Role, Proof>;
  const nonce = randomBytes(32);
  for (const role of roles) {
    const challenge = createHash("sha256").update("CAFECA/service-check/v1/" + side + "/" + role).update(nonce).digest();
    try {
      checks[role] = await prove(role, key, challenge);
    } catch {
      checks[role] = { state: "invalid", tags: [] };
    }
  }
  return seal({ at: Date.now(), checks }, "service-check/" + side, key);
}

function inspect(packet: string, key: Buffer, side: Side) {
  const { at, checks } = open<{ at: number; checks: Record<Role, Proof> }>(packet, "service-check/" + side, key);
  check(Number.isSafeInteger(at) && at <= Date.now() && Date.now() - at <= lifetime, "CHECK_EXPIRED");
  check(checks && Object.keys(checks).length === roles.length, "CHECK_INVALID");
  for (const role of roles) {
    const v = checks[role];
    check(v && ["absent", "invalid", "local", "hsm"].includes(v.state) && Array.isArray(v.tags) &&
      v.tags.length <= 2 && (v.tags.length > 0) === ["local", "hsm"].includes(v.state) &&
      v.tags.every((s) => /^[0-9a-f]{64}$/.test(s)), "CHECK_INVALID");
  }
  return checks;
}

export function compareServiceKeys(source: string, target: string, key: Buffer) {
  const a = inspect(source, key, "source");
  const b = inspect(target, key, "target");
  const previous = new Set(Object.values(a).flatMap((v) => v.tags));
  const results = roles.map((role) => {
    const old = a[role];
    const next = b[role];
    const repeated = next.tags.some((v) => previous.has(v) || roles.some((r) => r !== role && b[r].tags.includes(v)));
    const state = repeated ? "reused" : old.state === "invalid" || next.state === "invalid" ? "invalid"
      : purposes[role] === "retire" ? (next.state === "absent" ? "removed_from_config" : "remove_required")
      : next.state === "absent" ? "target_missing" : old.state === "absent" ? "source_unverified" : "changed";
    return { role, source: old.state, target: next.state, state };
  });
  return { results, fullTransfer: false, authorityVerified: false, independentGenerationVerified: false };
}
