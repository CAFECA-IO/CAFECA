import test from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData, getAddress, parseAbi, type Hex } from "viem";
import { addr } from "../test/sandbox";
import { boltAmount, checkPrepared, executeDigest, executionCall, type ExecAction } from "./borg-execution";

const scope = { owner: addr(101), protocol: addr(0xb046), chainId: 28222 };
const abi = parseAbi(["function fund(address drone) payable", "function transferFrom(address drone,address to,uint256 amount)"]);
const drone = addr(300), amount = "1.000000000000000001";

test("只能簽署本次選定的網路、合約、方式、代理與 BOLT 數量", () => {
  const intent: ExecAction = { kind: "fund", drone, amount };
  const { target, data, value } = executionCall(scope, intent);
  assert.equal(target, getAddress(scope.protocol));
  assert.equal(value, 10n ** 18n + 1n);
  assert.deepEqual(decodeFunctionData({ abi, data }), { functionName: "fund", args: [getAddress(drone)] });
  const digest = executeDigest(scope.chainId, scope.owner, target, value, data, 5n, 1100n);
  const p = { ...scope, digest, nonce: "5", deadline: "1100", keyId: "pk", id: "test" };
  assert.equal(checkPrepared(scope, intent, p, 1000).digest, digest);
  for (const fields of [{ chainId: 1 }, { owner: addr(102) }, { protocol: addr(111) }, { nonce: "6" }, { deadline: "1700" }, { digest: "0xab" as Hex }])
    assert.throws(() => checkPrepared(scope, intent, { ...p, ...fields }, 1000));
  assert.throws(() => checkPrepared(scope, intent, p, 1100));
  assert.throws(() => checkPrepared(scope, { ...intent, drone: addr(123) }, p, 1000));
  assert.throws(() => checkPrepared(scope, { ...intent, amount: "2" }, p, 1000));
  assert.throws(() => checkPrepared(scope, { ...intent, kind: "reclaim" }, p, 1000));
});

test("收回只能回到主人合約，不帶額外 BOLT", () => {
  const { data, value } = executionCall(scope, { kind: "reclaim", drone, amount });
  assert.equal(value, 0n);
  assert.deepEqual(decodeFunctionData({ abi, data }), { functionName: "transferFrom",
    args: [getAddress(drone), getAddress(scope.owner), 10n ** 18n + 1n] });
  for (const bad of ["0", "00.1", "-1", "1e2", "0.0000000000000000001", "1 ", "12,345", "0x01"])
    assert.throws(() => boltAmount(bad));
});
