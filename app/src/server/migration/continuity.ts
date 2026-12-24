import "server-only";
import { backendName } from "../keys";
import { check, type Pair } from "./model";
import { deliver, descriptor, fingerprint, receiveSecret, recipient } from "./receiver";
import { message, peer } from "./transport";

export const borgServiceKeys = ["BORG_ISSUER_KEY", "BORG_RELAYER_KEY", "BORG_SECRET"] as const;
export const isBorgServiceKey = (name: string) => borgServiceKeys.some((role) => role === name);
export const serviceKeys = [
  "DEPLOYER_PRIVATE_KEY",
  "PAYMASTER_SIGNER_KEY",
  "CARD_ISSUER_KEY",
  "VISA_OPERATOR_KEY",
  "MERCHANT_KEY",
  "GUARDIAN_ROOT_KEY",
  "GUARDIAN_SEED",
  ...borgServiceKeys,
  "BORG_OWNER_FACTORY",
] as const;
const allowed = [
  ...serviceKeys,
  "ANCHOR_PRIVATE_KEY",
  "CAFECA_RECORD_SECRET",
  "AGENT_PAIRWISE_KEY",
  "KYC_SIGNER_KEY",
  "DISCLOSURE_SIGNING_KEY",
  "KYC_PAIRWISE_KEY",
] as const;
export type Material = Partial<Record<(typeof allowed)[number], string>>;
type Use = "probe" | "receive";

function scope(p: Pair) {
  check(p.rehearsalOnly && p.side === "target" && p.expires > Date.now(), "REHEARSAL_ONLY", 403);
  return { pin: fingerprint(descriptor(p)), side: p.side };
}
export function keyRecipient(p: Pair, use: string) {
  check(use === "probe" || use === "receive", "INVALID_ACTION", 400);
  return recipient(scope(p), use, process.env.SESSION_SECRET);
}

// Info: (20261221 - Luphia) 僅允許本機後端的明列欄位。不傳送登入、排程或硬體憑證設定。舊版記錄金鑰只以資料用途傳遞。
export function rehearsalMaterial(e: NodeJS.ProcessEnv, sourceOnlyBorg = false): Material {
  check(!e.CAFECA_FEDERATION && !e.CAFECA_IDENTITY_VAULT_KEY, "ROTATION_REQUIRED", 409);
  check(
    (e.KEY_BACKEND ?? "local") === "local" && !Object.keys(e).some((k) => k.startsWith("PKCS11_") && e[k]),
    "HSM_REQUIRED",
  );
  const out: Material = {};
  for (const name of allowed) {
    const value = name === "CAFECA_RECORD_SECRET" ? e[name] || e.SESSION_SECRET : e[name];
    // Info: (20261221 - Luphia) 原站保管的三把金鑰不可由環境設定繞道送驗。工廠地址為公開設定，仍需供目標比對。
    if (sourceOnlyBorg && isBorgServiceKey(name)) {
      check(!value, "BORG_KEY_CONFLICT");
      continue;
    }
    if (value !== undefined) out[name] = value;
  }
  return out;
}

export async function sendKeys(p: Pair, use: Use, sourceOnlyBorg = false) {
  if (!p.rehearsalOnly) return;
  check(p.side === "source" && p.expires > Date.now(), "WRONG_ENVIRONMENT", 403);
  const values = rehearsalMaterial(process.env, sourceOnlyBorg);
  const to = message(await peer(p, "key-recipient", use));
  const text = JSON.stringify(values);
  check(Buffer.byteLength(text) <= 12_288, "SIZE_LIMIT", 413);
  return deliver(to, text);
}

export async function receiveKeys(p: Pair, use: Use, packet: unknown): Promise<Material | undefined> {
  if (!p.rehearsalOnly) {
    check(packet === undefined, "WRONG_ENVIRONMENT", 403);
    return;
  }
  check(backendName() === "local", "HSM_REQUIRED");
  check(packet && typeof packet === "object" && !Array.isArray(packet), "KEY_MISSING");
  const text = await receiveSecret(scope(p), use, packet as Record<string, unknown>, process.env.SESSION_SECRET);
  const values = message(text);
  check(
    Object.entries(values).every(([name, value]) => allowed.some((k) => k === name) && typeof value === "string"),
    "UNKNOWN_KEY",
    400,
  );
  check(typeof values.CAFECA_RECORD_SECRET === "string" && values.CAFECA_RECORD_SECRET.length >= 24, "KEY_MISSING");
  return values as Material;
}
