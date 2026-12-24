import "server-only";
import { getAddress, type Address, type Hex } from "viem";
import { CHAIN_ID, DEPLOYMENT } from "@/lib/config";
import { decode7739, signedHashFor } from "@/lib/erc7739";
import { keyringFor } from "../keyring-gen";
import { verifyDeviceDigest } from "../authorization";
import { decode1271, type WebAuthnSig } from "./webauthn-verify";
import { getDirectoryKey } from "./key-directory";
import { activeKeysOf, isKeyRevoked } from "./identities";
import { learnKey, syncKeyDirectory } from "./key-sync";

/**
 * Info: (20261211 - Luphia)
 * 帳戶的 Passkey 簽章驗證（取代對鏈上 isValidSignature 的呼叫）。
 *
 * 1. 以鏈下金鑰目錄中的公鑰驗證 WebAuthn 斷言：區塊鏈異常時登入照常。
 * 2. 目錄還沒有這把金鑰（剛新增的裝置）時，才嘗試從鏈上補讀；鏈不可用則回報暫時無法驗證這把新金鑰。
 * 3. 每次驗證都在背景觸發目錄同步（最多每 30 秒一次），讓移除、恢復盡快反映。
 * 4. 簽章格式依身分使用的 KeyringValidator：第一代直接簽 hash；keyring2（ERC-7739）簽重雜湊後的 hash。
 *    已改用 keyring2 的身分不再接受第一代格式（與鏈上相同：第一代已封存）。
 */

export type SignatureResult =
  | { ok: true; keyId: Hex; source: "directory" | "chain" }
  | { ok: false; reason: "malformed" | "unsupported-validator" | "unknown-key" | "invalid" | "key-unavailable" };

export async function verifyAccountSignature(account: Address, hash: Hex, signature: Hex, origin: string): Promise<SignatureResult> {
  void syncKeyDirectory();
  if (!/^0x[0-9a-fA-F]{40,}$/.test(signature)) return { ok: false, reason: "malformed" };
  const expected = await keyringFor(account);
  if (getAddress(`0x${signature.slice(2, 42)}`) !== getAddress(expected)) return { ok: false, reason: "unsupported-validator" };
  let challengeHash: Hex = hash;
  let d: { keyId: Hex; sig: WebAuthnSig } | null;
  if (DEPLOYMENT.keyring2 && getAddress(expected) === getAddress(DEPLOYMENT.keyring2)) {
    const x = decode7739(signature);
    if (!x) return { ok: false, reason: "malformed" };
    const signed = signedHashFor(account, CHAIN_ID, hash, x);
    // Info: (20261211 - Luphia) CAFECA 自己的訊息不會是 Permit 類授權
    if (!signed || signed.isPermit) return { ok: false, reason: "invalid" };
    challengeHash = signed.hash;
    d = x;
  } else {
    d = decode1271(signature);
  }
  if (!d) return { ok: false, reason: "malformed" };

  // Info: (20261207 - Luphia) 資料庫已移除的金鑰：即使鏈上還沒同步也拒絕
  if (await isKeyRevoked(account, d.keyId)) return { ok: false, reason: "unknown-key" };
  // Info: (20261207 - Luphia) 身分登記（資料庫為準）優先，其次是由鏈上同步的金鑰目錄，最後才向鏈補讀
  let key: { qx: string; qy: string; rpIdHash: string } | null = (await activeKeysOf(account))[d.keyId.toLowerCase()] ?? null;
  if (!key) key = await getDirectoryKey(account, d.keyId);
  let source: "directory" | "chain" = "directory";
  if (!key) {
    try {
      if (!(await learnKey(account, d.keyId))) return { ok: false, reason: "unknown-key" };
    } catch {
      return { ok: false, reason: "key-unavailable" };
    }
    key = await getDirectoryKey(account, d.keyId);
    source = "chain";
    if (!key) return { ok: false, reason: "unknown-key" };
  }
  const sig = { ...d.sig, challengeIndex: String(d.sig.challengeIndex), typeIndex: String(d.sig.typeIndex) };
  if (!verifyDeviceDigest(challengeHash, origin, d.keyId, key, sig)) return { ok: false, reason: "invalid" };
  return { ok: true, keyId: d.keyId, source };
}

export const SIGNATURE_ERROR: Record<Exclude<SignatureResult, { ok: true }>["reason"], { status: number; message: string }> = {
  malformed: { status: 400, message: "簽章格式錯誤" },
  "unsupported-validator": { status: 400, message: "不支援的簽章驗證模組" },
  "unknown-key": { status: 401, message: "這把 Passkey 不屬於此帳戶" },
  invalid: { status: 401, message: "簽章驗證失敗" },
  "key-unavailable": { status: 503, message: "這個裝置是新加入的，暫時無法確認；請改用其他已登記的裝置，或稍後再試" },
};
