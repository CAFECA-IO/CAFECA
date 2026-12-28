import "server-only";
import { setTimeout as delay } from "node:timers/promises";
import { isAddressEqual, keccak256, parseEventLogs, toHex, type Hex, type PublicClient } from "viem";
import { signedRelease } from "./approval";
import { inspectFunding, rewardAbi, rewards, type FundingHead } from "./funding";
import { claimFile, disposition, visibleFunding } from "./funding-ledger";
import { createOnce, signClaim, walletIdentity, type Vault } from "./managed-wallet";
import { claimData, claimTransaction } from "./mining-transaction";
import { claimBudget, claimGas, planPin } from "./pilot";
import { hashOf, requireCondition } from "./trust";

type Head = () => Promise<FundingHead>;

// Info: (20261228 - Luphia) 獨立的代付程序在首批部署前工作。只核准一席完整的已結算獎勵，不簽部署或一般轉帳。
export async function harvest(client: PublicClient, v: Vault, dir: string, latest: Head) {
  const r = signedRelease(v.anchor), p = r.pilot, m = p?.mining;
  requireCondition(v.role === "claim" && p && m && !m.claimed, "NO_MINING_APPROVAL");
  walletIdentity(v, m.sponsor);
  const current = async () => inspectFunding(client, p, "wallet", await latest());
  const f = await current();
  const row = disposition(p, dir);
  if (f.state === "ready") {
    if (row?.action === "claimed" && visibleFunding(p, f, dir).state !== "ready") {
      const hash = row.hash as Hex;
      await confirmReward(client, v.anchor, hash, latest);
      createOnce(dir, hash.slice(2) + ".confirmed", { hash });
    }
    return { status: "FUNDED", amountWei: f.balanceWei };
  }
  if (row) {
    requireCondition(f.state === "transfer" && visibleFunding(p, f, dir).state === "transfer", "RECONCILE_REWARD");
    return { status: "TRANSFER_ONLY" };
  }
  if (f.state === "mining") return { status: "MINING", claimableWei: f.claimableWei, until: m.until };
  if (f.state === "transfer") {
    createOnce(dir, claimFile(p), { pilot: planPin(p), action: "transfer", reason: f.reason });
    return { status: "TRANSFER_ONLY" };
  }
  requireCondition(f.state === "claiming" && Date.now() < m.until, "HOLD_CLAIM");
  const [simulation, estimate] = await Promise.all([
    client.simulateContract({ address: rewards, abi: rewardAbi, functionName: "claim", args: [m.seat],
      account: m.sponsor, gas: claimGas }),
    // Info: (20261228 - Luphia) Borg 會先按試算上界查驗付款能力。省略 gas 會把整個 RPC 上限算進首次領款。
    client.request({ method: "eth_estimateGas", params: [{ from: m.sponsor, to: rewards, data: claimData, value: "0x0",
      gas: toHex(claimGas), maxFeePerGas: toHex(claimTransaction.maxFeePerGas),
      maxPriorityFeePerGas: toHex(claimTransaction.maxPriorityFeePerGas) }] }),
  ]);
  const estimated = BigInt(estimate);
  requireCondition(simulation.result === BigInt(f.claimableWei) && estimated > 0n && estimated <= claimGas, "HOLD_ESTIMATE");
  const check = await current();
  requireCondition(check.state === "claiming" && check.claimableWei === f.claimableWei && check.balanceWei === f.balanceWei &&
    check.height >= f.height && hashOf(signedRelease(v.anchor)) === hashOf(r), "HOLD_REWARD_CHANGED");
  const raw = await signClaim(v, m.sponsor);
  const hash = keccak256(raw);
  // Info: (20261228 - Luphia) 落盤後才傳送。逾時、回應遺失或重啟一律先查收據，禁止再次廣播。
  createOnce(dir, claimFile(p), { pilot: planPin(p), action: "claimed", hash });
  requireCondition(Date.now() < m.until && await client.sendRawTransaction({ serializedTransaction: raw }) === hash, "RECONCILE_REWARD");
  await confirmReward(client, v.anchor, hash, latest);
  createOnce(dir, hash.slice(2) + ".confirmed", { hash });
  return { status: "CLAIM_CONFIRMED", hash };
}

export async function confirmReward(client: PublicClient, anchor: string, hash: Hex, latest: Head) {
  const p = signedRelease(anchor).pilot, m = p?.mining;
  requireCondition(p && m && /^0x[0-9a-f]{64}$/.test(hash), "RECONCILE_REWARD");
  const rc = await client.waitForTransactionReceipt({ hash, timeout: 45_000, pollingInterval: 1000, retryCount: 0 });
  let head = await latest();
  for (let i = 0; i < 12 && BigInt(head.height) < rc.blockNumber; i++) {
    await delay(1000);
    head = await latest();
  }
  const [tx, block, f] = await Promise.all([client.getTransaction({ hash }), client.getBlock({ blockNumber: rc.blockNumber }),
    inspectFunding(client, p, "wallet", head)]);
  requireCondition(rc.status === "success" && rc.transactionHash === hash && rc.blockHash === block.hash &&
    tx.hash === hash && tx.blockHash === block.hash && rc.blockNumber <= BigInt(head.height) && tx.type === "eip1559" &&
    tx.chainId === p.chainId && tx.nonce === 0 && tx.value === 0n && tx.input === claimData &&
    tx.gas === claimGas && tx.maxFeePerGas === claimTransaction.maxFeePerGas &&
    tx.maxPriorityFeePerGas === claimTransaction.maxPriorityFeePerGas &&
    tx.to && isAddressEqual(tx.to, rewards) && isAddressEqual(tx.from, m.sponsor) &&
    rc.gasUsed * rc.effectiveGasPrice <= claimBudget && f.state === "ready", "RECONCILE_REWARD");
  const events = parseEventLogs({ abi: rewardAbi, eventName: "Claimed",
    logs: rc.logs.filter(l => isAddressEqual(l.address, rewards)) });
  requireCondition(events.length === 1 && events[0].args.id === m.seat && isAddressEqual(events[0].args.to, f.address) &&
    events[0].args.amount > 0n && events[0].args.amount <= BigInt(f.balanceWei), "REWARD_NOT_RECEIVED");
}
