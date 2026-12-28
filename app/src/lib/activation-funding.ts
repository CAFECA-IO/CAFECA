import { getAddress, isAddress, zeroAddress, type Address } from "viem";
import { PILOT_CHAIN } from "./config";

export type Funding = { state: "blocked" } | ({
  chainId: number; address: Address; height: number; checkedAt: number;
  balanceWei: string; targetWei: string; shortfallWei: string;
} & (
  { state: "ready" } |
  { state: "mining" | "claiming"; claimableWei: string; until: number } |
  { state: "transfer"; reason: "no-route" | "ended" | "inactive" | "gas" }
));

export const quoteLifetime = 30_000;

// Info: (20261228 - Luphia) 只讓已核對的試辦鏈缺額變成原生幣付款請求。QR 本身沒有到期機制。
export function transferRequest(f: Funding, now: number) {
  if (f.state !== "transfer" || f.chainId !== PILOT_CHAIN || !Number.isSafeInteger(f.checkedAt) ||
    now < f.checkedAt - 5000 || now >= f.checkedAt + quoteLifetime || !isAddress(f.address) || f.address === zeroAddress ||
    ![f.shortfallWei, f.targetWei, f.balanceWei].every(n => /^(0|[1-9][0-9]{0,17})$/.test(n))) return null;
  const value = BigInt(f.shortfallWei);
  if (value <= 0n || BigInt(f.balanceWei) + value !== BigInt(f.targetWei) || BigInt(f.targetWei) > 23_000_000_000_000_000n) return null;
  return "ethereum:" + getAddress(f.address) + "@" + f.chainId + "?value=" + f.shortfallWei;
}
