import "server-only";
import { decodeEventLog, type Address, type Hex, type TransactionReceipt } from "viem";
import { cafecaBorgOwnerAbi } from "@/lib/contracts/abis";
import type { ExecutionResult } from "@/lib/borg-execution";
import { checkSession, type Actor } from "../access";
import { insist } from "../authorization";
import type { Store } from "../store";

export type RelayOperation = ExecutionResult & {
  owner: Address; target: Address; selector: Hex; nonce: string; value: string; deadline: number;
  relayer: Address; relayerNonce: number;
};

export function unresolved(s: Store, account: string) {
  return s.borgRelays?.find(x => x.account === account.toLowerCase() && x.operation?.status === "pending")?.operation;
}

export function lastExecution(s: Store, account: string): ExecutionResult | null {
  const op = s.borgRelays?.findLast(x => x.account === account.toLowerCase() && x.operation)?.operation;
  if (!op) return null;
  const { status, chainId, tx, summary, block, fee } = op;
  return { status, chainId, tx, summary, block, fee };
}

// Info: (20261224 - Luphia) 先保存本機簽出的交易雜湊，才可廣播。寫入時重查會員與代送帳戶，拒絕未決操作或重複序號。
export function reserveRelay(s: Store, actor: Actor, op: RelayOperation, limit: number, now = Date.now()) {
  checkSession(s, actor, now);
  const account = actor.address.toLowerCase();
  const owner = s.borgOwners?.[account];
  insist(owner?.deployedAt && owner.owner.toLowerCase() === op.owner.toLowerCase() && owner.chainId === op.chainId &&
    op.status === "pending" && op.deadline > now, "主人合約或期限已變更", 409);
  const rows = s.borgRelays ??= [];
  insist(!unresolved(s, account) && !rows.some(x => x.tx === op.tx || (x.operation?.status === "pending" &&
    x.operation.chainId === op.chainId && x.operation.relayer === op.relayer && x.operation.relayerNonce === op.relayerNonce)),
  "已有交易待確認，請先查詢原交易", 409);
  insist(rows.filter(x => x.account === account && x.at > now - 86400_000).length < limit, "代送次數已達上限", 429);
  rows.push({ kind: "execute", account, at: now, tx: op.tx, operation: op });
  s.borgRelays = rows.filter(x => x.operation?.status === "pending" || x.at > now - 7 * 86400_000);
}

// Info: (20261224 - Luphia) 收據必須對應原交易、原主人及相同的 Executed 事件。回執缺失或內容不符時保持待查。
export function checkReceipt(op: RelayOperation, receipt: TransactionReceipt) {
  if (receipt.transactionHash !== op.tx || receipt.to?.toLowerCase() !== op.owner.toLowerCase() ||
    receipt.from.toLowerCase() !== op.relayer.toLowerCase()) return null;
  if (receipt.status === "success") {
    const found = receipt.logs.some(log => {
      if (log.address.toLowerCase() !== op.owner.toLowerCase()) return false;
      try {
        const e = decodeEventLog({ abi: cafecaBorgOwnerAbi, topics: log.topics, data: log.data });
        return e.eventName === "Executed" && e.args.target.toLowerCase() === op.target.toLowerCase() &&
          e.args.nonce.toString() === op.nonce && e.args.value.toString() === op.value && e.args.selector === op.selector;
      } catch { return false; }
    });
    if (!found) return null;
  } else if (receipt.status !== "reverted") return null;
  return { status: receipt.status === "success" ? "confirmed" as const : "reverted" as const,
    block: receipt.blockNumber.toString(), fee: (receipt.gasUsed * receipt.effectiveGasPrice).toString() };
}

export function finishRelay(s: Store, account: string, tx: Hex, status: Pick<ExecutionResult, "status" | "block" | "fee">) {
  const op = unresolved(s, account);
  if (!op || op.tx !== tx || status.status === "pending") return false;
  Object.assign(op, status);
  return true;
}
