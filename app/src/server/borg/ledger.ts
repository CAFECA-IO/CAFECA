import "server-only";
import { decodeEventLog, isAddressEqual, keccak256, parseAbi, parseEventLogs, parseTransaction, recoverTransactionAddress,
  serializeTransaction, type Address, type Hex, type PublicClient } from "viem";
import type { IncomeSettings, Payment } from "@/lib/borg-operations";
import { verifyArtifact } from "../activation/contract-policy";
import { protocol } from "../activation/program";
import { rewardAbi, rewards, staking, type FundingHead } from "../activation/funding";
import { requireCondition as check } from "../activation/trust";
import { read, update, type Store } from "../store";
import { grantPin, requirePermit, revision } from "./authority";
import { checkReceipt, finishRelay } from "./executions";
import { day, validateIncome } from "./permit";
import type { LedgerEntry } from "./operations-state";

export const recipientAbi = parseAbi([
  "function setFeeRecipient(uint32 id,address feeRecipient)",
  "event FeeRecipientChanged(uint32 indexed id,address feeRecipient)",
]);
const deployed = parseAbi(["event OwnerDeployed(address indexed owner,bytes32 indexed salt)"]);
export const unsettled = (e: LedgerEntry) => e.status === "pending" || e.status === "review";
export function spent(entries: LedgerEntry[], pin: string | null, now = Date.now()) {
  let daily = 0n, total = 0n;
  for (const e of entries) {
    const reserved = BigInt(unsettled(e) ? e.limitWei : e.feeWei!);
    if (e.permit === pin) total += reserved;
    if (unsettled(e) || e.at > now - day) daily += reserved;
  }
  return { daily, total };
}

export function checkBudget(s: Store, rule: IncomeSettings, lifetime: string, extra: bigint) {
  const rows = s.borgOperations!.entries;
  check(!rows.some(unsettled), "BORG_PAYMENT_PENDING", 409);
  const { daily, total } = spent(rows, grantPin(s));
  check(extra > 0n && daily + extra <= BigInt(rule.dailyWei) && total + extra <= BigInt(lifetime),
    "BORG_BUDGET_EXHAUSTED", 409);
}

export async function signed1559(raw: Hex, chainId: number) {
  check(typeof raw === "string" && /^0x02(?:[0-9a-f]{2}){60,8192}$/.test(raw), "BORG_ENVELOPE_INVALID");
  const tx = parseTransaction(raw);
  check(tx.type === "eip1559" && tx.chainId === chainId && tx.to && tx.r && tx.s && tx.yParity !== undefined &&
    !tx.accessList?.length && Number.isSafeInteger(tx.nonce) && tx.nonce !== undefined && tx.nonce >= 0 &&
    tx.gas && tx.gas >= 21_000n && !tx.value && tx.data &&
    serializeTransaction(tx, { r: tx.r, s: tx.s, yParity: tx.yParity }) === raw, "BORG_ENVELOPE_INVALID");
  const from = await recoverTransactionAddress({ serializedTransaction: raw as `0x02${string}` });
  return { hash: keccak256(raw), from, to: tx.to, nonce: tx.nonce, data: tx.data, gas: tx.gas,
    maxFeePerGas: tx.maxFeePerGas ?? 0n, maxPriorityFeePerGas: tx.maxPriorityFeePerGas ?? 0n };
}

export function reservePayment(s: Store, expected: string, entry: LedgerEntry) {
  const agent = entry.kind === "deploy" || entry.kind === "execute";
  const permit = requirePermit(s, agent ? "agents" : "income");
  const ops = s.borgOperations!;
  const rule = validateIncome(ops.settings!, permit);
  const limit = BigInt(entry.gas) * BigInt(rule.maxFeePerGasWei);
  check(expected === revision(s) && entry.permit === grantPin(s) && (!agent || s.borgSettings?.enabled) &&
    (entry.kind === "recipient" ? entry.payer === permit.binding.validatorOwner : entry.payer === permit.payer) &&
    entry.maxFeePerGasWei === rule.maxFeePerGasWei && entry.priorityWei === rule.priorityWei &&
    limit === BigInt(entry.limitWei) && entry.status === "pending" &&
    !ops.entries.some(e => e.tx === entry.tx || (e.payer === entry.payer && e.nonce === entry.nonce)),
  "BORG_PAYMENT_CHANGED", 409);
  checkBudget(s, rule, permit.maxTotalWei, limit);
  ops.entries.push(entry);
}

