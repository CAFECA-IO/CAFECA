import "server-only";
import { createHash, randomBytes } from "crypto";
import { p256 } from "@noble/curves/p256";
import { getAddress, keccak256, encodeAbiParameters, type Address, type Hex } from "viem";
import { productionMode } from "../mode";
import { read } from "../store";
import { accountsOfKey } from "../indexer";
import { directoryOf } from "./key-directory";
import { identitiesOfKey, isKeyRevoked } from "./identities";

/**
 * Info: (20261207 - Luphia)
 * 以此裝置的 Passkey 登入（不讀區塊鏈）：
 * 由 WebAuthn 簽章還原公鑰，到資料庫（鏈下金鑰目錄＋本機事件索引）找身分。
 * ECDSA 還原會得到兩個候選公鑰；資料庫只認得其中一個時即可確定，否則請使用者再簽一次、取兩次的交集。
 */

export type DeviceAssertion = {
  credentialId: string;
  authenticatorData: string; // Info: (20261207 - Luphia) base64url
  clientDataJSON: string; // Info: (20261207 - Luphia) base64url
  signature: string; // Info: (20261207 - Luphia) base64url（DER）
};

export type RecoveredKey = { qx: Hex; qy: Hex; keyId: Hex };

const b64 = (s: string) => Buffer.from(s, "base64url");
const hex32 = (n: bigint) => ("0x" + n.toString(16).padStart(64, "0")) as Hex;

export function keyIdOf(qx: Hex, qy: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [qx, qy]));
}

export function newChallenge(): string {
  return randomBytes(32).toString("base64url");
}

export function expectedOrigin(req: Request): string | null {
  const pub = process.env.PUBLIC_ORIGIN?.replace(/\/+$/, "");
  if (productionMode()) return pub ?? null;
  return req.headers.get("origin") ?? pub ?? null;
}

/** Info: (20261207 - Luphia) 驗證斷言格式、挑戰、來源、使用者驗證，並還原候選公鑰（每個候選都能驗過這個簽章） */
export function recoverFromAssertion(a: DeviceAssertion, challenge: string, origin: string) {
  const auth = b64(a.authenticatorData);
  const cdRaw = b64(a.clientDataJSON);
  const cd = JSON.parse(cdRaw.toString("utf8")) as { type?: string; challenge?: string; origin?: string };
  if (cd.type !== "webauthn.get" || cd.challenge !== challenge) throw new Error("challenge 不符");
  if (cd.origin !== origin) throw new Error("來源網址不符");
  if (auth.length < 37 || !auth.subarray(0, 32).equals(createHash("sha256").update(new URL(origin).hostname).digest())) throw new Error("rpId 不符");
  if ((auth[32] & 0x05) !== 0x05) throw new Error("需要使用者驗證（指紋、臉部或 PIN）");
  const digest = createHash("sha256").update(Buffer.concat([auth, createHash("sha256").update(cdRaw).digest()])).digest();
  const sig = p256.Signature.fromDER(b64(a.signature).toString("hex"));
  const keys: RecoveredKey[] = [];
  for (const bit of [0, 1]) {
    try {
      const pt = sig.addRecoveryBit(bit).recoverPublicKey(digest);
      const qx = hex32(pt.x);
      const qy = hex32(pt.y);
      if (!p256.verify(sig.toCompactRawBytes(), digest, pt.toRawBytes(false), { lowS: false })) continue;
      keys.push({ qx, qy, keyId: keyIdOf(qx, qy) });
    } catch {
      /* Info: (20261207 - Luphia) 這個還原位元沒有對應的點 */
    }
  }
  return {
    keys,
    rpIdHash: ("0x" + auth.subarray(0, 32).toString("hex")) as Hex,
    backupEligible: (auth[32] & 0x08) !== 0,
  };
}

/** Info: (20261207 - Luphia) 在資料庫找擁有這把金鑰的身分：鏈下金鑰目錄優先，再查本機事件索引（都不連區塊鏈） */
export async function accountsForKey(k: RecoveredKey): Promise<Address[]> {
  const out = new Set<string>();
  // Info: (20261207 - Luphia) 身分登記（資料庫為準）優先
  for (const a of await identitiesOfKey(k.keyId, k.qx, k.qy)) out.add(getAddress(a));
  if (out.size) return [...out] as Address[];
  const dir = directoryOf(await read());
  for (const [account, keys] of Object.entries(dir)) {
    const e = keys[k.keyId.toLowerCase()];
    if (e && e.qx.toLowerCase() === k.qx.toLowerCase() && e.qy.toLowerCase() === k.qy.toLowerCase()) out.add(getAddress(account));
  }
  for (const a of await accountsOfKey(k.keyId).catch(() => [] as Address[])) out.add(getAddress(a));
  // Info: (20261207 - Luphia) 使用者已在資料庫移除的金鑰（鏈上尚未同步）不能再登入
  const ok: Address[] = [];
  for (const a of out) if (!(await isKeyRevoked(a as Address, k.keyId))) ok.push(a as Address);
  return ok;
}
