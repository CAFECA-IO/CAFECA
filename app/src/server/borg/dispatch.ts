import "server-only";
import { requireMemberLevel } from "./qualification";
import { encodeFunctionData, getAddress, isAddressEqual, keccak256, type Address, type Hex, type PublicClient } from "viem";
import { recipientGas, relayGas, rewardGas, type BorgChange, type IncomeSettings, type RecipientDraft, type SeatId,
  type SeatStatus } from "@/lib/borg-operations";
import { cafecaBorgOwnerAbi, cafecaBorgOwnerFactoryAbi } from "@/lib/contracts/abis";
import { projectReader } from "../activation/contract-chain";
import { verifyBorgSite } from "../activation/contracts";
import { rewardAbi, rewards, staking } from "../activation/funding";
import { hashOf, requireCondition as check } from "../activation/trust";
import { BORG_NODE, requireStableChain } from "../borg-node";
import { read, update, type BorgOwner, type Store } from "../store";
import { grantPin, requirePermit, revision } from "./authority";
import { relayerAccount } from "./keys";
import { availableNonce, checkBudget, interruptPayment, recipientAbi, reservePayment, signed1559 } from "./ledger";
import { type LedgerEntry } from "./operations-state";
import { validateIncome } from "./permit";
import { seatSnapshot } from "./revenue";

type RewardAction = Extract<BorgChange, { type: "claim" | "recipient" }>;
type AgentAction = { type: "deploy"; owner: BorgOwner } | {
  type: "execute"; account: string; owner: Address; args: readonly [Address, bigint, Hex, bigint, Hex];
};
type Job = RewardAction | AgentAction;
type Reservation = (s: Store, e: LedgerEntry) => void;

export function authorizedSeat(settings: IncomeSettings, live: SeatStatus[], id: SeatId, forClaim: boolean) {
  const rule = settings.rules.find(r => r.seat === id);
  const seat = live.find(v => v.seat === id);
  check(seat?.active && rule && (forClaim ? seat.recipient === rule.recipient : seat.recipient !== rule.recipient),
    "BORG_RECIPIENT_NOT_READY", 409);
  if (forClaim) check(BigInt(seat.pendingWei) >= BigInt(rule.minimumWei), "BORG_BELOW_MINIMUM", 409);
  return { rule, seat };
}

export async function recipientDraft(s: Store, id: SeatId, client: PublicClient = projectReader()): Promise<RecipientDraft> {
  const { binding, head } = await verifyBorgSite(s);
  const permit = requirePermit(s, "income");
  const cfg = validateIncome(s.borgOperations!.settings!, permit);
  const { rule, seat } = authorizedSeat(cfg, await seatSnapshot(client, binding, head), id, false);
  const from = binding.validatorOwner;
  const nonce = await availableNonce(client, from, BigInt(head.height));
  const draft: RecipientDraft = { chainId: binding.chainId, genesis: binding.genesis, seat: id, previous: seat.recipient,
    recipient: rule.recipient, from, to: staking, nonce,
    data: encodeFunctionData({ abi: recipientAbi, functionName: "setFeeRecipient", args: [id, rule.recipient] }),
    value: "0", gas: String(recipientGas), maxFeePerGasWei: cfg.maxFeePerGasWei, priorityWei: cfg.priorityWei };
  await preflight(client, s, cfg, draft.from, draft.to, draft.data, recipientGas, permit.maxTotalWei);
  return draft;
}

export async function checkRecipientSignature(draft: RecipientDraft, raw: Hex) {
  const tx = await signed1559(raw, draft.chainId);
  check(tx.from === draft.from && isAddressEqual(tx.to, draft.to) && tx.gas === recipientGas &&
    tx.maxFeePerGas === BigInt(draft.maxFeePerGasWei) && tx.maxPriorityFeePerGas === BigInt(draft.priorityWei) &&
    tx.nonce === draft.nonce && tx.data === draft.data, "BORG_OWNER_SIGNATURE_MISMATCH", 403);
}