// Info: (20270102 - Luphia) 只有建立交易的同一流程能確認請求還沒離開程序。已嘗試送出或重啟後找不到收據，一律保留額度查原雜湊。
export function interruptPayment(s: Store, expected: LedgerEntry, attempted: boolean) {
  const op = s.borgOperations;
  const e = op?.entries.find(row => row.tx === expected.tx && row.at === expected.at);
  if (!op || e?.status !== "pending") return;
  if (attempted) {
    e.status = "review";
    op.issue = "BORG_PAYMENT_REVIEW";
    op.autoHold = true;
    return;
  }
  op.entries = op.entries.filter(row => row !== e);
  if (e.kind === "execute" || e.kind === "deploy") {
    s.borgRelays = s.borgRelays?.filter(row => row.tx !== e.tx);
  }
}

export function publicPayment(entry: LedgerEntry): Payment {
  const { kind, seat, recipient, tx, payer, nonce, limitWei, at, status, feeWei, block, amountWei } = entry;
  return { kind, seat, recipient, tx, payer, nonce, limitWei, at, status, feeWei, block, amountWei };
}

// Info: (20270102 - Luphia) 只有收據與原始交易及區塊都吻合才沖回預留額度。已確認失敗也要記手續費。
export async function settlement(client: PublicClient, e: LedgerEntry, head: FundingHead, chainId: number) {
  const hash = e.tx;
  const receipt = await client.getTransactionReceipt({ hash }).catch(() => null);
  if (!receipt || receipt.blockNumber > BigInt(head.height)) return null;
  const blockNumber = receipt.blockNumber;
  const [tx, block] = await Promise.all([client.getTransaction({ hash }), client.getBlock({ blockNumber })]);
  const fee = receipt.gasUsed * receipt.effectiveGasPrice;
  check(receipt.transactionHash === hash && receipt.to && isAddressEqual(receipt.to, e.to) &&
    isAddressEqual(receipt.from, e.payer) && receipt.blockHash === block.hash &&
    tx.blockNumber === blockNumber && tx.blockHash === block.hash && tx.hash === hash &&
    tx.chainId === chainId && tx.type === "eip1559" && tx.nonce === e.nonce && tx.to &&
    isAddressEqual(tx.to, e.to) && isAddressEqual(tx.from, e.payer) && tx.value === 0n &&
    keccak256(tx.input) === e.dataHash && tx.gas === BigInt(e.gas) &&
    tx.maxFeePerGas === BigInt(e.maxFeePerGasWei) && tx.maxPriorityFeePerGas === BigInt(e.priorityWei) &&
    receipt.gasUsed > 0n && receipt.gasUsed <= tx.gas && receipt.effectiveGasPrice <= tx.maxFeePerGas &&
    fee <= BigInt(e.limitWei) && ["success", "reverted"].includes(receipt.status), "BORG_PAYMENT_MISMATCH", 409);
  const confirmed = receipt.status === "success";
  let amountWei: string | undefined;
  if (confirmed && e.kind === "claim") {
    const logs = parseEventLogs({ abi: rewardAbi, eventName: "Claimed",
      logs: receipt.logs.filter(l => isAddressEqual(l.address, rewards)) });
    check(logs.length === 1 && logs[0].args.id === e.seat && e.recipient &&
      isAddressEqual(logs[0].args.to, e.recipient) && logs[0].args.amount > 0n, "BORG_REWARD_MISMATCH", 409);
    amountWei = String(logs[0].args.amount);
  }
  if (confirmed && e.kind === "deploy") {
    const events = parseEventLogs({ abi: deployed, eventName: "OwnerDeployed",
      logs: receipt.logs.filter(l => isAddressEqual(l.address, e.to)) });
    check(events.length === 1, "BORG_OWNER_MISMATCH", 409);
    const runtime = await client.getCode({ address: events[0].args.owner, blockNumber });
    check(runtime && runtime !== "0x", "BORG_OWNER_MISMATCH", 409);
    verifyArtifact("CafecaBorgOwner", runtime, { protocol });
  }
  if (confirmed && e.kind === "recipient") {
    const logs = parseEventLogs({ abi: recipientAbi, eventName: "FeeRecipientChanged",
      logs: receipt.logs.filter(l => isAddressEqual(l.address, staking)) });
    const [owner, to] = await client.readContract({ address: staking, abi: rewardAbi, functionName: "validator",
      args: [e.seat!], blockNumber });
    check(e.recipient && isAddressEqual(owner, e.payer) && isAddressEqual(to, e.recipient) &&
      logs.length === 1 && logs[0].args.id === e.seat && isAddressEqual(logs[0].args.feeRecipient, to),
    "BORG_RECIPIENT_MISMATCH", 409);
  }
  return { receipt, amountWei, feeWei: String(fee), block: Number(blockNumber),
    status: confirmed ? "confirmed" as const : "reverted" as const };
}

