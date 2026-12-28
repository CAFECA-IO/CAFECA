// Info: (20261228 - Luphia) 僅由 test-wallet-mining 啟動。兩個節點、職務憑據與交易都在本次拋棄式鏈建立。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { sign } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { keccak256 } from "viem";
import { sampleDedicated, observeProgress } from "./borg-watch.mjs";
import { publish } from "./borg-bootstrap.mjs";

export async function exerciseWallet({ app, scratch, fixture, reader, producer, genesis, keys, deploy, sponsor, body, council, latest, output, fund }) {
  const { signedBytes, hashOf } = await import("../src/server/activation/trust.ts");
  const { inspectNode, chainWindow } = await import("../src/server/borg-node.ts");
  const { program } = await import("../src/server/activation/program.ts");
  const { client } = reader;
  assert.equal(body.pilot.genesis, genesis);
  const proof = join(scratch, "peer");
  const runtime = { ...fixture, HOME: scratch, CAFECA_PEER_PROOF: proof, CAFECA_BORG_GENESIS: genesis,
    CAFECA_RELEASE: process.env.CAFECA_RELEASE };
  const route = (rpc, metrics) => ({
    "http://borg-reader:8555/": "http://127.0.0.1:" + rpc,
    "http://borg-reader:9017/health": "http://127.0.0.1:" + metrics + "/health",
  });
  const paths = route(reader.rpc, reader.metrics);
  const map = { ...paths, "http://borg-producer:8555/": "http://127.0.0.1:" + producer.rpc,
    "http://borg-producer:9017/health": "http://127.0.0.1:" + producer.metrics + "/health" };
  const request = async (address, init) => {
    if (address === "http://127.0.0.1:10002/api/rpc/health") return Response.json(await inspectNode(request));
    const dest = map[new URL(address).href];
    assert(dest && new URL(dest).hostname === "127.0.0.1");
    return fetch(dest, { ...init, redirect: "error" });
  };
  // Info: (20261228 - Luphia) 測試只換容器內網的主機名稱。外部網路、重新導向與自行指定節點一律拒絕。
  const local = join(scratch, "test-local.cjs");
  writeFileSync(local, `const urls = ${JSON.stringify(paths)};
const original = globalThis.fetch;
globalThis.fetch = async (address, init) => {
  const dest = urls[new URL(address).href];
  if (!dest || new URL(dest).hostname !== "127.0.0.1") throw Error("TEST_LOOPBACK_ONLY");
  return original(dest, { ...init, redirect: "error" });
};`, { flag: "wx" });
  const cli = async (script, args, { account, input, timeout = 100_000 } = {}) => {
    const wrap = account?.role === "claim" ? "CAFECA_REWARD_WRAP" : "CAFECA_DEPLOY_WALLET_WRAP";
    const env = account ? { ...runtime, [wrap]: account.wrap.toString("hex") } : runtime;
    const file = join(app, ".next/standalone/scripts", script + ".cjs");
    const signing = args[0] === "sign";
    const child = spawn(process.execPath, ["--require", local, file, ...args], { env, cwd: account ? join(scratch, account.role) : scratch,
      stdio: ["pipe","pipe","pipe", signing ? "pipe" : "ignore"], timeout });
    let result = "", diagnostic = "", txs = "";
    child.stdout.on("data", part => { result += part; });
    child.stderr.on("data", part => { diagnostic += part; });
    if (signing) child.stdio[3].on("data", part => { txs += part; });
    child.stdin.end(input && JSON.stringify(input));
    const code = await new Promise((resolve, reject) => { child.once("close", resolve); child.once("error", reject); });
    assert.equal(code, 0, [script, args[0], args[1], diagnostic.match(/^[A-Z_ ]{3,100}/)?.[0] ?? "CHECK_FAILED"].join(" "));
    if (!signing) return JSON.parse(result);
    const receipt = JSON.parse(result);
    assert.equal(receipt.submitted, 0);
    const signed = JSON.parse(txs);
    assert.equal(receipt.count, signed.length);
    return signed;
  };
  mkdirSync(join(scratch, "deployment-inbox"), { mode: 0o700 });
  mkdirSync(join(scratch, "ledger"), { mode: 0o700 });
  mkdirSync(join(scratch, "claim", "funding-ledger"), { mode: 0o700 });
  const orders = join(scratch, "ledger");
  const release = hashOf(body);
  const { anchor } = body;
  const attest = (purpose, value, signers) => ({ body: value, proofs: signers.map(i =>
    sign(null, signedBytes(purpose, value), keys[i].privateKey).toString("base64url")) });
  const send = async (slot, packet) => {
    const result = await cli("deployment-wallet", ["publish", slot], { input: packet });
    assert.deepEqual(result.reference, { slot, digest: hashOf(packet) });
  };
  let sample;
  const measure = async () => {
    const snapshot = await sampleDedicated(request).catch(() => null);
    sample = observeProgress(sample, snapshot, Date.now());
    publish(proof + ".health", JSON.stringify(sample));
  };
  const started = Date.now();
  while (true) {
    assert(Date.now() - started < 510_000, "LOCAL_SYNC_TIMEOUT");
    await measure();
    const status = chainWindow(await inspectNode(request), sample);
    if (status.ready) {
      output({ stage: "LOCAL_PAIR", height: sample.height, seconds: status.seconds });
      break;
    }
    if (!sample.ok || status.seconds % 60 < 10) output({ stage: "SYNC", height: sample.height, seconds: status.seconds });
    await delay(10_000);
  }
  const stop = new AbortController();
  const monitor = (async () => {
    while (!stop.signal.aborted) {
      await delay(6000, null, { signal: stop.signal }).catch(() => {});
      if (!stop.signal.aborted) await measure();
    }
  })();
  try {
    const claim = () => fund(job => {
      assert.deepEqual(job.networks, ["project"]);
      assert.deepEqual(job.secrets, ["cafeca-claim-wrap"]);
      const { HOME, ...rest } = runtime;
      assert.equal(HOME, scratch);
      assert.deepEqual(job.environment, { ...rest, CAFECA_PEER_PROOF: "/app/borg-evidence/peer" });
      return cli("deployment-wallet", job.command.slice(1), { account: sponsor, timeout: 930_000 });
    });
    assert.equal((await claim()).status, "CLAIM_CONFIRMED");
    assert.equal((await claim()).status, "FUNDED");
    const paid = await client.getTransactionCount({ address: sponsor.address });
    const feeWei = 3600000000000n - await client.getBalance({ address: sponsor.address });
    assert(paid === 1 && feeWei > 0n && feeWei <= 3600000000000n);
    assert.equal(await client.getTransactionCount({ address: deploy.address }), 0);
    const before = await client.getBalance({ address: deploy.address });
    output({ stage: "REWARD_CHECKED", paid, feeWei: String(feeWei), balance: String(before), deployNonce: 0 });
    // Info: (20261228 - Luphia) 下方決議為本機合成。兩把實際測試憑證的核准由瀏覽器與 pilot-chain 另行驗證。
    let spent = 0n, tips = 0n;
    for (const [revision, kind] of ["wallet", "owner"].entries()) {
      await latest();
      const limit = kind === "wallet" ? 29 : 1;
      const built = program(body.pilot[kind], body.pilot.chainId);
      const draft = await cli("activation-evidence", ["planned", kind]);
      assert.equal(draft.digest, built.digest);
      const request = attest("deployment", draft, [2]);
      await send(kind, request);
      const issued = Date.now(), expires = issued + 240_000;
      const operator = body.operators[0], [key, confirmationKey] = body.pilot.credentials;
      const base = hashOf("local"), summary = "本機模擬", reason = "合成";
      const decision = { id: "local", candidate: hashOf(request), topic: "deploy", release, base, reason, summary,
        digest: hashOf([release, "deploy", base, reason, summary, draft, request]), author: "test", approver: "test",
        operator, reviewer: operator, key, confirmationKey, issued, expires, approved: issued };
      const order = { request, decision };
      const original = join(scratch, "order-" + kind);
      writeFileSync(original, JSON.stringify(order), { flag: "wx", mode: 0o600 });
      const permit = await cli("activation-evidence", ["managed-sign", original]);
      assert.equal(permit.anchor, anchor);
      assert.equal(permit.release, release);
      assert.equal(permit.order, hashOf(order));
      const signatures = {};
      for (const { council: c } of built.steps) if (c) {
        signatures[c.digest] = await Promise.all(council.slice(0, 2).map(k => k.signMessage({ message: { raw: c.digest } })));
      }
      const signed = await cli("deployment-wallet", ["sign", "deploy"], { account: deploy,
        input: { order, authorization: attest("managed-sign", permit, [0,1,3]), signatures } });
      assert.equal(signed.length, limit);
      const hashes = signed.map(tx => keccak256(tx));
      const signedFile = join(scratch, "signed-" + kind);
      writeFileSync(signedFile, JSON.stringify(signed), { flag: "wx", mode: 0o600 });
      const dispatch = await cli("activation-evidence", ["dispatch", original, signedFile]);
      assert.deepEqual(dispatch.hashes, hashes);
      const packet = { order, authorization: attest("dispatch", dispatch, [0,1,3]), signed };
      const file = join(scratch, "packet-" + kind);
      writeFileSync(file, JSON.stringify(packet), { flag: "wx", mode: 0o600 });
      assert.equal((await cli("deploy-worker", ["check", file, orders])).sent, 0);
      const confirmed = await cli("deploy-worker", ["submit", file, orders], { timeout: 240_000 });
      assert.equal(confirmed.sent, limit);
      assert.deepEqual(confirmed.receipts, hashes);
      const results = join(scratch, "results-" + kind);
      writeFileSync(results, JSON.stringify({ revision, receipts: hashes, ...(kind === "owner" ? { previous: null } : {}) }), { flag: "wx", mode: 0o600 });
      const purpose = kind === "wallet" ? "contracts" : "owner";
      const evidence = await cli("activation-evidence", [purpose, results]);
      await send(kind === "wallet" ? "contracts" : "factory", attest(purpose, evidence, [2]));
      // Info: (20261228 - Luphia) 部署者也是第一席收款人。逐筆從區塊與收據計算該席收到的優先費，支出上限仍按毛額驗收。
      let gross = 0n, credited = 0n;
      for (const hash of hashes) {
        const receipt = await client.getTransactionReceipt({ hash });
        const block = await client.getBlock({ blockNumber: receipt.blockNumber });
        assert.equal(block.hash, receipt.blockHash);
        assert(receipt.effectiveGasPrice >= block.baseFeePerGas);
        gross += receipt.gasUsed * receipt.effectiveGasPrice;
        if (block.miner.toLowerCase() === deploy.address.toLowerCase())
          credited += receipt.gasUsed * (receipt.effectiveGasPrice - block.baseFeePerGas);
      }
      assert.equal(gross, BigInt(evidence.receipts.feeWei));
      spent += built.principal + gross;
      tips += credited;
      output({ stage: "CONFIRMED", kind, count: hashes.length, height: evidence.block });
    }
    const after = await client.getBalance({ address: deploy.address });
    assert.equal(await client.getTransactionCount({ address: deploy.address }), 30);
    output({ stage: "LOCAL_LEDGER", grossWei: String(spent), creditedWei: String(tips), netWei: String(before - after) });
    assert.equal(before - after + tips, spent);
    assert(spent + feeWei <= BigInt(body.pilot.budgetWei));
    output({ stage: "LOCAL_COMPLETED", paid, deployNonce: 30, totalWei: String(spent + feeWei) });
  } finally {
    stop.abort();
    await monitor;
  }
}
