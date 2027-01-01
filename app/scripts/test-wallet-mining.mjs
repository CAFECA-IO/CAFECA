// Info: (20261228 - Luphia) 拋棄式 Borg 真節點測試。只使用本機回送、隨機金鑰、隔離資料夾與縮短的測試結算週期。
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createPublicClient, http } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { checkGenesis, checkPlan, configureMining } from "../../deploy/caloud/dedicated/start.cjs";
import { runWalletStage } from "../../deploy/caloud/dedicated/run-wallet.mjs";

const quickOperations = process.argv[3] === "--web-borg-short";
const exercise = quickOperations || process.argv[3] === "--web-borg";
const web = exercise || ["--web", "--web-full"].includes(process.argv[3]);
const full = exercise || ["--full", "--web-full"].includes(process.argv[3]);
const topUp = process.argv[3] === "--top-up";
assert.equal(process.argv.length, full || topUp || web ? 4 : 3);
assert(!Object.keys(process.env).some(k => /^(CAFECA_|CALOUD_|BORG_|BORGCHAIN_|SESSION_SECRET|DEPLOYER_)/.test(k)));
const exe = resolve(process.argv[2]);
const app = resolve(import.meta.dirname, "..");
const worker = join(app, ".next/standalone/scripts/deployment-wallet.cjs");
const scratch = mkdtempSync(join(tmpdir(), "cafeca-mining-"));
const env = { HOME: scratch, TMPDIR: scratch, PATH: "/bin:/usr/bin", BORGCHAIN_PASSWORD_FILE: join(scratch, "password") };
const encoded = data => Buffer.from(JSON.stringify(data)).toString("base64url");
const hex = n => randomBytes(n).toString("hex");
// Info: (20270102 - Luphia) 只有拋棄式營運演練需要掌握這三把測試私鑰，絕不從環境或現有錢包讀取。
const borgMaterial = exercise ? { proposer: generatePrivateKey(), issuer: generatePrivateKey(), relayer: generatePrivateKey(),
  kyc: generatePrivateKey() } : null;
const owner = borgMaterial ? privateKeyToAccount(borgMaterial.proposer).address : "0x" + hex(20);
const chainId = 0xcafeca;
let anchor = hex(32);
let session;
const origin = "https://testsite.caloud.tw";
const keys = Array.from({ length: 5 }, () => generateKeyPairSync("ed25519"));
const [a,b,contract,work,acceptance] = keys.map(k => k.publicKey.export({ format: "jwk" }).x);
const site = { v: 2, origin, rpId: new URL(origin).hostname, project: "testsite", volume: web ? "app-data-v2" : "isolated", generation: 1,
  purpose: "pilot", environment: "production", custodians: [a,b] };
const fixture = { CAFECA_STATION: encoded(site), CALOUD_COMMIT: hex(20), CALOUD_ENV: "production", CALOUD_ORIGIN: origin,
  PUBLIC_ORIGIN: origin, CAFECA_WORKER_ANCHOR: anchor, CAFECA_DEPLOY_WORKER: "1", CAFECA_BORG_PROFILE: "dedicated-v1",
  CAFECA_BORG_NODE: "1", BORG_CHAIN_ID: String(chainId), CAFECA_CONTRACT_SIGNER: contract,
  CAFECA_WORKER_SIGNER: work, CAFECA_ACCEPTANCE_SIGNER: acceptance };
