import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chain } from "./identity-anvil.mjs";
import { deploymentTag, NETWORK } from "../src/lib/config.ts";
import { publicDeployment } from "../src/lib/deployment.ts";
import { BORG_NODE } from "../src/server/borg-node.ts";
import { loadContractSettings } from "../src/server/contract-settings.ts";
import { read, update } from "../src/server/store.ts";
import { webFixture } from "../src/test/web-deployment.ts";
import { activationStatus, approveOperation, previewOperation } from "../src/server/activation/console.ts";
import { requireLiveContracts, requireOwner } from "../src/server/activation/contracts.ts";
import { resolveDelivery } from "../src/server/activation/delivery.ts";
import { hashOf } from "../src/server/activation/trust.ts";
import { gate, publishGate } from "../src/server/activation/web-gate.ts";
import { loadVotes, verifyVotes } from "../src/server/activation/web-votes.ts";
import { progress } from "../src/server/activation/web-progress.ts";
import { relayTick } from "../src/server/activation/web-relay.ts";
import { nextTask, alternatives } from "../src/app/admin/activation/workflow.ts";

// Info: (20261228 - Luphia) 僅自己的 127.0.0.1 Anvil，先用合成資料完成一次性授權。其餘交接只走網站與服務。
const purpose = process.argv[2] === "--service" ? "service" : "pilot";
test(purpose + " 一人兩把 Passkey 只續作剩餘 22 筆，兩批設定讀回，最後一筆送出後中斷仍只查收據", { timeout: 210_000 }, async t => {
  for (const k of Object.keys(process.env)) if (/^(CAFECA_|BORG_|CALOUD_|RPC_|KEY_BACKEND|DEPLOYER_|PKCS11_)/.test(k)) delete process.env[k];
  const { client, url } = await chain(t);
  assert.equal(new URL(url).hostname, "127.0.0.1");
  const chainId = await client.getChainId();
  assert.equal(chainId, 31337);
  await client.setNextBlockBaseFeePerGas({ baseFeePerGas: 0n });
  await client.mine({ blocks: 1 });
  const genesis = (await client.getBlock({ blockNumber: 0n })).hash;
  assert.notEqual(genesis, BORG_NODE.genesis);
  Object.assign(BORG_NODE, { genesis, chainId, rpc: url });
  Object.assign(NETWORK, { key: "borgchain", chainId, rpc: url });
  const request = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    if (input === BORG_NODE.metrics) {
      const head = Number(await client.getBlockNumber({ cacheTime: 0 }));
      return Response.json({ chain_id: chainId, base: 0, head, finalized: head, peers: 1, head_age_secs: 1 });
    }
    assert.equal(new URL(input).origin, url);
    return request(input, { ...init, redirect: "error" });
  });
  const { f, m, ask, address } = await webFixture(purpose);
  const budget = 23_000_000_000_000_000n;
  await client.setBalance({ address, value: budget });
  const head = async () => {
    const block = await client.getBlock();
    const height = Number(block.number);
    writeFileSync("node.health", JSON.stringify({ at: Date.now(), healthySince: Date.now() - 360_000,
      height, hash: block.hash, tip: height, ok: true, peers: 1 }));
    return { height, hash: block.hash };
  };
  const interval = setInterval(() => void publishGate(), 4000);
  t.after(() => clearInterval(interval));
  const sent = new Set();
  const rpc = { ...client, sendRawTransaction: async args => {
    const h = await client.sendRawTransaction(args);
    assert.ok(!sent.has(h));
    sent.add(h);
    if (sent.size === 7 || sent.size === 30) throw new Error("SYNTHETIC_ACK_LOST");
    return h;
  } };
  const calls = [];
  const relay = { anchor: m.anchor, client: rpc, ready: head, ask: async input => {
    calls.push(input.action);
    if (input.action !== "execute") return ask(input);
    // Info: (20261228 - Luphia) 模擬隔離簽署容器的時鐘比派送端快 120 毫秒。驗章後必須等到簽發時間，不能提早送出。
    const clock = Date.now;
    try {
      Date.now = () => clock() + 120;
      return await ask(input);
    } finally { Date.now = clock; }
  } };
  const status = async () => {
    await head();
    const s = await activationStatus(f.staff);
    assert.equal(s.order, null);
    assert.equal(s.roster.length, 1);
    assert.equal(s.individual.ready, purpose === "service");
    assert.equal(s.pilot.ready, purpose === "pilot");
    assert.deepEqual(alternatives(s, nextTask(s)), []);
    return s;
  };
  const inspect = async (topic, slot) => {
    const s = await status();
    assert.equal(nextTask(s).topic, topic);
    const reference = s.deliveries[slot].reference;
    assert.ok(reference && s.web.digest === reference.digest);
    return resolveDelivery({ topic, candidate: reference }).candidate;
  };
  let cost = 0n;
  for (const kind of ["wallet", "owner"]) {
    assert.equal(gate(m).stage, kind);
    assert.equal(await relayTick(relay), "none");
    const orderRequest = await inspect("deploy", kind);
    const before = sent.size;
    assert.equal(await relayTick(relay), "none");
    assert.equal(sent.size, before);
    assert.equal(hashOf(await inspect("deploy", kind)), hashOf(orderRequest));
    if (kind === "owner") {
      // Info: (20261228 - Luphia) 預覽和確認前各讓鏈再前進五塊，必須先追上事件索引，不能放寬三塊的上限或重送交易。
      await client.mine({ blocks: 5 });
      await delay(2600);
      const latest = await head();
      await assert.rejects(requireLiveContracts(await read()), /CONTRACT_RECHECK_REQUIRED/);
      const checked = await previewOperation("deploy", orderRequest);
      assert.equal(checked.digest, hashOf(orderRequest));
      assert.equal((await read()).keyDirectorySync.lastBlock, latest.height);
      assert.equal(sent.size, 29);
      await client.mine({ blocks: 5 });
      await delay(2600);
      await head();
      await assert.rejects(requireLiveContracts(await read()), /CONTRACT_RECHECK_REQUIRED/);
    }
    await f.approve("deploy", orderRequest);
    if (kind === "owner") {
      assert.equal((await read()).keyDirectorySync.lastBlock, (await head()).height);
      assert.equal(sent.size, 29);
    }
    let order = gate(m).order;
    assert.ok(order);
    const votes = loadVotes();
    await verifyVotes(m, order, votes);
    await assert.rejects(verifyVotes(m, order, [votes[0], votes[0]]));
    await assert.rejects(verifyVotes(m, order, [votes[1], votes[0]]));
    await assert.rejects(verifyVotes(m, order, [votes[0], { ...votes[1], sessionPin: votes[0].nonce }]));
    await assert.rejects(verifyVotes(m, { ...order, decision: { ...order.decision, reason: "他人變更" } }, votes));
    assert.equal((await status()).web.phase, "signing");
    assert.equal(await relayTick(relay), "receipt");
    if (kind === "wallet") {
      assert.equal(sent.size, 7);
      await assert.rejects(ask({ action: "execute", kind, approved: hashOf(order) }), /EEXIST/);
      assert.equal(await relayTick(relay), "approval");
      assert.equal(progress(m, kind).confirmed, 7);
      assert.equal(calls.filter(c => c === "execute").length, 1);
      // Info: (20261228 - Luphia) 推進拋棄式鏈與測試時鐘，先確認舊核准過期，再讓同一人重新核准未送出的部分。
      const now = Date.now;
      t.mock.method(Date, "now", () => now() + 301_000);
      await client.increaseTime({ seconds: 301 });
      await client.mine({ blocks: 1 });
      await publishGate();
      assert.equal(await relayTick(relay), "none");
      const next = await inspect("deploy", kind);
      assert.equal(progress(m, kind).phase, "resume");
      assert.deepEqual(next.body.completed, [...sent]);
      assert.notEqual(hashOf(orderRequest), hashOf(next));
      assert.equal(next.body.digest, orderRequest.body.digest);
      assert.equal(sent.size, 7);
      const preview = await previewOperation("deploy", next);
      assert.equal(preview.execution.count, 22);
      assert.equal(preview.execution.completed, 7);
      assert(BigInt(preview.execution.maximum) < BigInt(next.body.plan.maximum));
      await f.approve("deploy", next);
      order = gate(m).order;
      assert.deepEqual(order.request, next);
      await assert.rejects(verifyVotes(m, order, votes));
      await verifyVotes(m, order, loadVotes());
      assert.equal(await relayTick(relay), "none");
    }
    assert.equal(sent.size, kind === "wallet" ? 29 : 30);
    if (kind === "owner") assert.equal(progress(m, kind).issue, "receipt");
    await assert.rejects(ask({ action: "execute", kind, approved: hashOf(order) }), /EEXIST/);
    await delay(2600);
    assert.equal(await relayTick(relay), "none");
    assert.equal(progress(m, kind).phase, "import");
    const topic = kind === "wallet" ? "import" : "borg";
    const cert = await inspect(topic, kind === "wallet" ? "contracts" : "factory");
    assert.equal(cert.body.receipts.hashes.length, sent.size - before);
    cost += BigInt(cert.body.receipts.feeWei) + (kind === "wallet" ? 20_000_000_000_000_000n : 0n);
    await f.approve(topic, cert);
    assert.throws(() => loadVotes(), /WEB_PROOF_REQUIRED/);
    if (kind === "wallet") {
      assert.equal(gate(m).stage, "readback");
      assert.equal(await relayTick(relay), "none");
      const d = cert.body.deployment;
      await loadContractSettings();
      assert.equal(process.env.CAFECA_ACTIVE_REVISION, "1");
      const { height } = await head();
      // Info: (20261228 - Luphia) 模擬管理員掃描指紋時多出一個區塊。使用真實的臨時鏈索引器追上後才能啟用。
      const { publicClient } = await import("../src/server/chain.ts");
      for (const method of ["getBlockNumber", "getLogs", "getBlock"])
        t.mock.method(publicClient, method, (...args) => client[method](...args));
      await update(s => {
        s.keyDirectoryDeployment = deploymentTag(d);
        s.keyDirectorySync = { lastBlock: height - 1 };
      });
      const action = { action: "readback", deployment: publicDeployment(d), revision: 1 };
      assert.equal(nextTask(await status()).action, "readback");
      await approveOperation(f.first.intent(f.staff, "activation", action), action);
      const confirmed = await read();
      assert.equal(confirmed.keyDirectorySync.lastBlock, height);
      assert.equal(confirmed.activation.contracts.current.confirmed.block, height);
      assert.equal((await requireLiveContracts(confirmed)).version, 1);
    } else await requireOwner(await read());
  }
  assert.equal(gate(m).stage, "complete");
  assert.equal(await relayTick(relay), "complete");
  assert.equal((await status()).web.phase, "complete");
  assert.equal(nextTask(await status()).action, "clients");
  // Info: (20261228 - Luphia) 簽署與派送程序正常退出後，歷史心跳會到期。重新開啟網站仍須依啟用結果顯示完成。
  const now = Date.now;
  t.mock.method(Date, "now", () => now() + 31_000);
  assert.equal(progress(m, "owner").phase, "offline");
  const reopened = await status();
  assert.equal(reopened.web.phase, "complete");
  assert.equal(nextTask(reopened).title, "合約部署與設定已完成");
  assert.equal(reopened.pending.length, 0);
  assert.equal(calls.filter(x => x === "execute").length, 3);
  assert.equal(calls.filter(x => x === "evidence").length, 2);
  assert.equal(budget - await client.getBalance({ address }), cost);
  assert.ok(cost <= budget);
  assert.equal(await client.getTransactionCount({ address }), 30);
  t.diagnostic(JSON.stringify({ admins: 1, passkeys: 2, broadcasts: sent.size, resumedAfter: 7, receiptRecovery: true,
    chargedWei: String(cost), stage: "complete", registeredClients: 0 }));
});
