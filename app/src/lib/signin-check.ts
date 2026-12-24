import type { Address, Hex } from "viem";
import { api, publicClient } from "./client";
import { ERC1271_ABI, MAGIC_1271 } from "./signin";

/**
 * Info: (20261224 - Luphia)
 * 本機示範登入的可驗證性（ERC-1271）：網站會以公開 RPC 呼叫錢包合約的 isValidSignature。
 * 錢包合約還沒部署、或簽章的裝置金鑰不在鏈上錢包裡時，網站一定驗不過，
 * 所以錢包在送出前先部署、送出前再自己驗一次，驗不過就不送出並說明原因。
 */

export async function accountDeployed(account: Address): Promise<boolean> {
  const code = await publicClient.getCode({ address: account });
  return !!code && code !== "0x";
}

/** Info: (20261214 - Luphia) 個人錢包還沒部署時請平台部署（工廠不需要使用者簽章，手續費由平台支付） */
export async function ensureAccountDeployed(account: Address): Promise<"exists" | "deployed"> {
  if (await accountDeployed(account)) return "exists";
  await api<{ status: string }>("/api/identity/deploy", {});
  if (!(await accountDeployed(account))) throw new Error("錢包合約部署未完成，請稍後再試");
  return "deployed";
}

/** Info: (20261214 - Luphia) 以網站相同的方式驗證簽章；驗得過回傳 null，否則回傳給使用者的說明 */
export async function whyUnverifiable(account: Address, hash: Hex, signature: Hex, opts: { entity?: boolean } = {}): Promise<string | null> {
  const magic = await publicClient
    .readContract({ address: account, abi: ERC1271_ABI, functionName: "isValidSignature", args: [hash, signature] })
    .catch(() => null);
  if (magic === MAGIC_1271) return null;
  if (!(await accountDeployed(account).catch(() => true)))
    return opts.entity ? "公司帳戶的合約尚未部署，網站無法驗證這次登入。" : "你的錢包合約尚未部署，網站無法驗證這次登入。請稍後再試。";
  if (opts.entity) return "你在這個公司帳戶的成員身分無法在鏈上驗證（可能尚未同步或已被移除），網站無法驗證這次登入。";
  return "這個裝置的金鑰還沒同步到鏈上錢包，或錢包需要重新完成安全升級，網站無法驗證這次登入。請到「安全」頁面處理後再試，或改用建立身分時的裝置登入。";
}
