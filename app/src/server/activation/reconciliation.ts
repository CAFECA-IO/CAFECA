import "server-only";
import type { Hex, PublicClient } from "viem";
import { type PilotPolicy } from "./pilot";
import { program } from "./program";
import { verifiedReceipt } from "./transactions";
import { exact, hashOf, requireCondition } from "./trust";

type Head = { height: number; hash: Hex };
type Kind = "wallet" | "owner";
export type Receipts = { hashes: Hex[]; first: number; last: number; feeWei: string };

// Info: (20261226 - Luphia) 任何人取得的收據清單都須可由本站重算。以首筆高度重掃歷史，拒絕從較晚的區塊開始。
export async function reconcile(client: PublicClient, p: PilotPolicy, kind: Kind, hashes: unknown, head: Head): Promise<Receipts> {
  const built = program(p[kind], p.chainId);
  requireCondition(Array.isArray(hashes) && hashes.length === built.steps.length && hashes.every(h =>
    typeof h === "string" && /^0x[0-9a-f]{64}$/.test(h)) && new Set(hashes).size === hashes.length, "PILOT_RECEIPTS_REQUIRED");
  const blockNumber = BigInt(head.height);
  requireCondition(await client.getChainId() === p.chainId && (await client.getBlock({ blockNumber: 0n })).hash === p.genesis &&
    (await client.getBlock({ blockNumber })).hash === head.hash, "WRONG_CHAIN");
  let first = 0, last = 0, fee = 0n;
  for (const [i, hash] of hashes.entries()) {
    const item = await verifiedReceipt(client, built, i, hash, p.chainId, head.height);
    requireCondition(item.height > 0 && item.height >= last, "PILOT_RECEIPT_ORDER");
    if (i === 0) first = item.height;
    last = item.height;
    fee += item.fee;
  }
  requireCondition(fee <= built.fee && fee + built.principal <= built.ceiling &&
    (await client.getBlock({ blockNumber })).hash === head.hash, "PILOT_RECEIPT_MISMATCH");
  return { hashes, first, last, feeWei: String(fee) };
}

export async function recheckReceipts(client: PublicClient, p: PilotPolicy, kind: Kind, input: unknown, head: Head) {
  exact(input, "hashes first last feeWei");
  const actual = await reconcile(client, p, kind, input.hashes, head);
  requireCondition(hashOf(actual) === hashOf(input), "PILOT_RECEIPT_MISMATCH");
  return actual;
}