const borg = (...args) => execFileSync(exe, args, { env, cwd: scratch, encoding: "utf8", timeout: 60000 }).trim();
const children = [];
const local = async () => {
  const s = createServer();
  await new Promise((ok, fail) => { s.once("error", fail); s.listen(0, "127.0.0.1", ok); });
  const port = s.address().port;
  await new Promise(ok => s.close(ok));
  return port;
};
const output = x => console.log(JSON.stringify(x));
const vaults = new Map();
const runStage = (mode, request, handle) => {
  const bytes = Buffer.from(JSON.stringify(request));
  return runWalletStage(mode, bytes, createHash("sha256").update(bytes).digest("hex"), data => handle(data.services.wallet));
};
const isolated = job => {
  const [script, mode, role, expected] = job.command;
  assert(job.entrypoint[0] === "node" && script === "scripts/deployment-wallet.cjs" && job.network_mode === "none");
  assert.deepEqual(job.secrets, ["cafeca-" + role + "-wrap"]);
  const key = role === "claim" ? "CAFECA_REWARD_WRAP" : "CAFECA_DEPLOY_WALLET_WRAP";
  const folder = join(scratch, role), dir = join(folder, "wallet-vault");
  const fresh = mode === "provision";
  assert.deepEqual(job.volumes, ["cafeca-vault-" + role + ":/app/wallet-vault:" + (fresh ? "rw" : "ro")]);
  assert(fresh || mode === "verify");
  const wrap = fresh ? randomBytes(32) : vaults.get(role).wrap;
  if (fresh) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const out = JSON.parse(execFileSync(process.execPath, [worker, ...job.command.slice(1)], { cwd: folder,
    env: { ...job.environment, HOME: scratch, [key]: wrap.toString("hex") }, encoding: "utf8" }));
  if (fresh) vaults.set(role, { role, dir, wrap, address: out.address, anchor });
  else assert.equal(expected, vaults.get(role).address);
  return out;
};
const launch = async (name, keys, boot) => {
  const p2p = await local(), rpc = await local(), metrics = await local();
  const path = join(scratch, name + "-peer");
  const peer = borg("node-id", "--node-key", path);
  const proc = spawn(exe, ["validator", "--archive", "--genesis", "genesis.json", "--datadir", name,
    "--p2p-host", "127.0.0.1", "--p2p-port", String(p2p), "--rpc", "127.0.0.1:" + rpc, "--node-key", path,
    "--metrics", "127.0.0.1:" + metrics, ...keys.flatMap(k => ["--key", k]), ...(boot ? ["--bootnode", boot] : [])],
  { cwd: scratch, env, stdio: ["ignore","ignore","pipe"] });
  children.push(proc);
  let tail = "";
  proc.stderr.on("data", part => { tail = (tail + part.toString()).slice(-1200); });
  const client = createPublicClient({ transport: http("http://127.0.0.1:" + rpc, { retryCount: 0, timeout: 1500,
    fetchOptions: { redirect: "error" } }), cacheTime: 0 });
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) throw new Error("LOCAL_NODE_STOP " + tail.replace(/[a-f0-9]{30,}/gi,"…"));
    if (await client.getChainId().catch(() => 0) === chainId)
      return { client, metrics, rpc, boot: "/ip4/127.0.0.1/tcp/" + p2p + "/p2p/" + peer };
    await delay(250);
  }
  throw new Error("LOCAL_NODE_TIMEOUT");
};

