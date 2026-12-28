import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { parseTransaction, recoverTransactionAddress, toHex, type Address, type Hex, type PublicClient } from "viem";
import type { Vault } from "./managed-wallet";

// Info: (20261228 - Luphia) 先設定獨立測試網再載入伺服器模組，所有站台、帳戶及交易均為本次合成。
const chainId = 0xcafeca;
const genesis = "0x" + "7".repeat(64);
const head = { height: 44, hash: ("0x" + "5".repeat(64)) as Hex };
const roles = new Set(["claim", "deploy"]);

async function fixture() {
  Object.assign(process.env, { CAFECA_BORG_PROFILE: "dedicated-v1", CAFECA_BORG_NODE: "1",
    BORG_CHAIN_ID: String(chainId), CAFECA_BORG_GENESIS: genesis, PUBLIC_ORIGIN: "https://isolated-activation.caloud.tw" });
  const { soloFixture } = await import("@/test/pilot");
  const { provision } = await import("./managed-wallet");
  const { claimBudget, pilotLimits } = await import("./pilot");
  const { preparePilot } = await import("./pilot-tools");
  const f = await soloFixture();
  for (const dir of [...roles, "ledger"]) mkdirSync(dir, { mode: 0o700 });
  const vault = (role: Vault["role"]): Vault => ({ role, dir: role, anchor: f.site.anchor, wrap: randomBytes(32) });
  const wallet = vault("deploy"), payer = vault("claim");
  const recipient = provision(wallet).address;
  const sponsor = provision(payer).address;
  const owner = f.plans.deployer.address;
  const mining = { seat: 1, owner, sponsor, until: Date.now() + 300_000, feeWei: String(claimBudget) };
  for (const p of [f.plans.wallet, f.plans.owner]) p.plan.roles.deployer = recipient;
  const release = preparePilot(f.profile, f.roster, { ...f.evidence, mining }, f.plans.wallet, f.plans.owner);
  f.publish(release);
  const p = release.pilot!;
  const target = BigInt(pilotLimits(p).maximum);
  const state = { balance: 0n, reward: 0n, gasBalance: claimBudget, status: 1, owner, recipient, nonce: 0, pending: 0,
    gasPending: 0, chainId, genesis, fee: 10_000_000n, seconds: 0, occupied: false, latest: 0n, writes: 0, estimates: 0 };
  type Query = { address: Address; blockTag?: string };
  const mock = {
    async getChainId() { return state.chainId; },
    async getBlock({ blockNumber }: { blockNumber: bigint }) {
      return { number: blockNumber, hash: blockNumber ? head.hash : state.genesis, baseFeePerGas: state.fee,
        timestamp: BigInt(Math.floor(Date.now() / 1000) - state.seconds) };
    },
    async getCode({ address }: Query) { return state.occupied && ![sponsor, recipient].includes(address) ? "0xfe" : "0x"; },
    async getBalance({ address, blockTag }: Query) {
      return address === sponsor ? state.gasBalance : state.balance + (blockTag === "latest" ? state.latest : 0n);
    },
    async getTransactionCount({ address, blockTag }: Query) {
      return address === sponsor ? (blockTag === "pending" ? state.gasPending : 0) :
        address === recipient ? (blockTag === "pending" ? state.pending : state.nonce) : 0;
    },
    async readContract({ functionName }: { functionName: string }) {
      return functionName === "validator" ? [state.owner, state.recipient, 1000n, state.status, 0n, "0x"] : state.reward;
    },
    async simulateContract() { return { result: state.reward }; },
    async request({ method, params }: { method: string; params: { gas: string }[] }) {
      assert.equal(method, "eth_estimateGas");
      assert.equal(params[0].gas, toHex(120_000n));
      state.estimates++;
      return toHex(74_000n);
    },
    async sendRawTransaction({ serializedTransaction: tx }: { serializedTransaction: `0x02${string}` }) {
      state.writes++;
      assert.equal(await recoverTransactionAddress({ serializedTransaction: tx }), sponsor);
      const { claimData, claimTransaction } = await import("./mining-transaction");
      const parsed = parseTransaction(tx);
      assert.equal(parsed.data, claimData);
      assert.equal(parsed.chainId, chainId);
      assert.equal(parsed.to?.toLowerCase(), claimTransaction.to.toLowerCase());
      assert.equal(parsed.nonce, 0);
      assert.equal(parsed.value ?? 0n, 0n);
      assert.equal(parsed.gas, claimTransaction.gas);
      assert.equal(parsed.maxFeePerGas, claimTransaction.maxFeePerGas);
      throw new Error("LOST_RESPONSE");
    },
  };
  const client = mock as unknown as PublicClient;
  const { inspectFunding } = await import("./funding");
  const { harvest } = await import("./mining-worker");
  return { f, p, release, state, target, sponsor, owner, recipient, wallet, payer,
    inspect: (policy = p) => inspectFunding(client, policy, "wallet", head),
    mine: () => harvest(client, payer, "ledger", async () => head) };
}

