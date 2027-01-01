import "server-only";
import { decodeEventLog, getAddress, getAbiItem, isAddressEqual, type Address, type Hex, type PublicClient } from "viem";
import { validatorIds, type BorgBinding, type IncomeTotals, type Payout, type SeatStatus } from "@/lib/borg-operations";
import { rewardAbi, rewards, staking, type FundingHead } from "../activation/funding";
import { requireCondition as check } from "../activation/trust";
import type { IncomeIndex } from "./operations-state";
import { day, seatId } from "./permit";

// Info: (20270102 - Luphia) 收益按台灣日曆日分組，取自區塊時間。手續費預算另按滾動 24 小時計算。
const dayInTaipei = (ms: number) => Math.floor((ms + 8 * 3600_000) / day);
const emptyTotals = (): IncomeTotals => ({ receivedWei: "0", feeWei: "0", count: 0 });

function accumulate(into: IncomeTotals, received: string, fee: string, count = 1) {
  into.count += count;
  into.receivedWei = String(BigInt(into.receivedWei) + BigInt(received));
  into.feeWei = String(BigInt(into.feeWei) + BigInt(fee));
}

export function incomeWindows(index: IncomeIndex, at = Date.now()) {
  const today = dayInTaipei(at);
  return [1, 7, 30].map(days => {
    const totals = emptyTotals();
    for (let n = today - days + 1; n <= today; n++) {
      const item = index.byDay[n];
      if (item) accumulate(totals, item.receivedWei, item.feeWei, item.count);
    }
    return { days, ...totals };
  });
}

const claimed = getAbiItem({ abi: rewardAbi, name: "Claimed" });
export const blankTotals = (): Record<number, IncomeTotals> => Object.fromEntries(
  validatorIds.map(id => [id, emptyTotals()]));

export async function verifyHead(client: PublicClient, binding: BorgBinding, head: FundingHead) {
  const [chain, genesis, at] = await Promise.all([
    client.getChainId(), client.getBlock({ blockNumber: 0n }), client.getBlock({ blockNumber: BigInt(head.height) }),
  ]);
  check(chain === binding.chainId && genesis.hash === binding.genesis && at.hash === head.hash &&
    at.number === BigInt(head.height), "BORG_CHAIN_CHANGED", 503);
  return at;
}

export async function seatSnapshot(client: PublicClient, binding: BorgBinding, head: FundingHead): Promise<SeatStatus[]> {
  const blockNumber = BigInt(head.height);
  const seats = await Promise.all(validatorIds.map(async seat => {
    const call = { blockNumber, abi: rewardAbi, args: [seat] } as const;
    const [[owner, recipient, stake, status], pending] = await Promise.all([
      client.readContract({ ...call, address: staking, functionName: "validator" }),
      client.readContract({ ...call, address: rewards, functionName: "rewards" }),
    ]);
    check(isAddressEqual(owner, binding.validatorOwner), "BORG_VALIDATOR_CHANGED", 409);
    return { seat, recipient: getAddress(recipient), active: status === 1 && stake > 0n,
      stakeWei: String(stake), pendingWei: String(pending) };
  }));
  await verifyHead(client, binding, head);
  return seats;
}

type EventKey = { blockNumber: bigint; blockHash: Hex; transactionHash: Hex; address: Address; logIndex: number };
export async function payoutFor(client: PublicClient, event: EventKey & {
  args: { id: number; to: Address; amount: bigint };
}, head: FundingHead): Promise<Payout> {
  const { id, to, amount } = event.args;
  check(seatId(id) && isAddressEqual(event.address, rewards) && event.blockNumber <= BigInt(head.height) &&
    event.blockNumber >= 1n && amount > 0n, "BORG_REWARD_LOG_INVALID");
  const [receipt, block] = await Promise.all([client.getTransactionReceipt({ hash: event.transactionHash }),
    client.getBlock({ blockNumber: event.blockNumber })]);
  const log = receipt.logs.find(item => item.logIndex === event.logIndex && isAddressEqual(item.address, rewards));
  const result = log && decodeEventLog({ abi: rewardAbi, topics: log.topics, data: log.data, eventName: "Claimed" });
  check(receipt.status === "success" && receipt.transactionHash === event.transactionHash &&
    receipt.blockNumber === event.blockNumber && receipt.blockHash === event.blockHash && block.hash === event.blockHash &&
    result?.eventName === "Claimed" && result.args.id === id && isAddressEqual(result.args.to, to) &&
    result.args.amount === amount && receipt.gasUsed > 0n && receipt.effectiveGasPrice >= 0n,
  "BORG_REWARD_RECEIPT_MISMATCH", 409);
  // Info: (20270102 - Luphia) 同一筆合約批次可以領多席。整筆費用只在第一個有金額的席位計入一次。
  const first = receipt.logs.find(item => {
    if (!isAddressEqual(item.address, rewards)) return false;
    const decoded = decodeEventLog({ abi: rewardAbi, topics: item.topics, data: item.data });
    return seatId(decoded.args.id) && decoded.args.amount > 0n;
  });
  const fee = first?.logIndex === event.logIndex ? receipt.gasUsed * receipt.effectiveGasPrice : 0n;
  return { seat: id, block: Number(event.blockNumber), tx: receipt.transactionHash, recipient: getAddress(to),
    amountWei: String(amount), feeWei: String(fee), payer: getAddress(receipt.from), at: Number(block.timestamp) * 1000 };
}

// Info: (20270102 - Luphia) 用固定高度逐段讀取，前次結尾與本次結尾都要核對。只記正額領獎，零額觸發不算收入。
export async function advanceIncome(client: PublicClient, binding: BorgBinding, head: FundingHead, prior?: IncomeIndex) {
  const index: IncomeIndex = prior ? structuredClone(prior) :
    { genesis: binding.genesis, height: 0, hash: binding.genesis, totals: blankTotals(), byDay: {}, recent: [] };
  check(index.genesis === binding.genesis && index.height <= head.height &&
    (await client.getBlock({ blockNumber: BigInt(index.height) })).hash === index.hash, "BORG_HISTORY_CHANGED", 409);
  const end = Math.min(head.height, index.height + 40_000);
  const stop = end === head.height ? head : { height: end, hash: (await client.getBlock({ blockNumber: BigInt(end) })).hash };
  for (let n = index.height + 1; n <= end; n += 10_000) {
    const to = Math.min(n + 9999, end);
    const logs = await client.getLogs({ address: rewards, event: claimed, fromBlock: BigInt(n), toBlock: BigInt(to), strict: true });
    const seen = new Set<string>();
    for (const log of logs) {
      const key = log.transactionHash + "/" + log.logIndex;
      check(!log.removed && !seen.has(key) && log.blockNumber >= BigInt(n) && log.blockNumber <= BigInt(to),
        "BORG_REWARD_LOG_INVALID", 409);
      seen.add(key);
      if (!seatId(log.args.id) || log.args.amount === 0n) continue;
      const entry = await payoutFor(client, log, stop);
      accumulate(index.totals[entry.seat], entry.amountWei, entry.feeWei);
      const daily = index.byDay[dayInTaipei(entry.at)] ??= emptyTotals();
      accumulate(daily, entry.amountWei, entry.feeWei);
      index.recent.unshift(entry);
      if (index.recent.length > 50) index.recent.pop();
    }
  }
  const block = await verifyHead(client, binding, stop);
  const firstDay = dayInTaipei(Number(block.timestamp) * 1000) - 29;
  for (const key of Object.keys(index.byDay)) if (Number(key) < firstDay) delete index.byDay[Number(key)];
  return { ...index, ...stop };
}
