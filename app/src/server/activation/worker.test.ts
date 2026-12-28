import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { keccak256 } from "viem";
import { fakeNode } from "../../test/borg-node";
import { administrators, authority } from "../../test/station";
import { BORG_NODE } from "../borg-node";
import { approvalPayload } from "./approval";
import { activationStatus, approveOperation, previewOperation } from "./console";
import { startStation } from "./control";
import { read } from "../store";
import { program } from "./program";
import { hashOf } from "./trust";
import { dispatchProof } from "./worker";

test("部署工單獨立簽署，核對人員、工單摘要、派送者、站台、已簽交易與新鮮度，所有網路皆為合成回應", async t => {
  const { first, second, anchor, publish, certificate } = await administrators();
  const contract = authority(), worker = authority();
  const actor = () => privateKeyToAccount(generatePrivateKey());
  const deployer = actor();
  const roles = { deployer: deployer.address, members: [actor().address, actor().address], threshold: 2 };
  const plan = { kind: "owner", roles, nonce: 0, maxFee: "2000000000", priority: "1000000", maximum: "1000000000000000000" };
  const { chainId, genesis } = BORG_NODE;
  Object.assign(process.env, {
    CAFECA_ADMIN_SETUP: "", CAFECA_PREPARE_STATION: "", CAFECA_WORKER_SIGNER: worker.x, CAFECA_CONTRACT_SIGNER: contract.x,
    CAFECA_BORG_NODE: "1", BORG_CHAIN_ID: String(chainId), CAFECA_PEER_PROOF: "test",
  });
  await startStation(read);
  const release = hashOf(publish());
  const current = Date.now();
  writeFileSync("test.health", JSON.stringify({ ok: true, at: current, healthySince: current - 360_000,
    height: 42, hash: "0x" + "f".repeat(64), peers: 1, tip: 42 }));
  const fake = fakeNode({ metrics: { base: 0 } });
  const methods = new Set<string>();
  let nonce = "0x0", balance = "0x100000000000000000000";
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) === BORG_NODE.metrics) return fake(url, init);
    assert.equal(new URL(String(url)).href, new URL(BORG_NODE.rpc).href);
    const request = JSON.parse(String(init?.body));
    if (Array.isArray(request)) return fake(url, init);
    const { id, method } = request;
    methods.add(method);
    const result = method === "eth_getTransactionCount" ? nonce :
      method === "eth_getBalance" ? balance : method === "eth_getCode" ? "0x" : null;
    assert.ok(result);
    return Response.json({ id, jsonrpc: "2.0", result });
  });
  const built = program(plan, chainId);
  const body = { anchor, release, revision: 0, chainId, genesis, issued: current, expires: current + 600_000,
    plan, digest: built.digest, completed: [] };
  const request = { body, proofs: [contract.sign("deployment", body)] };
  await assert.rejects(previewOperation("deploy", { ...request, proofs: [worker.sign("deployment", body)] }));
  balance = "0x0";
  await assert.rejects(previewOperation("deploy", request), /BOLT_INSUFFICIENT/);
  balance = "0x100000000000000000000";
  nonce = "0x1";
  await assert.rejects(previewOperation("deploy", request), /RECONCILE_NONCE/);
  nonce = "0x0";
  const view = await previewOperation("deploy", request);
  assert.deepEqual(view.execution, { kind: "owner", chainId, payer: deployer.address, completed: 0, count: 1,
    principal: "0", fees: String(built.fee), maximum: String(built.ceiling) });
  const a = approvalPayload("deploy", request, view.base, "測試主人合約工廠", null);
  const result = await approveOperation(first.key.intent(first.staff, "activation", a), a);
  assert.ok("pending" in result && result.pending);
  const b = { ...a, proposal: result.pending.id };
  const approved = await approveOperation(second.key.intent(second.staff, "activation", b), b);
  assert.ok(approved.approved);
  const overview = await activationStatus(second.staff);
  assert.equal(overview.lastOrderKind, "owner");
  const order = overview.order;
  assert.ok(order);
  assert.deepEqual([...methods].sort(), ["eth_getBalance", "eth_getCode", "eth_getTransactionCount"]);
  assert.equal(built.steps.length, 1);
  const step = built.steps[0];
  const tx = { type: "eip1559" as const, data: step.data, gas: step.gas, nonce: 0, value: 0n, chainId,
    maxFeePerGas: BigInt(plan.maxFee), maxPriorityFeePerGas: BigInt(plan.priority) };
  const raw = await deployer.signTransaction(tx);
  const issue = (changes: Record<string, unknown> = {}) => {
    const payload = { order: hashOf(order), release, anchor, issued: Date.now(), expires: current + 120_000,
      hashes: [keccak256(raw)], ...changes };
    const signed = certificate("dispatch", payload);
    return { body: payload, proofs: [worker.sign("dispatch", payload), ...signed.proofs] };
  };
  const packet = { order, authorization: issue(), signed: [raw] };
  const proof = await dispatchProof(packet, anchor);
  assert.equal(proof.steps[0].hash, keccak256(raw));
  await assert.rejects(dispatchProof(packet, hashOf("another-site")));
  await assert.rejects(dispatchProof({ ...packet, authorization: issue({ expires: current - 10 }) }, anchor));
  await assert.rejects(dispatchProof({ ...packet, authorization: certificate("dispatch", packet.authorization.body) }, anchor));
  await assert.rejects(dispatchProof({ ...packet, order: { ...order, decision: { ...order.decision, reason: "違反原授權" } } }, anchor));
  const changed = await deployer.signTransaction({ ...tx, value: 1n });
  await assert.rejects(dispatchProof({ ...packet, signed: [changed], authorization: issue({ hashes: [keccak256(changed)] }) }, anchor));
  await assert.rejects(previewOperation("deploy", request), /RECONCILE_PREVIOUS_ORDER/);
  assert.equal((await read()).borgSettings?.ownerFactory, undefined);
  t.mock.method(Date, "now", () => order.decision.expires + 1);
  const expired = await activationStatus(second.staff);
  assert.equal(expired.order, null);
  assert.equal(expired.lastOrderKind, "owner");
});