test("部署與領款使用獨立的私有卷，拒絕覆寫、錯站、替換地址、錯鑰、改檔及寬鬆權限", async () => {
  const { wallet, payer, recipient, sponsor } = await fixture();
  const { provision, walletIdentity } = await import("./managed-wallet");
  assert.notEqual(recipient, sponsor);
  assert.deepEqual(walletIdentity(wallet, recipient), { role: "deploy", chainId, anchor: wallet.anchor, address: recipient });
  assert.throws(() => provision(wallet), /ACCOUNT_EXISTS/);
  assert.throws(() => walletIdentity({ ...wallet, anchor: "a".repeat(64) }, recipient));
  assert.throws(() => walletIdentity({ ...wallet, role: "claim" }, recipient));
  assert.throws(() => walletIdentity({ ...wallet, wrap: payer.wrap }, recipient));
  assert.throws(() => walletIdentity(wallet, sponsor));
  const file = "deploy/account.sealed";
  const box = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(box).sort(), ["address","ciphertext","iv","tag","v"]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  chmodSync(file, 0o640);
  assert.throws(() => walletIdentity(wallet, recipient), /PRIVATE_FILE/);
  chmodSync(file, 0o600);
  writeFileSync(file, JSON.stringify({ ...box, ciphertext: "00".repeat(32) }));
  assert.throws(() => walletIdentity(wallet, recipient));
});