async function preflight(client: PublicClient, s: Store, cfg: IncomeSettings, from: Address, to: Address, data: Hex,
  gasLimit: bigint, total: string, estimate = false) {
  const price = BigInt(cfg.maxFeePerGasWei), tip = BigInt(cfg.priorityWei);
  const [block, balance, code] = await Promise.all([client.getBlock(), client.getBalance({ address: from }),
    client.getCode({ address: from })]);
  check(block.baseFeePerGas != null && block.baseFeePerGas + tip <= price && (!code || code === "0x"),
    "BORG_PRICE_CHANGED", 409);
  const call = { account: from, to, data, value: 0n, maxFeePerGas: price, maxPriorityFeePerGas: tip };
  const gas = estimate ? (await client.estimateGas(call)) * 12n / 10n + 10000n : gasLimit;
  check(gas <= gasLimit && gas >= 21000n && balance >= gas * price, "BORG_FEE_UNAVAILABLE", 409);
  checkBudget(s, cfg, total, gas * price);
  await client.call({ ...call, gas });
  return gas;
}

async function terms(s: Store, job: Job, client: PublicClient, automatic: boolean) {
  const { binding, head } = await verifyBorgSite(s);
  const agent = job.type === "deploy" || job.type === "execute";
  const p = requirePermit(s, agent ? "agents" : "income");
  if (agent) await requireMemberLevel(s, job.type === "deploy" ? job.owner.account : job.account);
  const cfg = validateIncome(s.borgOperations!.settings!, p);
  const payer = job.type === "recipient" ? binding.validatorOwner : p.payer;
  const nonce = await availableNonce(client, payer, BigInt(head.height));
  let to: Address, data: Hex, gasCap: bigint;
  let seat: SeatId | undefined, recipient: Address | undefined;
  switch (job.type) {
    case "deploy": {
      const owner = job.owner;
      check(s.borgSettings?.enabled && isAddressEqual(binding.factory, owner.factory as Address) &&
        owner.chainId === binding.chainId && !owner.deployedAt, "BORG_OWNER_MISMATCH");
      to = binding.factory;
      data = encodeFunctionData({ abi: cafecaBorgOwnerFactoryAbi, functionName: "deploy",
        args: [owner.salt as Hex, owner.qx as Hex, owner.qy as Hex, owner.rpIdHash as Hex] });
      gasCap = relayGas;
      break;
    }
    case "execute":
      check(s.borgSettings?.enabled, "BORG_DISABLED", 403);
      to = getAddress(job.owner);
      data = encodeFunctionData({ abi: cafecaBorgOwnerAbi, functionName: "execute", args: job.args });
      gasCap = relayGas;
      break;
    case "claim": {
      seat = job.seat;
      const { rule } = authorizedSeat(cfg, await seatSnapshot(client, binding, head), seat, true);
      check(!automatic || (rule.automatic && !s.borgOperations?.autoHold), "BORG_AUTOMATIC_PAUSED", 409);
      check(rule.recipient === job.recipient && job.nonce === nonce, "BORG_PAYMENT_CHANGED", 409);
      recipient = rule.recipient;
      to = rewards;
      data = encodeFunctionData({ abi: rewardAbi, functionName: "claim", args: [seat] });
      gasCap = rewardGas;
      break;
    }
    case "recipient": {
      const draft = await recipientDraft(s, job.draft.seat, client);
      check(nonce === draft.nonce && hashOf(draft) === hashOf(job.draft), "BORG_RECIPIENT_CHANGED", 409);
      await checkRecipientSignature(draft, job.raw);
      ({ to, data, seat, recipient } = draft);
      gasCap = recipientGas;
      break;
    }
  }
  const gas = await preflight(client, s, cfg, payer, to, data, gasCap, p.maxTotalWei, agent);
  return { cfg, tx: { type: "eip1559", to, data, gas, chainId: binding.chainId, value: 0n, nonce,
    maxFeePerGas: BigInt(cfg.maxFeePerGasWei), maxPriorityFeePerGas: BigInt(cfg.priorityWei) } as const,
    payer, seat, recipient };
}

