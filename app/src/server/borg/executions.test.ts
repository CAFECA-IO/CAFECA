import test from "node:test";
import assert from "node:assert/strict";
import { encodeAbiParameters, encodeEventTopics, toHex, type TransactionReceipt } from "viem";
import { memoryStore, participant } from "@/test/identity-fixtures";
import { addr } from "@/test/sandbox";
import { cafecaBorgOwnerAbi } from "@/lib/contracts/abis";
import { checkReceipt, finishRelay, lastExecution, reserveRelay, unresolved, type RelayOperation } from "./executions";

function example() {
  const s = memoryStore(), user = participant(s, 1), other = participant(s, 2);
  const op: RelayOperation = { tx: toHex(101, { size: 32 }), owner: addr(200), target: addr(201), value: "123",
    chainId: 31337, status: "pending", nonce: "10", selector: "0xabcdef01", relayer: addr(202),
    relayerNonce: 11, deadline: Date.now() + 600_000, summary: "測試" };
  s.borgOwners = { [user.id]: { chainId: op.chainId, owner: op.owner, deployedAt: 1 } as never,
    [other.id]: { chainId: op.chainId, owner: addr(300), deployedAt: 1 } as never };
  const topics = encodeEventTopics({ abi: cafecaBorgOwnerAbi, eventName: "Executed", args: { target: op.target } });
  const data = encodeAbiParameters([{ type: "uint256" }, { type: "bytes4" }, { type: "uint256" }], [123n, op.selector, 10n]);
  const receipt = { transactionHash: op.tx, to: op.owner, from: op.relayer, status: "success", gasUsed: 20n, effectiveGasPrice: 3n,
    blockNumber: 55n, logs: [{ address: op.owner, data, topics }] } as unknown as TransactionReceipt;
  return { s, op, receipt, user, other };
}

test("廣播前保留雜湊與代送序號，同一帳戶的未決交易不能重送、改寫或由其他帳戶取得", () => {
  const { s, op, receipt, user, other } = example();
  reserveRelay(s, user.actor, op, 5);
  const tx = toHex(202, { size: 32 });
  assert.throws(() => reserveRelay(s, user.actor, { ...op, tx, relayerNonce: 12 }, 5));
  assert.throws(() => reserveRelay(s, other.actor, { ...op, owner: addr(300), tx }, 5));
  assert.equal(lastExecution(s, other.id), null);
  assert.equal(lastExecution(s, user.id)?.tx, op.tx);
  assert.equal(finishRelay(s, other.id, op.tx, { status: "expired" }), false);
  assert.equal(finishRelay(s, user.id, tx, { status: "expired" }), false);
  assert.equal(unresolved(s, user.id)?.tx, op.tx);
  assert.ok(finishRelay(s, user.id, op.tx, checkReceipt(op, receipt)!));
  assert.equal(finishRelay(s, user.id, op.tx, { status: "reverted" }), false);
  assert.equal(lastExecution(s, user.id)?.status, "confirmed");
  assert.equal(lastExecution(s, user.id)?.fee, "60");
  assert.equal(unresolved(s, user.id), undefined);
  assert.throws(() => reserveRelay(s, user.actor, { ...op, status: "pending", tx, relayerNonce: 12 }, 1));
});

test("逐項核對交易、主人、代送方與執行事件，收據內容有異時保持待確認", () => {
  const { receipt, op } = example();
  assert.equal(checkReceipt(op, receipt)?.status, "confirmed");
  assert.equal(checkReceipt(op, { ...receipt, status: "reverted", logs: [] })?.status, "reverted");
  assert.equal(checkReceipt(op, { ...receipt, logs: [] }), null);
  assert.equal(checkReceipt(op, { ...receipt, logs: [{ ...receipt.logs[0], address: addr(7) }] }), null);
  for (const change of [{ owner: addr(1) }, { target: addr(2) }, { relayer: addr(5) }, { tx: toHex(1) },
    { nonce: "11" }, { selector: toHex(3, { size: 4 }) }, { value: "124" }]) {
    assert.equal(checkReceipt({ ...op, ...change }, receipt), null);
  }
});
