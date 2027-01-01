import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "crypto";
import { hashMessage, hashTypedData, keccak256, parseSignature, serializeTransaction, type Address, type Hex } from "viem";
import { privateKeyToAccount, privateKeyToAddress, toAccount } from "viem/accounts";
import { env } from "../env";
import type { BorgPermit } from "@/lib/borg-operations";
import { requireCondition as check } from "../activation/trust";
import type { Store } from "../store";
import { backendName, borgIssuer, borgMac, type DigestSigner, type Mac } from "../keys";
import { pkcs11DigestSignerByLabel, pkcs11Generate, pkcs11MacByLabel } from "../keys-pkcs11";
import { productionMode } from "../mode";
import { HttpError } from "../session";
import { read, update, type BorgKeyRef, type BorgOwner, type BorgSettings } from "../store";

/**
 * Info: (20261210 - Luphia)
 * Borg 的三把金鑰（ADR-15）：
 * - secret：主人合約 salt 的推導金鑰（HMAC）。決定所有會員的主人合約地址，一旦有會員使用就不可更換。
 * - issuer：主人身分憑證的發行者（secp256k1）。更換後要請 Borg 平台以 setIssuer 認可新地址。
 * - relayer：代送錢包（secp256k1）。只付手續費；更換前請先把舊錢包的 BOLT 用完或轉回營運金庫。
 *
 * 來源依序：環境變數或其 HSM 標籤（BORG_SECRET／BORG_ISSUER_KEY／BORG_RELAYER_KEY、PKCS11_BORG_*_LABEL）
 * → 管理後台以「產生」按鈕建立的金鑰：KEY_BACKEND=pkcs11 時在 HSM 內產生（不可匯出，只存標籤）；
 *   開發與測試網（local）時在伺服器產生，以 AES-256-GCM 封存在資料庫。正式模式只允許 HSM。
 * 金鑰的值從不回傳給瀏覽器、不寫入稽核紀錄；後台也不提供貼上金鑰的欄位。
 */

export type BorgKey = "secret" | "issuer" | "relayer";
export const ownerSaltInput = (identityId: string) => `cafeca-borg-owner-salt|${identityId.toLowerCase()}`;