test("Runner 只讀該工作的獨立包裝鑰，不能同時掛載兩把或帶入第二種來源", async () => {
  const { mountedWrap } = await import("./managed-wallet");
  const dir = mkdtempSync(join(tmpdir(), "cafeca-test-wrap-"));
  try {
    const name = join(dir, "cafeca-deploy-wrap");
    const key = randomBytes(32).toString("hex");
    assert.equal(mountedWrap(dir, "deploy", key), key);
    writeFileSync(name, key + "\n", { mode: 0o400 });
    assert.equal(mountedWrap(dir, "deploy"), key);
    assert.throws(() => mountedWrap(dir, "deploy", key), /WALLET_ISOLATION/);
    assert.throws(() => mountedWrap(dir, "claim"), /WALLET_ISOLATION/);
    chmodSync(name, 0o644);
    assert.throws(() => mountedWrap(dir, "deploy"), /PROTECTED_WRAP_REQUIRED/);
    chmodSync(name, 0o400);
    writeFileSync(join(dir, "cafeca-claim-wrap"), randomBytes(32).toString("hex"), { mode: 0o400 });
    assert.throws(() => mountedWrap(dir, "deploy"), /WALLET_ISOLATION/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("專用鏈的雙簽才能指定第一席、固定代付上限與時間，不能與治理角色共用", async () => {
  const { f, p, release, target, recipient } = await fixture();
  const { signedRelease } = await import("./approval");
  const { claimBudget, pilotBudget, pilotLimits, planPin } = await import("./pilot");
  const { publicWorkerEnvironment } = await import("./trust");
  assert.deepEqual(signedRelease(f.site.anchor), release);
  assert.equal(target + claimBudget + BigInt(pilotLimits(p).remaining), pilotBudget);
  assert.equal(planPin(f.body.pilot!), (await import("./trust")).hashOf([chainId, genesis, f.body.pilot!.wallet, f.body.pilot!.owner]));
  for (const patch of [{ seat: 2 }, { sponsor: p.wallet.roles.members[0] }, { feeWei: "3600000000001" },
    { until: release.expires }, { until: release.issued }, { sponsor: p.mining!.owner }, { owner: recipient }, { data: "0x" }]) {
    f.publish({ ...release, pilot: { ...p, mining: { ...p.mining, ...patch } } });
    assert.throws(() => signedRelease(f.site.anchor));
  }
  for (const key of ["CAFECA_REWARD_WRAP", "CAFECA_DEPLOY_WALLET_WRAP"]) {
    process.env[key] = "not-allowed";
    assert(!publicWorkerEnvironment());
    delete process.env[key];
  }
});

test("餘額足夠不領款，等待結算不出碼。區塊過期、鏈錯誤、身分不符或交易未決均停下", async () => {
  const { state, inspect, target, mine, owner } = await fixture();
  assert.equal((await inspect()).state, "mining");
  assert.equal((await mine()).status, "MINING");
  const initial = { ...state };
  for (const change of [{ chainId: 28222 }, { genesis: head.hash }, { seconds: 90 }, { seconds: -120 }, { pending: 1 },
    { gasPending: 1 }, { latest: 1n }, { recipient: owner }, { status: 0 }, { occupied: true }, { fee: 99_000_000n }]) {
    Object.assign(state, initial, change);
    await assert.rejects(inspect());
    await assert.rejects(mine());
  }
  Object.assign(state, initial, { balance: target, reward: 10n ** 19n });
  assert.equal((await inspect()).state, "ready");
  assert.equal((await mine()).status, "FUNDED");
  assert.equal(state.writes + state.estimates, 0);
});

test("領款回應遺失只留雜湊，後續不得再次送出或讓管理員重複補款", async () => {
  const { state, inspect, p, target, mine } = await fixture();
  const { visibleFunding, disposition } = await import("./funding-ledger");
  state.reward = target;
  assert.equal((await inspect()).state, "claiming");
  await assert.rejects(mine(), /LOST_RESPONSE/);
  const row = disposition(p, "ledger");
  assert.ok(row?.action === "claimed");
  assert.match(row.hash, /^0x[0-9a-f]{64}$/);
  assert.deepEqual(disposition({ ...p, mining: { ...p.mining!, until: Date.now() + 500_000 } }, "ledger"), row);
  state.balance = target;
  assert.equal(visibleFunding(p, await inspect(), "ledger").state, "blocked");
  const confirm = "ledger/" + row.hash.slice(2) + ".confirmed";
  writeFileSync(confirm, JSON.stringify({ hash: head.hash }), { mode: 0o600 });
  assert.equal(visibleFunding(p, await inspect(), "ledger").state, "blocked");
  writeFileSync(confirm, JSON.stringify({ hash: row.hash }));
  assert.equal(visibleFunding(p, await inspect(), "ledger").state, "ready");
  state.balance = 0n;
  await assert.rejects(mine(), /RECONCILE_REWARD/);
  state.reward = 0n;
  state.status = 2;
  assert.equal(visibleFunding(p, await inspect(), "ledger").state, "blocked");
  assert.equal(state.writes, 1);
});

test("領獎確定不可行才允許掃碼，金額只取本鏈差額。付款後自動切回就緒", async () => {
  const { state, inspect, mine, p, target, recipient } = await fixture();
  const { visibleFunding } = await import("./funding-ledger");
  const { transferRequest, quoteLifetime } = await import("@/lib/activation-funding");
  const { parseRecipient } = await import("@/lib/deeplink");
  state.balance = target - 1234n;
  state.status = 2;
  const disabled = await inspect();
  assert.throws(() => visibleFunding(p, disabled, "missing-ledger"), /LEDGER_REQUIRED/);
  assert.equal(visibleFunding(p, disabled, "ledger").state, "blocked");
  assert.equal((await mine()).status, "TRANSFER_ONLY");
  const quote = visibleFunding(p, await inspect(), "ledger");
  assert.ok(quote.state === "transfer");
  const uri = transferRequest(quote, Date.now());
  assert.equal(uri, "ethereum:" + recipient + "@13303498?value=1234");
  assert.deepEqual(parseRecipient(uri!, undefined, chainId), { to: recipient, amount: 1234n });
  assert.throws(() => parseRecipient(uri!, undefined, 28222));
  assert.throws(() => parseRecipient(uri! + "&value=9", undefined, chainId));
  assert.throws(() => parseRecipient(uri!.replace("value=1234", "value=1.2"), undefined, chainId));
  assert.equal(transferRequest({ ...quote, chainId: 28222 }, Date.now()), null);
  assert.equal(transferRequest({ ...quote, shortfallWei: "1235" }, Date.now()), null);
  assert.equal(transferRequest(quote, quote.checkedAt + quoteLifetime), null);
  state.status = 1;
  state.reward = target;
  await assert.rejects(mine(), /RECONCILE_REWARD/);
  state.balance = target;
  assert.equal(visibleFunding(p, await inspect(), "ledger").state, "ready");
  assert.equal(state.writes, 0);
});

test("舊鏈配置沒授權出塊時不動他人收益。沒有首筆手續費或到期只讀差額", async () => {
  const { state, inspect, p, target } = await fixture();
  const legacy = { ...p };
  delete legacy.mining;
  state.balance = target;
  assert.equal((await inspect(legacy)).state, "ready");
  state.balance = 0n;
  assert.equal((await inspect(legacy)).state, "transfer");
  state.gasBalance = 0n;
  assert.equal((await inspect()).state, "transfer");
  state.gasBalance = 3600000000000n;
  assert.equal((await inspect({ ...p, mining: { ...p.mining!, until: Date.now() - 10_000 } })).state, "transfer");
});


test("部署錢包只簽核定的兩批交易，領款端、未雙重確認或欠缺治理簽章時拒絕", async () => {
  const { f, p, release, recipient, payer, wallet } = await fixture();
  const { signManagedOrder } = await import("./managed-wallet");
  const { hashOf } = await import("./trust");
  const { program } = await import("./program");
  for (const [revision, plan] of [p.wallet, p.owner].entries()) {
    const compiled = program(plan, chainId);
    const issued = Date.now(), expires = issued + 60_000;
    const body = { anchor: release.anchor, release: hashOf(release), revision, chainId, genesis,
      plan, digest: compiled.digest, completed: [], issued, expires: issued + 120_000 };
    const request = { body, proofs: [f.contract.sign("deployment", body)] };
    const base = hashOf("test-base"), reason = "核對新站部署", summary = "僅驗證離線簽署";
    const operator = release.operators[0], author = f.staff.id;
    const decision = { id: "test", candidate: hashOf(request), topic: "deploy", release: body.release, base, reason, summary,
      digest: hashOf([body.release, "deploy", base, reason, summary, body, request]), author, approver: author,
      operator, reviewer: operator, key: p.credentials[0], confirmationKey: p.credentials[1], issued, expires, approved: issued };
    const order = { request, decision };
    const approval = { order: hashOf(order), anchor: body.anchor, release: body.release, issued, expires };
    const authorization = f.site.certificate("managed-sign", approval);
    const signatures: Record<string, Hex[]> = {};
    const packet = { order, authorization, signatures };
    await assert.rejects(signManagedOrder(wallet, packet), /AUTHORITY_REQUIRED/);
    authorization.proofs.push(f.worker.sign("managed-sign", approval));
    await assert.rejects(signManagedOrder(payer, packet), /MANAGED_SIGNER_REQUIRED/);
    await assert.rejects(signManagedOrder(wallet, { ...packet, order: { request, decision: { ...decision,
      confirmationKey: decision.key } } }), /PILOT_SECOND_KEY_REQUIRED/);
    await assert.rejects(signManagedOrder(wallet, { ...packet, order: { request, decision: { ...decision,
      id: "changed" } } }), /SIGNATURE_NOT_AUTHORIZED/);
    if (revision === 0) await assert.rejects(signManagedOrder(wallet, packet), /COUNCIL_SIGNATURES_REQUIRED/);
    for (const { council } of compiled.steps) if (council) {
      signatures[council.digest] = await Promise.all(f.plans.members.slice(0, 2)
        .map(k => k.signMessage({ message: { raw: council.digest } })));
    }
    const signed = await signManagedOrder(wallet, packet);
    assert.equal(signed.length, revision === 0 ? 29 : 1);
    for (const [i, serializedTransaction] of signed.entries()) {
      const raw = serializedTransaction as `0x02${string}`;
      const tx = parseTransaction(raw);
      assert.equal(tx.chainId, chainId);
      assert.equal(tx.nonce, plan.nonce + i);
      assert.equal(await recoverTransactionAddress({ serializedTransaction: raw }), recipient);
    }
  }
});


test("站外工具只能合併本次用途的三份授權，逾期、重複及缺簽均不能用", async () => {
  const { f, release } = await fixture();
  const { hashOf, certified } = await import("./trust");
  const dir = process.cwd();
  const station = (...args: string[]) => spawnSync(process.execPath,
    ["--conditions", "react-server", "--import", "tsx", "scripts/station.mts", ...args], {
      cwd: resolve(import.meta.dirname, "../../.."), encoding: "utf8", timeout: 15000,
      env: { HOME: dir, TMPDIR: dir, NODE_ENV: "test", PATH: process.env.PATH },
    });
  const path = (name: string) => resolve(dir, name + ".json");
  const people = [0, 1, 2].map(i => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    writeFileSync(path("key-" + i), JSON.stringify(privateKey.export({ format: "jwk" })), { mode: 0o600 });
    return publicKey.export({ format: "jwk" }).x!;
  });
  const body = { order: hashOf("synthetic"), anchor: release.anchor, release: hashOf(release), issued: Date.now(),
    expires: Date.now() + 120_000 };
  writeFileSync(path("site"), JSON.stringify({ ...f.profile, custodians: people.slice(0, 2) }));
  writeFileSync(path("draft"), JSON.stringify(body));
  const signatures = people.map((_, i) => {
    const signed = station("sign", "managed-sign", path("draft"), path("key-" + i));
    assert.equal(signed.status, 0);
    return signed.stdout.trim();
  });
  const combine = (proofs: string[]) => station("combine", "managed-sign", path("draft"), path("site"), people[2], ...proofs);
  const envelope = combine(signatures);
  assert.equal(envelope.status, 0);
  assert.deepEqual(certified("managed-sign", JSON.parse(envelope.stdout), people), body);
  assert.throws(() => certified("dispatch", JSON.parse(envelope.stdout), people));
  assert.equal(combine(signatures.slice(1)).status, 2);
  assert.equal(combine(signatures.map(() => signatures[0])).status, 1);
  writeFileSync(path("draft"), JSON.stringify({ ...body, expires: body.issued }));
  assert.equal(station("sign", "managed-sign", path("draft"), path("key-0")).status, 1);
});
