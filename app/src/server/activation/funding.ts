import "server-only";
import { getAddress, isAddressEqual, parseAbi, parseEventLogs, type Address, type Hex, type PublicClient } from "viem";
import { PILOT_CHAIN } from "@/lib/config";
import type { Funding } from "@/lib/activation-funding";
import { claimBudget, claimGasPrice, pilotLimits, type PilotPolicy } from "./pilot";
import { program } from "./program";
import { requireCondition } from "./trust";

export const staking = getAddress("0xb017000000000000000000000000000000000001");
export const rewards = getAddress("0xb017000000000000000000000000000000000003");
export const rewardAbi = parseAbi([
  "function validator(uint32 id) view returns (address owner,address feeRecipient,uint256 stake,uint8 status,uint64 exitEpoch,bytes pubkey)",
  "function rewards(uint32 id) view returns (uint256)",
  "function claim(uint32 id) returns (uint256)",
  "event Claimed(uint32 indexed id,address to,uint256 amount)",
]);
export type FundingHead = { height: number; hash: Hex };
export type FundingPhase = "wallet" | "owner";

async function inspectAccount(client: PublicClient, address: Address, blockNumber: bigint) {
  const [balance, latest, confirmed, pending, code] = await Promise.all([
    client.getBalance({ address, blockNumber }), client.getBalance({ address, blockTag: "latest" }),
    client.getTransactionCount({ address, blockNumber }), client.getTransactionCount({ address, blockTag: "pending" }),
    client.getCode({ address, blockNumber }),
  ]);
  requireCondition((!code || code === "0x") && latest === balance && balance >= 0n, "BALANCE_CHANGED");
  return { balance, confirmed, pending };
}

// Info: (20261228 - Luphia) 同鏈換版只接受已結算的原領獎收據。先核對交易、付款者、事件與區塊，不能藉換版取得第二筆代付。
async function settledReward(client: PublicClient, p: PilotPolicy, height: bigint) {
  const m = p.mining;
  if (!m?.claimed) return;
  const { claimData, claimTransaction } = await import("./mining-transaction");
  const hash = m.claimed as Hex;
  const [tx, rc] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]);
  const block = await client.getBlock({ blockNumber: rc.blockNumber });
  requireCondition(rc.status === "success" && rc.transactionHash === hash && rc.blockNumber <= height &&
    block.hash === rc.blockHash && tx.blockHash === rc.blockHash && tx.blockNumber === rc.blockNumber &&
    tx.hash === hash && tx.type === "eip1559" && tx.chainId === p.chainId && tx.nonce === 0 && tx.value === 0n &&
    tx.input === claimData && tx.to && isAddressEqual(tx.to, rewards) && isAddressEqual(tx.from, m.sponsor) &&
    tx.gas === claimTransaction.gas && tx.maxFeePerGas === claimTransaction.maxFeePerGas &&
    tx.maxPriorityFeePerGas === claimTransaction.maxPriorityFeePerGas && rc.gasUsed * rc.effectiveGasPrice <= claimBudget,
  "RECONCILE_REWARD");
  const events = parseEventLogs({ abi: rewardAbi, eventName: "Claimed", logs: rc.logs.filter(log => isAddressEqual(rewards, log.address)) });
  requireCondition(events.length === 1 && events[0].args.id === m.seat && events[0].args.amount > 0n &&
    isAddressEqual(events[0].args.to, p.wallet.roles.deployer), "REWARD_NOT_RECEIVED");
}

// Info: (20261228 - Luphia) 不從網頁接受地址、鏈或金額。未派送前預留兩批的最高支出，第二批只看還沒使用的一批。
export async function inspectFunding(client: PublicClient, p: PilotPolicy, phase: FundingPhase, head: FundingHead): Promise<Funding> {
  const address = getAddress(p.wallet.roles.deployer);
  const blockNumber = BigInt(head.height);
  const [chainId, genesis, block, deployer] = await Promise.all([
    client.getChainId(), client.getBlock({ blockNumber: 0n }), client.getBlock({ blockNumber }),
    inspectAccount(client, address, blockNumber),
  ]);
  const now = Date.now();
  const time = Number(block.timestamp) * 1000;
  requireCondition(chainId === PILOT_CHAIN && chainId === p.chainId && genesis.hash === p.genesis && block.number === blockNumber &&
    head.height > 0 && block.hash === head.hash && now - time <= 60_000 && time - now <= 5000, "CHAIN_NOT_FRESH");
  requireCondition(deployer.confirmed === p[phase].nonce && deployer.pending === deployer.confirmed, "RECONCILE_NONCE");
  await settledReward(client, p, blockNumber);
  const { maximum, orders } = pilotLimits(p);
  const targetWei = phase === "wallet" ? maximum : orders[1].maximum;
  const balance = deployer.balance;
  const remaining = BigInt(targetWei) - balance;
  const info = { address, chainId, height: head.height, checkedAt: now, targetWei, balanceWei: String(balance),
    shortfallWei: remaining > 0n ? String(remaining) : "0" };
  if (remaining <= 0n) return { ...info, state: "ready" };

  // Info: (20261228 - Luphia) 先排除地址已佔用或部署中途停下。此時即使餘額很低也不能要求補款。
  const steps = (phase === "wallet" ? [p.wallet, p.owner] : [p.owner]).flatMap(q => program(q, chainId).steps);
  const created = steps.flatMap(s => s.created ? [s.created] : []);
  for (let n = 0; n < created.length; n += 6) {
    await Promise.all(created.slice(n, n + 6).map(async dest => {
      const [nonce, code] = await Promise.all([client.getTransactionCount({ address: dest, blockTag: "pending" }),
        client.getCode({ address: dest, blockNumber })]);
      requireCondition(nonce === 0 && (!code || code === "0x"), "CREATE_OCCUPIED");
    }));
  }
  const m = p.mining;
  if (m?.claimed) return { state: "blocked" };
  if (!m) return { ...info, state: "transfer", reason: "no-route" };
  const [seat, amount, sponsor] = await Promise.all([
    client.readContract({ address: staking, abi: rewardAbi, functionName: "validator", args: [m.seat], blockNumber }),
    client.readContract({ address: rewards, abi: rewardAbi, functionName: "rewards", args: [m.seat], blockNumber }),
    inspectAccount(client, m.sponsor, blockNumber),
  ]);
  const [owner, recipient, stake, status] = seat;
  requireCondition(isAddressEqual(owner, m.owner) && isAddressEqual(recipient, address) && status >= 1 && status <= 4 &&
    sponsor.confirmed === 0 && sponsor.pending === 0, "RECONCILE_REWARD");
  if (now >= m.until && time >= m.until) return { ...info, state: "transfer", reason: "ended" };
  if (now >= m.until || time >= m.until) return { ...info, state: "mining", claimableWei: String(amount), until: m.until };
  if (sponsor.balance < claimBudget) return { ...info, state: "transfer", reason: "gas" };
  if (amount < remaining && status !== 1) return { ...info, state: "transfer", reason: "inactive" };
  requireCondition((status !== 1 || stake > 0n) && block.baseFeePerGas != null && block.baseFeePerGas <= claimGasPrice, "REWARD_UNCERTAIN");
  return { ...info, state: amount >= remaining ? "claiming" : "mining", claimableWei: String(amount), until: m.until };
}
