import "server-only";
import { encodeFunctionData } from "viem";
import { PILOT_CHAIN } from "@/lib/config";
import { rewardAbi, rewards } from "./funding";
import { claimGas, claimGasPrice } from "./pilot";

// Info: (20261228 - Luphia) 交易欄位全為常數，領款只在專用鏈執行一次。收款人由 StakingManager 決定。
export const claimData = encodeFunctionData({ abi: rewardAbi, functionName: "claim", args: [1] });
export const claimTransaction = {
  chainId: PILOT_CHAIN, type: "eip1559", to: rewards, nonce: 0, value: 0n,
  gas: claimGas, maxFeePerGas: claimGasPrice, maxPriorityFeePerGas: 10_000_000n,
} as const;