try {
  process.umask(0o077);
  writeFileSync(env.BORGCHAIN_PASSWORD_FILE, hex(32) + "\n");
  const admin = topUp ? privateKeyToAccount(generatePrivateKey()) : null;
  const roles = ["platform","proposer","deployer","council1","council2","council3","anchor","kyc","card","guardian",
    "relay","policySigner","issuer","relayer"];
  const amounts = Object.fromEntries(roles.map(name => [name, 10]));
  const accounts = Object.fromEntries(roles.map(name => [name, "0x" + hex(20)]));
  const council = Array.from({ length: 3 }, () => privateKeyToAccount(generatePrivateKey()))
    .sort((a,b) => BigInt(a.address) < BigInt(b.address) ? -1 : 1);
  council.forEach((a,i) => { accounts["council" + (i+1)] = a.address; });
  delete accounts.deployer;
  delete amounts.deployer;
  accounts.proposer = owner;
  if (borgMaterial) {
    accounts.kyc = privateKeyToAccount(borgMaterial.kyc).address;
    accounts.issuer = privateKeyToAccount(borgMaterial.issuer).address;
    accounts.relayer = privateKeyToAccount(borgMaterial.relayer).address;
  }
  if (admin) accounts.platform = admin.address;
  Object.assign(amounts, { platform: 10000, proposer: 1000 });
  if (web) {
    const { enrollWebsite } = await import("../../experiments/identity-browser/web-deployment.mjs");
    session = await enrollWebsite({ app, scratch, site, keys, fixture, output });
    anchor = session.anchor;
    fixture.CAFECA_WORKER_ANCHOR = anchor;
  }
  const context = { namespace: "testsite-production", anchor, station: site, commit: fixture.CALOUD_COMMIT, image: hex(32) };
  const base = { chain: chainId, source: hex(20), sha256: hex(32), amounts, accounts };
  const { allocation: plan, digest } = await runStage("prepare", { ...context, base }, isolated);
  const deploy = vaults.get("deploy"), sponsor = vaults.get("claim");
  assert.notEqual(deploy.address, sponsor.address);
  checkPlan(plan);
  const args = ["genesis","--out","init.json","--chain-id",String(chainId),"--platform",accounts.platform,
    "--issuer",accounts.issuer,"--platform-nanite","10000","--no-dev-accounts","--no-free-locutus","--epoch-slots","300","--slot-seconds","2"];
  for (const name of roles.slice(2)) args.push("--fund", plan.accounts[name] + "=" + plan.amounts[name]);
  const seats = [1,2,3,4].map(i => {
    const file = "seat-" + i + ".json";
    borg("keys", "new", "--out", file);
    const publicData = borg("keys","show","--key",file);
    const pub = publicData.match(/^BLS public key\s+(0x[0-9a-f]{96})$/im)?.[1];
    const proof = publicData.match(/^proof of possession\s+(0x[0-9a-f]{192})$/im)?.[1];
    assert(pub && proof);
    args.push("--validator", ["cafeca" + i, pub, proof, owner].join(","));
    return file;
  });
  borg(...args);
  const g = JSON.parse(readFileSync(join(scratch, "init.json"),"utf8"));
  g.extraData = "0x" + Buffer.from("CAFECA pilot 0xCAFECA").toString("hex");
  delete g.devTeeRoot;
  g.timestamp = Math.floor(Date.now() / 1000) - 2;
  g.config.committeeSize = 4;
  configureMining(g, plan);
  checkGenesis(g, plan);
  assert(!g.bootnodes?.length && !g.config.bootnodes?.length);
  // Info: (20261228 - Luphia) 完整演練保留原生兩秒時槽與 300 槽結算。快速檢查只縮短拋棄式副本。
  if (!full || quickOperations) {
    if (!topUp) g.config.epochSlots = 16;
    // Info: (20270102 - Luphia) 營運演練保留實際 2 秒出塊頻率，避免 1 秒時槽快過網站既有的金鑰掃描程序。
    if (!quickOperations) g.config.slotSeconds = 1;
  }
  writeFileSync(join(scratch, "genesis.json"), JSON.stringify(g));
  const producer = await launch("producer", seats);
  const reader = await launch("reader", [], producer.boot);
  const { client, metrics } = reader;
  const genesis = (await client.getBlock({ blockNumber: 0n })).hash;
  assert.equal((await producer.client.getBlock({ blockNumber: 0n })).hash, genesis);
  Object.assign(process.env, fixture, { CAFECA_BORG_GENESIS: genesis });
  const { managedPilot } = await import("../src/server/activation/pilot-tools.ts");
  const { signedBytes } = await import("../src/server/activation/trust.ts");
  const { trustDigest } = await import("../src/server/activation/approval.ts");
  const { harvest } = await import("../src/server/activation/mining-worker.ts");
  const { inspectFunding } = await import("../src/server/activation/funding.ts");
  const terms = { perTx: "1000000000000000", daily: "3000000000000000", deposit: "10000000000000000",
    stake: "10000000000000000", delay: 86400, tiers: [{ wei: "500000000000000", ops: 3 }, { wei: "1000000000000000", ops: 6 },
      { wei: "2000000000000000", ops: 12 }] };
  const roster = web ? await session.roster(genesis) : { origin, project: site.project, anchor, commit: fixture.CALOUD_COMMIT, trust: trustDigest(),
    operators: [hex(32)], credentials: [hex(32), hex(32)].sort() };
  const evidence = { image: context.image, compose: hex(32), runner: hex(32), restore: hex(32), callbacks: [], scopes: ["openid"],
    until: Date.now() + (full ? web ? 1800_000 : 1200_000 : topUp ? 12_000 : 150_000), expires: Date.now() + (web ? 3600_000 : full ? 1800_000 : 300_000) };
  for (const invalid of [{ ...plan, sha256: null }, { ...plan, source: "" },
    { ...plan, amounts: { ...plan.amounts, proposer: 1 } }]) {
    assert.throws(() => managedPilot(site, roster, evidence, invalid, terms), /MINING_ALLOCATION/);
  }
  const body = managedPilot(site, roster, evidence, plan, terms);
  process.env.CAFECA_RELEASE = encoded({ body, proofs: keys.slice(0,2).map(k =>
    sign(null, signedBytes("pilot-release", body), k.privateKey).toString("base64url")) });
  const latest = async () => {
    for (let i = 0; i < 100; i++) {
      const state = await (await fetch("http://127.0.0.1:" + metrics + "/health", { redirect: "error", signal: AbortSignal.timeout(2000) })).json();
      if (state.finalized > 0 && state.peers > 0 && state.base === 0 && state.head_age_secs < 15) {
        const blockNumber = BigInt(state.finalized);
        const block = await client.getBlock({ blockNumber });
        assert.equal(block.hash, (await producer.client.getBlock({ blockNumber })).hash);
        return { height: state.finalized, hash: block.hash };
      }
      await delay(300);
    }
    throw new Error("LOCAL_FINALITY_TIMEOUT");
  };
  const ledger = join(scratch, "funding-ledger");
  mkdirSync(ledger, { mode: 0o700 });
  const first = await latest();
  const initial = await inspectFunding(client, body.pilot, "wallet", first);
  assert.equal(initial.balanceWei, "0");
  output({ stage: initial.state, height: first.height, chainId });
  if (web) {
    await session.run({ app, scratch, site, fixture, keys, deploy, sponsor, council, body, plan, context, reader,
      producer, latest, ledger, full, output, harvest, genesis, borgMaterial });
  } else if (admin) {
    // Info: (20261228 - Luphia) 領獎期限早於首個結算期。以合成管理帳戶模擬分次補款，兩次只轉當下差額的一部分或全部。
    const { visibleFunding } = await import("../src/server/activation/funding-ledger.ts");
    const { transferRequest } = await import("../src/lib/activation-funding.ts");
    const { parseRecipient } = await import("../src/lib/deeplink.ts");
    const inspect = async () => visibleFunding(body.pilot,
      await inspectFunding(client, body.pilot, "wallet", await latest()), ledger);
    assert.equal(initial.state, "mining");
    assert.equal(transferRequest(initial, Date.now()), null);
    assert.equal((await harvest(client, sponsor, ledger, latest)).status, "MINING");
    for (let i = 0; i < 60 && (await inspect()).state === "mining"; i++) await delay(500);
    assert.equal((await inspect()).state, "blocked");
    assert.equal((await harvest(client, sponsor, ledger, latest)).status, "TRANSFER_ONLY");
    const target = BigInt(initial.targetWei);
    let paid = 0n, receivedTips = 0n;
    for (const nonce of [0, 1]) {
      const quote = await inspect();
      assert.equal(quote.state, "transfer");
      assert.equal(quote.reason, "ended");
      const uri = transferRequest(quote, Date.now());
      const { to, amount } = parseRecipient(uri, undefined, chainId);
      assert.equal(to, deploy.address);
      assert.equal(amount, target - paid - receivedTips);
      assert.throws(() => parseRecipient(uri, undefined, 28222));
      const value = nonce === 0 ? amount / 2n : amount;
      const raw = await admin.signTransaction({ type: "eip1559", chainId, nonce, to, value, gas: 21000n,
        maxFeePerGas: 30000000n, maxPriorityFeePerGas: 10000000n });
      const hash = await client.sendRawTransaction({ serializedTransaction: raw });
      const rc = await client.waitForTransactionReceipt({ hash, pollingInterval: 500, timeout: 25_000, retryCount: 0 });
      assert.equal(rc.status, "success");
      let final = await latest();
      for (let i = 0; i < 25 && BigInt(final.height) < rc.blockNumber; i++) {
        await delay(500);
        final = await latest();
      }
      assert(BigInt(final.height) >= rc.blockNumber);
      const block = await producer.client.getBlock({ blockNumber: rc.blockNumber });
      assert.equal(block.hash, rc.blockHash);
      assert.equal(block.transactions.length, 1);
      assert.equal(block.transactions[0], hash);
      // Info: (20261228 - Luphia) 部署錢包可能同時是這個區塊的優先費收款人，下一張付款碼必須扣除已入帳的費用。
      if (block.miner.toLowerCase() === deploy.address.toLowerCase()) {
        receivedTips += rc.gasUsed * (rc.effectiveGasPrice - block.baseFeePerGas);
      }
      paid += value;
      const current = await inspect();
      const balance = paid + receivedTips;
      assert.equal(current.balanceWei, String(balance));
      assert.equal(current.shortfallWei, String(balance < target ? target - balance : 0n));
      if (nonce === 0) assert.equal(current.state, "transfer");
      else {
        assert.equal(current.state, "ready");
        assert.equal(transferRequest(current, Date.now()), null);
      }
      output({ stage: current.state, remainingWei: current.shortfallWei, confirmed: true });
    }
    assert.equal((await harvest(client, sponsor, ledger, latest)).status, "FUNDED");
    for (const a of [deploy.address, sponsor.address]) assert.equal(await client.getTransactionCount({ address: a }), 0);
    output({ stage: "TOP_UP_VERIFIED", qrHidden: true, tipWei: String(receivedTips), automatedPayments: 0, syntheticTransfers: 2 });
  } else if (full) {
    const { exerciseWallet } = await import("./test-wallet-workflow.mjs");
    const fund = handle => runStage("fund", { ...context, allocation: plan, allocationDigest: digest,
      signers: { contract, worker: work, acceptance },
      release: JSON.parse(Buffer.from(process.env.CAFECA_RELEASE, "base64url").toString("utf8")) }, handle);
    await exerciseWallet({ app, scratch, fixture, reader, producer, genesis, keys, deploy, sponsor, body, council, latest, output, fund });
  } else {
    let outcome;
    for (let i = 0; i < 60; i++) {
      outcome = await harvest(client, sponsor, ledger, latest);
      if (outcome.status !== "MINING") break;
      await delay(1000);
    }
    assert.equal(outcome.status, "CLAIM_CONFIRMED");
    const last = await latest();
    const f = await inspectFunding(client, body.pilot, "wallet", last);
    assert.equal(f.state, "ready");
    assert.equal((await harvest(client, sponsor, ledger, latest)).status, "FUNDED");
    const deployNonce = await client.getTransactionCount({ address: deploy.address });
    const paid = await client.getTransactionCount({ address: sponsor.address });
    const feeWei = 3600000000000n - await client.getBalance({ address: sponsor.address });
    assert(feeWei > 0n && feeWei <= 3600000000000n);
    assert.equal(deployNonce, 0);
    assert.equal(paid, 1);
    output({ stage: outcome.status, height: last.height, state: f.state, deployNonce, paid, feeWei: String(feeWei), local: true });
  }
} finally {
  await session?.close().catch(() => {});
  for (const proc of children.reverse()) {
    if (proc.exitCode === null && !proc.signalCode) proc.kill("SIGINT");
    for (let i = 0; i < 50 && proc.exitCode === null && !proc.signalCode; i++) await delay(100);
    if (proc.exitCode === null && !proc.signalCode) {
      proc.kill("SIGKILL");
      await new Promise(resolve => proc.once("exit", resolve));
    }
  }
  rmSync(scratch, { recursive: true, force: true });
}
