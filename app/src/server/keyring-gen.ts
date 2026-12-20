import "server-only";
import { getAddress, type Address } from "viem";
import { DEPLOYMENT } from "@/lib/config";
import { keyringValidator2Abi } from "@/lib/contracts/abis";
import { publicClient } from "./chain";
import { read, update } from "./store";

/**
 * Info: (20261211 - Luphia)
 * 身分目前使用的 KeyringValidator（docs/erc7739-deploy.md）：
 * - 沒有部署 keyring2：一律第一代
 * - 身分種類 v3（factory3 建立）：keyring2
 * - 第一代身分：鏈上已安裝 keyring2（遷移）→ keyring2，並記在資料庫（之後鏈不可用時也不會退回接受第一代簽章）
 */
const checked = new Map<string, number>();
const RECHECK_MS = 60_000;

export async function keyringFor(account: Address): Promise<Address> {
  const k2 = DEPLOYMENT.keyring2;
  if (!k2) return DEPLOYMENT.keyring;
  const key = account.toLowerCase();
  const id = (await read()).identities?.[key];
  if (id?.factoryKind === "v3" || id?.keyring2At) return k2;
  const last = checked.get(key) ?? 0;
  if (Date.now() - last < RECHECK_MS) return DEPLOYMENT.keyring;
  checked.set(key, Date.now());
  const st = await publicClient.readContract({ address: k2, abi: keyringValidator2Abi, functionName: "accountState", args: [account] }).catch(() => null);
  if (st?.[2]) {
    await markKeyring2(account);
    return k2;
  }
  return DEPLOYMENT.keyring;
}

/** Info: (20261211 - Luphia) 觀察到第一代身分已安裝 keyring2（索引器或錢包回報後確認鏈上狀態） */
export async function markKeyring2(account: Address) {
  await update((s) => {
    const id = s.identities?.[account.toLowerCase()];
    if (id && !id.keyring2At) id.keyring2At = Date.now();
  });
}

export const isKeyring2 = (a: string) => !!DEPLOYMENT.keyring2 && getAddress(a) === getAddress(DEPLOYMENT.keyring2);

/** Info: (20261211 - Luphia) 與身分的 keyring 配對的 RecoveryValidator */
export async function recoveryFor(account: Address): Promise<Address> {
  const k = await keyringFor(account);
  return isKeyring2(k) && DEPLOYMENT.recovery2 ? DEPLOYMENT.recovery2 : DEPLOYMENT.recovery;
}

/** Info: (20261211 - Luphia) 清除「尚未遷移」的快取（升級步驟完成後立即重新判斷） */
export function forgetKeyringCheck(account: Address) {
  checked.delete(account.toLowerCase());
}