const sealKey = () => createHash("sha256").update(`${env.recordSecret()}:borg-key-seal`).digest();
function seal(plain: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", sealKey(), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64url");
}
function unseal(sealed: string) {
  const buf = Buffer.from(sealed, "base64url");
  const d = createDecipheriv("aes-256-gcm", sealKey(), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8");
}

function sealedAllowed(ref: BorgKeyRef) {
  if (ref.source === "sealed" && productionMode()) throw new HttpError(503, "正式模式只允許 HSM 內的 Borg 金鑰，請在 HSM 重新產生");
}

// Info: (20261221 - Luphia) 只在原站核對既有密文、地址和主人合約 salt。解封值不離開此函式，也不提供簽章或任意訊息的 MAC。
export function verifySealedBorgKeys(
  refs: Record<BorgKey, Extract<BorgKeyRef, { source: "sealed" }>>,
  owners: BorgOwner[],
  recordsAndServices: string,
) {
  if (productionMode() || backendName() !== "local") return "SEALED_BORG_KEY";
  try {
    const used = new Set<string>();
    const normalized = recordsAndServices.toLowerCase();
    for (const role of ["secret", "issuer", "relayer"] as const) {
      const ref = refs[role];
      const key = unseal(ref.sealed);
      if (!/^0x[0-9a-f]{64}$/.test(key)) return "BORG_KEY_MISMATCH";
      if (used.has(key) || normalized.includes(key.slice(2)) || recordsAndServices.includes(ref.sealed)) return "BORG_KEY_REUSED";
      used.add(key);
      if (role === "secret") {
        for (const owner of owners) {
          const salt = createHmac("sha256", key).update(ownerSaltInput(owner.account)).digest("hex");
          if (owner.salt.toLowerCase() !== "0x" + salt) return "BORG_OWNER_MISMATCH";
        }
      } else if (privateKeyToAddress(key as Hex).toLowerCase() !== ref.address?.toLowerCase()) return "BORG_KEY_MISMATCH";
    }
  } catch {
    // Info: (20261221 - Luphia) 函式庫錯誤有可能含輸入內容，只回傳固定代碼。
    return "BORG_KEY_MISMATCH";
  }
}

const localSigner = (pk: Hex): DigestSigner => {
  const a = privateKeyToAccount(pk);
  return { backend: "sealed", address: async () => a.address, signDigest: (h) => a.sign({ hash: h }) };
};

/** Info: (20261210 - Luphia) 金鑰從哪裡來（後台顯示用；不含值） */
export async function keySource(k: BorgKey): Promise<{ source: "env" | "hsm-env" | "admin-hsm" | "admin-sealed" | "none"; label?: string; createdAt?: number; createdBy?: string }> {
  if (k === "secret" && (process.env.BORG_SECRET || process.env.PKCS11_BORG_MAC_LABEL)) return { source: process.env.BORG_SECRET ? "env" : "hsm-env" };
  if (k === "issuer" && (process.env.BORG_ISSUER_KEY || process.env.PKCS11_BORG_ISSUER_LABEL)) return { source: process.env.BORG_ISSUER_KEY ? "env" : "hsm-env" };
  if (k === "relayer" && (process.env.BORG_RELAYER_KEY || process.env.PKCS11_BORG_RELAYER_LABEL)) return { source: process.env.BORG_RELAYER_KEY ? "env" : "hsm-env" };
  const ref = (await read()).borgSettings?.keys?.[k];
  if (!ref) return { source: "none" };
  return { source: ref.source === "hsm" ? "admin-hsm" : "admin-sealed", label: ref.source === "hsm" ? ref.label : undefined, createdAt: ref.createdAt, createdBy: ref.createdBy };
}

export async function saltMac(): Promise<Mac | null> {
  if (process.env.BORG_SECRET || process.env.PKCS11_BORG_MAC_LABEL) return borgMac();
  const ref = (await read()).borgSettings?.keys?.secret;
  if (!ref) return null;
  sealedAllowed(ref);
  if (ref.source === "hsm") return pkcs11MacByLabel(ref.label);
  const k = unseal(ref.sealed);
  return { backend: "sealed", hmacHex: async (data) => `0x${createHmac("sha256", k).update(data).digest("hex")}` as Hex };
}

async function signerFor(k: "issuer" | "relayer"): Promise<DigestSigner | null> {
  if (k === "issuer" && (process.env.BORG_ISSUER_KEY || process.env.PKCS11_BORG_ISSUER_LABEL)) return borgIssuer();
  if (k === "relayer") {
    const pk = process.env.BORG_RELAYER_KEY?.trim();
    if (pk) {
      if (!/^0x[0-9a-fA-F]{64}$/.test(pk)) throw new HttpError(503, "BORG_RELAYER_KEY 格式錯誤");
      return localSigner(pk as Hex);
    }
    if (process.env.PKCS11_BORG_RELAYER_LABEL) return pkcs11DigestSignerByLabel(process.env.PKCS11_BORG_RELAYER_LABEL);
  }
  const ref = (await read()).borgSettings?.keys?.[k];
  if (!ref) return null;
  sealedAllowed(ref);
  return ref.source === "hsm" ? pkcs11DigestSignerByLabel(ref.label) : localSigner(unseal(ref.sealed) as Hex);
}

export const issuerSigner = () => signerFor("issuer");

/** Info: (20261210 - Luphia) 代送錢包的 viem 帳戶（HSM 金鑰也能簽交易） */
export async function relayerAccount() {
  const s = await signerFor("relayer");
  if (!s) return null;
  const address = await s.address();
  return toAccount({
    address,
    signMessage: async ({ message }) => s.signDigest(hashMessage(message)),
    signTypedData: async (td) => s.signDigest(hashTypedData(td as Parameters<typeof hashTypedData>[0])),
    signTransaction: async (tx, opts) => {
      const ser = opts?.serializer ?? serializeTransaction;
      const sig = parseSignature(await s.signDigest(keccak256(await ser(tx))));
      return ser(tx, sig);
    },
  });
}

/** Info: (20261210 - Luphia) 產生金鑰（後台「產生」按鈕）：HSM 可用時在 HSM 內產生，否則封存在資料庫；回傳公開的地址（secret 沒有地址） */
export async function generateKey(k: BorgKey, by: string): Promise<{ address?: Address; source: "hsm" | "sealed" }> {
  const useHsm = backendName() === "pkcs11";
  if (!useHsm && productionMode()) throw new HttpError(503, "正式模式需要 HSM（KEY_BACKEND=pkcs11）才能產生金鑰");
  let ref: BorgKeyRef;
  let address: Address | undefined;
  if (useHsm) {
    const label = `cafeca-borg-${k}-${Date.now().toString(36)}`;
    await pkcs11Generate(k === "secret" ? "hmac" : "secp256k1", label);
    if (k !== "secret") address = await pkcs11DigestSignerByLabel(label).address();
    ref = { source: "hsm", label, address, createdAt: Date.now(), createdBy: by };
  } else {
    const secret = `0x${randomBytes(32).toString("hex")}` as Hex;
    if (k !== "secret") address = privateKeyToAccount(secret).address;
    ref = { source: "sealed", sealed: seal(secret), address, createdAt: Date.now(), createdBy: by };
  }
  await update((s) => {
    s.borgSettings ??= {};
    s.borgSettings.keys ??= {};
    s.borgSettings.keys[k] = ref;
    s.borgSettings.updatedAt = Date.now();
    s.borgSettings.updatedBy = by;
  });
  return { address, source: ref.source };
}

// Info: (20270102 - Luphia) 試辦站只接收新增的專用金鑰，續期不換掉原 salt、簽發人或付款人。
export function provisionBorgKeys(s: Store, permit: BorgPermit, incoming: { issuer: unknown; relayer: unknown }, by: string) {
  check(backendName() === "local" && !productionMode(), "BORG_PILOT_KEYS_ONLY", 403);
  const settings = s.borgSettings ??= {};
  const refs = settings.keys ??= {};
  const createdAt = Date.now();
  const used = new Set<string>();
  for (const role of ["relayer", "issuer"] as const) {
    const address = role === "relayer" ? permit.payer : permit.issuer;
    const existing = refs[role];
    if (!address) {
      check(incoming[role] === null, "BORG_KEY_MISMATCH");
      continue;
    }
    check(!existing || (existing.source === "sealed" && incoming[role] === null && existing.address === address),
      "BORG_KEY_CONFLICT");
    const key = existing?.source === "sealed" ? unseal(existing.sealed) : incoming[role];
    check(typeof key === "string" && /^0x[0-9a-f]{64}$/.test(key) && !used.has(key) &&
      privateKeyToAddress(key as Hex) === address, "BORG_KEY_MISMATCH");
    used.add(key);
    if (!existing) refs[role] = { source: "sealed", sealed: seal(key), address, createdAt, createdBy: by };
  }
  if (permit.agents) {
    if (!refs.secret) {
      check(!Object.keys(s.borgOwners ?? {}).length, "BORG_OWNER_MISMATCH");
      refs.secret = { source: "sealed", sealed: seal("0x" + randomBytes(32).toString("hex")), createdAt, createdBy: by };
    }
    const owners = Object.values(s.borgOwners ?? {});
    check(refs.secret.source === "sealed" && refs.issuer?.source === "sealed" && refs.relayer?.source === "sealed" &&
      !verifySealedBorgKeys({ secret: refs.secret, issuer: refs.issuer, relayer: refs.relayer }, owners, ""),
    "BORG_KEY_MISMATCH");
  }
  settings.enabled = false;
  settings.updatedAt = createdAt;
  settings.updatedBy = by;
  return refs;
}

export type { BorgSettings };
