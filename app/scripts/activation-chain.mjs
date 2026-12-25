import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { encodeFunctionData, hexToBigInt } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { chain } from "./identity-anvil.mjs";

// Info: (20261225 - Luphia) 只用隨機本機 Anvil、臨時簽署者和測試資產。合約按工作計畫實際建立，再按相同高度讀回全部權限。
test("受管部署計畫及完整匯入核對", { timeout: 180000 }, async t => {
  for (const key of Object.keys(process.env)) if (/^(CAFECA_|BORG_|KEY_BACKEND|KYC_|CALOUD_|RPC_|DEPLOYER_|PKCS11_)/.test(key))
    delete process.env[key];
  const { client, fund } = await chain(t);
  const { program, executeAbi } = await import("../src/server/activation/program.ts");
  const { deployment, verifyArtifact } = await import("../src/server/activation/contract-policy.ts");
  const { verifyRaw, finalizedStep, remaining } = await import("../src/server/activation/transactions.ts");
  const { inspectAt } = await import("../src/server/activation/contract-chain.ts");
  const acct = () => privateKeyToAccount(generatePrivateKey());
  const service = acct();
  await fund(service);
  const members = [acct(), acct(), acct()].sort((a, b) => hexToBigInt(a.address) < hexToBigInt(b.address) ? -1 : 1);
  const limits = { perTx: "5000000", daily: "7000000", stake: "1000000000000000", delay: 86400, deposit: "2000000000000000",
    tiers: [1, 2, 3].map(i => ({ wei: String(i * 10 ** 9), ops: 12 * i })) };
  const roles = { deployer: service.address, members: members.map(a => a.address), threshold: 2, anchor: acct().address,
    wallet: { kyc: acct().address, card: acct().address, guardian: acct().address, relay: acct().address, policySigner: acct().address, ...limits } };
  const input = { kind: "wallet", roles, nonce: 0, maxFee: "5000000000", priority: "10000000", maximum: "5000000000000000000" };
  const id = await client.getChainId();
  assert.equal(id, 31337);
  assert.throws(() => program({ ...input, maximum: "1" }, id), /BUDGET_EXCEEDED/);
  assert.throws(() => program({ ...input, roles: { ...roles, anchor: service.address } }, id), /ROLE_CONFLICT/);
  const built = program(input, id);
  const { steps, wallet } = built;
  const genesisHash = (await client.getBlock({ blockNumber: 0n })).hash;
  const d = deployment({ ...wallet, chainId: id, genesisHash, startBlock: 1 }, id);
  const signCouncil = async c => {
    const sigs = await Promise.all(members.slice(0, 2).map(m => m.signMessage({ message: { raw: c.digest } })));
    return encodeFunctionData({ abi: executeAbi, functionName: "execute", args: [c.target, c.value, c.call, sigs] });
  };
  const signed = [];
  for (const step of steps) {
    const { nonce, to, value, gas, created, council } = step;
    const data = council ? await signCouncil(council) : step.data;
    const serializedTransaction = await service.signTransaction({ type: "eip1559", chainId: id, to, data, value, gas, nonce,
      maxFeePerGas: BigInt(input.maxFee), maxPriorityFeePerGas: BigInt(input.priority), accessList: [] });
    const expected = await verifyRaw(built, nonce, id, serializedTransaction);
    await assert.rejects(verifyRaw(built, nonce, id + 1, serializedTransaction), /TX_NOT_APPROVED/);
    signed.push(serializedTransaction);
    const hash = await client.sendRawTransaction({ serializedTransaction });
    const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 25, timeout: 8000 });
    assert.equal(expected, hash);
    assert.equal(receipt.status, "success", step.name);
    await finalizedStep(client, built, nonce, hash, id, Number(receipt.blockNumber));
    if (created) assert.equal(receipt.contractAddress.toLowerCase(), created.toLowerCase(), step.name);
  }
  assert.equal(remaining(built, steps.length).principal, 0n);
  const block = await client.getBlock();
  const inspect = (policy = roles) => inspectAt(client, d, policy, block.number, block.hash);
  const evidence = await inspect();
  assert.ok(evidence.walletVector);
  assert.equal(Object.keys(evidence.code).length, 22);
  assert.ok(evidence.links >= 30);
  await assert.rejects(inspect({ ...roles, anchor: service.address }), /ROLE_HISTORY_MISSING/);
  await assert.rejects(inspect({ ...roles, wallet: { ...roles.wallet, stake: "90000000000000000" } }), /PAYMASTER_UNFUNDED/);
  await assert.rejects(inspect({ ...roles, wallet: { ...roles.wallet, daily: "7999999" } }), /IMMUTABLE_MISMATCH/);
  await assert.rejects(inspectAt(client, d, roles, block.number, genesisHash), /BLOCK_CHANGED/);
  const runtime = await client.getCode({ address: wallet.multisig });
  assert.throws(() => verifyArtifact("CafecaMultisig", "0x00" + runtime.slice(4), {}), /UNTRUSTED_CODE/);
  const { deliver } = await import("../src/server/activation/worker.ts");
  const { keccak256 } = await import("viem");
  const { wallet: omitted, ...anchorRoles } = roles;
  assert.ok(omitted);
  const plan = program({ ...input, roles: anchorRoles, kind: "anchor", nonce: steps.length }, id);
  const pending = await Promise.all(plan.steps.map(async s => {
    const raw = await service.signTransaction({ type: "eip1559", chainId: id, data: s.data, value: s.value, gas: s.gas, nonce: s.nonce,
      maxFeePerGas: BigInt(input.maxFee), maxPriorityFeePerGas: BigInt(input.priority), accessList: [] });
    return { hash: keccak256(raw), raw };
  }));
  const ledger = mkdtempSync(join(tmpdir(), "cafeca-ledger-"));
  t.after(() => rmSync(ledger, { recursive: true, force: true }));
  let sent = 0;
  const fault = { ...client, async sendRawTransaction(request) {
    sent++;
    const result = await client.sendRawTransaction(request);
    if (sent === 1) throw new Error("SYNTHETIC_TIMEOUT");
    return result;
  } };
  const send = (n, commit) => deliver(fault, plan, id, pending.slice(0, n).map(s => s.hash), pending.slice(n),
    ledger, Date.now() + 30000, async () => Number(await client.getBlockNumber({ cacheTime: 0 })), commit);
  assert.equal((await send(0, false)).sent, 0);
  await assert.rejects(send(0, true), /SYNTHETIC_TIMEOUT/);
  await assert.rejects(send(0, true), /REAPPROVE_REMAINDER/);
  assert.equal(sent, 1);
  assert.equal((await send(1, true)).sent, 1);
  assert.equal((await send(1, true)).sent, 0);
  assert.equal(sent, 2);
  t.diagnostic("已確認 " + signed.length + " 筆本機收據、" + Object.keys(evidence.code).length + " 個地址及 " + evidence.links + " 項引用");
});
