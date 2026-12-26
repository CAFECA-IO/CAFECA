import test from "node:test";
import assert from "node:assert/strict";
import { maxUint256, zeroAddress, zeroHash } from "viem";
import { reviewPages } from "./card-review";
import type { TxSummary } from "./userop";

const native: TxSummary = {
  chainId: 28222n, kind: 1, token: zeroAddress, amount: 10n ** 18n + 1n,
  counterparty: "0x1000000000000000001234000000000000000001", extra: zeroHash,
};
const token = "0x1000000000000000005678000000000000000001";
const key = "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef";

test("卡片按操作順序逐頁顯示完整地址、金鑰及最小 BOLT 數量", () => {
  const batch: TxSummary[] = [native, { ...native, kind: 3, amount: 0n, counterparty: token, extra: key }];
  const pages = reviewPages(batch);
  assert.deepEqual(pages.map((p) => [p.operation, p.value]), [
    [1, "1.000000000000000001 BOLT"], [1, native.counterparty], [2, token], [2, key],
  ]);
  assert.ok(pages.every((p) => p.network.includes("28222")));
  assert.deepEqual(reviewPages([]), []);
});

test("只將最大授權數量標示為無上限，不簡寫其他代幣或錯鏈數量", () => {
  const approval: TxSummary = { ...native, kind: 2, amount: maxUint256, token };
  const pages = reviewPages([approval]);
  assert.ok(pages.every((p) => p.warn));
  assert.deepEqual(pages.map((p) => p.value), ["無上限", token, native.counterparty]);
  assert.equal(reviewPages([{ ...approval, amount: 0n }])[0].value, "0 最小單位");
  assert.equal(reviewPages([{ ...approval, kind: 1 }])[0].value, maxUint256 + " 最小單位");
  const other = reviewPages([{ ...native, chainId: 1n }])[0];
  assert.equal(other.network, "鏈 1");
  assert.equal(other.value, "1000000000000000001 最小單位");
});

test("排程動作與 AI 編號獨立於金額，未辨識的呼叫保留原始欄位與警示", () => {
  const scheduled = reviewPages([{ ...native, kind: 6, amount: 2n, extra: key }]);
  assert.deepEqual(scheduled.map((p) => p.value), ["2", native.counterparty, key]);
  const ai = reviewPages([{ ...native, kind: 14, extra: key }]);
  assert.equal(ai.at(-1)?.value, BigInt(key).toString());
  for (const kind of [0, 255]) {
    const pages = reviewPages([{ ...native, kind, extra: key, token }]);
    assert.ok(pages.every((p) => p.warn));
    assert.deepEqual(pages.map((p) => p.value), ["1000000000000000001 最小單位", token, native.counterparty, key]);
  }
});