function settleAgent(s: Store, entry: LedgerEntry, result: NonNullable<Awaited<ReturnType<typeof settlement>>>) {
  const relay = s.borgRelays?.find(row => row.tx === entry.tx);
  check(relay && relay.kind === entry.kind, "BORG_RELAY_MISSING", 409);
  if (entry.kind === "execute") {
    const outcome = relay.operation && checkReceipt(relay.operation, result.receipt);
    check(outcome, "BORG_RELAY_MISMATCH", 409);
    if (relay.operation!.status === "pending") check(finishRelay(s, relay.account, entry.tx, outcome), "BORG_RELAY_CHANGED");
    else check(relay.operation!.status === outcome.status, "BORG_RELAY_MISMATCH");
  } else if (result.status === "confirmed") {
    const owner = s.borgOwners?.[relay.account];
    check(owner && result.receipt.logs.some(l => {
      if (!isAddressEqual(l.address, entry.to)) return false;
      const event = decodeEventLog({ abi: deployed, topics: l.topics, data: l.data });
      return event.args.owner.toLowerCase() === owner.owner.toLowerCase() && event.args.salt === owner.salt;
    }), "BORG_OWNER_MISMATCH", 409);
    owner.deployTx = entry.tx;
    owner.deployedAt ??= Date.now();
  }
}

export async function reconcilePayments(client: PublicClient, head: FundingHead, chainId: number) {
  const pending = (await read()).borgOperations?.entries.find(unsettled);
  if (!pending) return;
  try {
    const result = await settlement(client, pending, head, chainId);
    if (!result) {
      if (pending.status === "pending" && Date.now() - pending.at > 10 * 60_000) {
        await update(s => interruptPayment(s, pending, true));
      }
      return;
    }
    await update(s => {
      const op = s.borgOperations!, e = op.entries.find(row => row.tx === pending.tx);
      if (!e || !unsettled(e)) return;
      if (e.kind === "execute" || e.kind === "deploy") settleAgent(s, e, result);
      const { amountWei, feeWei, block, status } = result;
      if (e.status === "review" && op.issue === "BORG_PAYMENT_REVIEW") op.issue = "BORG_PAYMENT_RESOLVED";
      Object.assign(e, { amountWei, feeWei, block, status });
      if (status === "reverted" && (e.kind === "claim" || e.kind === "recipient")) {
        op.autoHold = true;
        op.issue = "BORG_PAYMENT_REVERTED";
      }
    });
  } catch (err) {
    await update(s => {
      const op = s.borgOperations!, e = op.entries.find(row => row.tx === pending.tx);
      if (!e || !unsettled(e)) return;
      e.status = "review";
      op.issue = "BORG_PAYMENT_REVIEW";
      op.autoHold = true;
    });
    throw err;
  }
}

export async function availableNonce(client: PublicClient, address: Address, blockNumber: bigint) {
  const [confirmed, latest, pending] = await Promise.all([
    client.getTransactionCount({ address, blockNumber }), client.getTransactionCount({ address }),
    client.getTransactionCount({ address, blockTag: "pending" }),
  ]);
  check(confirmed === latest && pending === confirmed, "BORG_NONCE_CHANGED", 409);
  return confirmed;
}