// Info: (20270102 - Luphia) 程序內不接受任意 RPC 或重送參數。只在原交易已核准且雜湊已落盤後呼叫一次固定節點。
async function submit(raw: Hex, id: Hex) {
  const response = await fetch(BORG_NODE.rpc, {
    method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: [raw] }),
  });
  const result = await response.json();
  check(response.ok && result.id === 1 && !result.error && result.result === id, "BORG_PAYMENT_REVIEW", 502);
}

async function dispatch(job: Job, expected: string, automatic: boolean, reserve?: Reservation) {
  const client = projectReader();
  const s = await read();
  check(expected === revision(s), "BORG_PAYMENT_CHANGED", 409);
  const { tx, payer, seat, recipient, cfg } = await terms(s, job, client, automatic);
  const signer = job.type !== "recipient" && await relayerAccount();
  check(job.type === "recipient" || (signer && signer.address === payer), "BORG_SIGNER_INVALID", 403);
  const raw = job.type === "recipient" ? job.raw : await (signer || null)!.signTransaction(tx);
  const verified = await signed1559(raw, tx.chainId);
  check(verified.from === payer && isAddressEqual(verified.to, tx.to) && verified.nonce === tx.nonce &&
    verified.data === tx.data && verified.gas === tx.gas && verified.maxFeePerGas === tx.maxFeePerGas &&
    verified.maxPriorityFeePerGas === tx.maxPriorityFeePerGas, "BORG_SIGNER_INVALID", 403);
  const entry: LedgerEntry = { kind: job.type, tx: verified.hash, payer, to: tx.to, dataHash: keccak256(tx.data),
    nonce: tx.nonce, gas: String(tx.gas), priorityWei: cfg.priorityWei, maxFeePerGasWei: cfg.maxFeePerGasWei,
    limitWei: String(tx.gas * tx.maxFeePerGas), status: "pending", permit: grantPin(s)!, at: Date.now(), seat, recipient };
  await update(current => {
    reservePayment(current, expected, entry);
    reserve?.(current, entry);
  });
  let attempted = false;
  try {
    await update(async current => {
      const agent = job.type === "deploy" || job.type === "execute";
      requirePermit(current, agent ? "agents" : "income");
      check(expected === revision(current) && current.borgOperations!.entries.at(-1)?.tx === entry.tx &&
        (!agent || current.borgSettings?.enabled), "BORG_PAYMENT_CHANGED", 409);
      const state = await requireStableChain();
      check(state.height && state.genesisHash === BORG_NODE.genesis && await availableNonce(client, payer, BigInt(state.height)) === tx.nonce,
        "BORG_NONCE_CHANGED", 409);
      if (agent) await requireMemberLevel(current, job.type === "deploy" ? job.owner.account : job.account);
      if (seat) {
        const [owner, currentRecipient, , status] = await client.readContract({
          abi: rewardAbi, address: staking, functionName: "validator", args: [seat],
        });
        const amount = await client.readContract({ abi: rewardAbi, address: rewards, functionName: "rewards", args: [seat] });
        check(isAddressEqual(owner, requirePermit(current, "income").binding.validatorOwner) && status === 1 &&
          (job.type === "recipient" ? currentRecipient === job.draft.previous :
            currentRecipient === recipient && amount >= BigInt(cfg.rules.find(r => r.seat === seat)!.minimumWei)),
        "BORG_RECIPIENT_CHANGED", 409);
      }
      requirePermit(current, agent ? "agents" : "income");
      attempted = true;
      await submit(raw, entry.tx);
    });
  } catch (err) {
    await update(current => interruptPayment(current, entry, attempted));
    if (!attempted) throw err;
    check(false, "BORG_PAYMENT_REVIEW", 502);
  }
  return entry.tx;
}

export function dispatchReward(job: RewardAction, expected: string, automatic = false) {
  return dispatch(job, expected, automatic);
}
export function dispatchOwner(job: AgentAction, expected: string, reserve: Reservation) {
  return dispatch(job, expected, false, reserve);
}
