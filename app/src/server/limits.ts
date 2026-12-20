import "server-only";
import { formatEther, parseEther, zeroAddress, type Address, type Hex } from "viem";
import { DEPLOYMENT } from "@/lib/config";
import { keyringValidatorAbi } from "@/lib/contracts/abis";
import { operatorTx, publicClient } from "./chain";
import { queryEvents, syncIndex } from "./indexer";
import { keyringFor } from "./keyring-gen";

/**
 * Info: (20261214 - Luphia)
 * 交易額度管理（KeyringValidator v2）：只有 limitAdmin 能調升或調降，使用者不能自行修改。
 * 額度只以 BOLT（原生幣，token = address(0)）計價，金額單位為 BOLT（18 位小數）。
 * 測試網 limitAdmin＝營運錢包；正式環境改為多簽，後台只負責產生交易。
 */

export const LIMIT_REASONS: Record<number, string> = { 1: "使用者申請", 2: "風控調降", 3: "實名等級變更", 4: "法遵要求", 5: "啟用 BOLT 預設額度", 255: "其他" };


/** Info: (20260929 - Luphia) 目前部署的 KeyringValidator 是否支援管理者調整（v1 沒有 limitAdmin） */
export async function limitAdmin(): Promise<Address | null> {
  return publicClient.readContract({ address: DEPLOYMENT.keyring, abi: keyringValidatorAbi, functionName: "limitAdmin" }).catch(() => null);
}

export async function limitsOf(account: Address) {
  const kr = await keyringFor(account);
  const [lim, sp, st] = await Promise.all([
    publicClient.readContract({ address: kr, abi: keyringValidatorAbi, functionName: "limits", args: [zeroAddress, account] }),
    publicClient.readContract({ address: kr, abi: keyringValidatorAbi, functionName: "spent", args: [zeroAddress, account] }),
    publicClient.readContract({ address: kr, abi: keyringValidatorAbi, functionName: "accountState", args: [account] }),
  ]);
  const now = Number((await publicClient.getBlock()).timestamp);
  const inWindow = now - Number(sp[1]) < 24 * 3600;
  return {
    initialized: st[2],
    perTx: formatEther(lim[0]),
    daily: formatEther(lim[1]),
    spentToday: inWindow ? formatEther(sp[0]) : "0",
  };
}

export async function limitHistory(account: Address) {
  // Info: (20260929 - Luphia) 伺服器事件索引（P0-d），不再每次從部署區塊掃描
  const krs = [DEPLOYMENT.keyring, ...(DEPLOYMENT.keyring2 ? [DEPLOYMENT.keyring2] : [])];
  const logs = (await Promise.all(krs.map((c) => queryEvents({ names: ["LimitsSetByAdmin"], contract: c, where: { account } })))).flat().sort((a, b) => b.b - a.b || b.li - a.li);
  return logs.map((l) => ({
    block: l.b,
    tx: l.tx,
    perTx: formatEther(BigInt(String(l.a.perTx))),
    daily: formatEther(BigInt(String(l.a.daily))),
    reason: Number(l.a.reason),
    admin: l.a.admin as Address,
  }));
}

export async function setLimitsFor(account: Address, perTx: string, daily: string, reason: number): Promise<Hex> {
  const p = parseEther(perTx);
  const d = parseEther(daily);
  const rc = await operatorTx({ address: await keyringFor(account), abi: keyringValidatorAbi, functionName: "setLimitsFor", args: [account, zeroAddress, p, d, reason] } as never);
  await syncIndex({ force: true }).catch(() => undefined); // Info: (20260929 - Luphia) 讓紀錄立刻出現
  return rc.transactionHash;
}
