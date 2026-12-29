import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWalletStage } from "./dedicated/run-wallet.mjs";
import { checkPlan, checkGenesis, guard, managedAllocation, configureMining } from "./dedicated/start.cjs";
import { prepareWallets, fundWallet } from "./dedicated/wallet-jobs.mjs";
import { render, nodeServices, attachDelivery } from "./dedicated/render.mjs";

const sha = v => createHash("sha256").update(v).digest("hex");
const roles = ["platform", "proposer", "deployer", "council1", "council2", "council3",
  "anchor", "kyc", "card", "guardian", "relay", "policySigner", "issuer", "relayer"];
const amounts = Object.fromEntries(roles.map(k => [k, 10]));
Object.assign(amounts, { platform: 10000, proposer: 1000, deployer: 1 });
const accounts = Object.fromEntries(roles.map(k => [k, "0x" + sha(k).slice(-40)]));
const plan = { chain: 0xcafeca, source: "a".repeat(40), sha256: sha("test"), accounts, amounts };

test("每個工作角色獨立，創世只配置指定帳戶、協定與四個驗證席", () => {
  checkPlan(plan);
  assert.equal(Object.values(amounts).reduce((a,b) => a+b, 0), 11111);
  assert.throws(() => checkPlan({ ...plan, accounts: { ...accounts, issuer: accounts.deployer } }), /DUPLICATE_ROLE/);
  assert.throws(() => checkPlan({ ...plan, amounts: { ...amounts, proposer: 1001 } }), /ALLOCATION/);
  assert.throws(() => checkPlan({ ...plan, chain: 28222 }), /SOURCE/);
  const protocol = "0x000000000000000000000000000000000000b046";
  const alloc = Object.fromEntries(roles.map(k => [accounts[k], { code: "0x", nonce: 0, storage: {},
    balance: String(BigInt(amounts[k]) * 10n ** 18n) }]));
  alloc[protocol] = { code: "0xfe", nonce: 1, balance: "0",
    storage: { p: accounts.platform, v: accounts.proposer, i: accounts.issuer } };
  const genesis = { config: { chainId: plan.chain, committeeSize: 4, slotSeconds: 2, epochSlots: 43200,
    minBaseFeeWei: 10000000, gasLimit: 30000000 }, dev: true, timestamp: 1,
    extraData: "0x" + Buffer.from("CAFECA pilot 0xCAFECA").toString("hex"), alloc,
    devValidators: [1,2,3,4].map(n => ({ name: "cafeca" + n, owner: accounts.proposer, feeRecipient: accounts.proposer,
      stakeNanite: 1000, blsPubkey: "0x" + String(n).repeat(96), proofOfPossession: "0x" + String(n).repeat(192) })) };
  checkGenesis(genesis, plan);
  const handle = (role, address) => ({ anchor: sha("station"), role, address, chainId: plan.chain });
  const deploy = handle("deploy", accounts.deployer), claim = handle("claim", "0x" + sha("claim").slice(-40));
  const fresh = structuredClone(plan);
  delete fresh.accounts.deployer;
  delete fresh.amounts.deployer;
  const managed = managedAllocation(fresh, deploy.anchor, deploy, claim);
  assert.equal(managed.amounts.deployer, 0);
  assert.equal(managed.mining.feeWei, "3600000000000");
  assert.throws(() => managedAllocation(plan, deploy.anchor, deploy, claim), /PRESERVE_EXISTING_ACCOUNT/);
  assert.throws(() => managedAllocation(fresh, deploy.anchor, claim, deploy), /WALLET_IDENTITY/);
  assert.throws(() => managedAllocation(fresh, deploy.anchor, deploy, { ...claim, anchor: sha("other") }), /WALLET_IDENTITY/);
  assert.throws(() => managedAllocation(fresh, deploy.anchor, deploy, { ...claim, address: accounts.platform }), /CLAIM_SETUP/);
  const initialized = structuredClone(genesis);
  initialized.config.epochSlots = 300;
  initialized.alloc[accounts.deployer].balance = "0x0";
  configureMining(initialized, managed);
  checkGenesis(initialized, managed);
  assert.equal(initialized.devValidators[0].feeRecipient, deploy.address);
  assert.equal(initialized.devValidators[0].owner, accounts.proposer);
  assert(initialized.devValidators.slice(1).every(v => v.feeRecipient === accounts.proposer));
  assert.throws(() => configureMining(initialized, managed));
  for (const mutate of [g => g.config.epochSlots = 43200, g => g.config.slotSeconds = 1,
    g => g.devValidators[0].feeRecipient = accounts.platform,
    g => g.devValidators[1].feeRecipient = deploy.address, g => g.alloc[claim.address].balance = "0x0",
    g => g.alloc[claim.address].code = "0xfe", g => g.alloc[accounts.deployer].balance = "0x1"]) {
    const copy = structuredClone(initialized);
    mutate(copy);
    assert.throws(() => checkGenesis(copy, managed));
  }
  for (const mutate of [g => g.devTeeRoot = "test", g => g.devValidators[3] = g.devValidators[1],
    g => g.devValidators[1].stakeNanite = 1, g => g.alloc.extra = {}, g => g.config.chainId = 28222,
    g => g.alloc[accounts.council1].nonce = 1, g => g.alloc[accounts.deployer].balance = "1",
    g => g.alloc[protocol].code = "0x", g => delete g.alloc[protocol].storage.p]) {
    const copy = structuredClone(genesis);
    mutate(copy);
    assert.throws(() => checkGenesis(copy, plan));
  }
});

test("Runner 只有新創世可初始化兩個獨立錢包。讀回失敗時不得建立另一帳戶或開始領獎", async () => {
  const base = structuredClone(plan);
  delete base.amounts.deployer;
  delete base.accounts.deployer;
  const anchor = sha("station");
  const jobs = [];
  const identity = task => {
    jobs.push(task);
    const [, , action, role, expected] = task.command;
    assert.equal(task.readOnly, true);
    assert.deepEqual(task.ports, []);
    assert.equal(task.restart, "no");
    assert.equal(task.network, "none");
    assert.equal(task.key, role === "deploy" ? "CAFECA_DEPLOY_WALLET_WRAP" : "CAFECA_REWARD_WRAP");
    const address = "0x" + sha(role).slice(-40);
    assert.equal(expected, action === "provision" ? undefined : address);
    assert.deepEqual(task.env, action === "provision" ? { CAFECA_FIRST_GENESIS: "1" } : {});
    assert.deepEqual(task.volumes, ["cafeca-vault-" + role + ":/app/wallet-vault:" + (action === "verify" ? "ro" : "rw")]);
    return { anchor, chainId: base.chain, role, address };
  };
  for (const existing of [plan, { ...base, mining: true }, { ...base, privateKey: "refuse" },
    { ...base, chain: 28222 }, { ...base, amounts: { ...base.amounts, platform: 0 } }]) {
    await assert.rejects(prepareWallets(existing, anchor, identity));
  }
  assert.equal(jobs.length, 0);
  await assert.rejects(prepareWallets(base, anchor, task => ({ ...identity(task), extra: true })), /WALLET_IDENTITY/);
  assert.equal(jobs.length, 1);
  jobs.length = 0;
  await assert.rejects(prepareWallets(base, anchor, task => {
    const record = identity(task);
    if (task.command[2] === "verify") record.address = plan.accounts.platform;
    return record;
  }), /WALLET_READBACK/);
  assert.equal(jobs.length, 2);
  jobs.length = 0;
  const { allocation, digest } = await prepareWallets(base, anchor, identity);
  assert.deepEqual(jobs.map(j => j.command.slice(2,4).join(" ")), ["provision deploy", "verify deploy", "provision claim", "verify claim"]);
  assert.equal(digest, sha(JSON.stringify(allocation)));
  const release = { anchor, pilot: { chainId: base.chain, wallet: { roles: { deployer: allocation.accounts.deployer } },
    mining: { ...allocation.mining, owner: base.accounts.proposer } } };
  let started = 0;
  const run = job => {
    started++;
    assert.equal(job.key, "CAFECA_REWARD_WRAP");
    assert.deepEqual(job.command.slice(2), ["mine", "claim"]);
    assert.deepEqual(job.volumes, ["cafeca-vault-claim:/app/wallet-vault:ro",
      "borg-cafeca-evidence:/app/borg-evidence:ro", "cafeca-reward-status:/app/funding-ledger:rw"]);
    assert.equal(job.network, "project");
    assert.equal(job.restart, "no");
    return { status: "FUNDED" };
  };
  await assert.rejects(fundWallet(allocation, sha("another"), release, run), /MINING_RELEASE_CHANGED/);
  const invalid = structuredClone(release);
  invalid.pilot.mining.sponsor = accounts.anchor;
  await assert.rejects(fundWallet(allocation, digest, invalid, run), /MINING_RELEASE_CHANGED/);
  assert.equal(started, 0);
  assert.deepEqual(await fundWallet(allocation, digest, release, run), { status: "FUNDED" });
  assert.equal(started, 1);
});

test("隔離 Runner 的錢包工作僅掛入本職務機密，合成 Compose 不連 Docker daemon", async t => {
  const home = mkdtempSync(join(tmpdir(), "cafeca-role-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: home, DOCKER_CONFIG: home };
  const command = spawnSync("docker-compose", ["version"], { env }).status === 0 ? ["docker-compose"] : ["docker", "compose"];
  const context = { namespace: "testsite-production", image: sha("image"), commit: "a".repeat(40), anchor: sha("anchor"),
    station: { v: 2, project: "testsite", purpose: "pilot", environment: "production", volume: "site1", generation: 1,
      rpId: "testsite.caloud.tw", origin: "https://testsite.caloud.tw", custodians: ["a".repeat(43), "b".repeat(43)] } };
  const base = structuredClone(plan);
  delete base.accounts.deployer;
  delete base.amounts.deployer;
  let count = 0;
  const config = input => {
    count++;
    const result = spawnSync(command[0], [...command.slice(1), "--env-file", "/dev/null", "-p", "cafeca-wallet-job",
      "-f", "-", "config", "--format", "json"], { env, cwd: home, input: JSON.stringify(input), encoding: "utf8", timeout: 15_000 });
    assert.equal(result.status, 0, result.stderr.slice(0,200));
    const normalized = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(normalized.services), ["wallet"]);
    const service = normalized.services.wallet;
    const [, mode, role] = service.command;
    assert.equal(service.image, "sha256:" + context.image);
    assert.equal(service.read_only, true);
    assert.equal(service.runtime, "runsc");
    assert.equal(service.restart, "no");
    assert.equal(service.pull_policy, "never");
    assert.equal(service.healthcheck.disable, true);
    assert(!service.ports && !service.privileged);
    assert.equal(service.secrets.length, 1);
    assert.equal(service.secrets[0].source, "cafeca-" + role + "-wrap");
    assert(!Object.keys(service.environment).some(k => /WRAP|PRIVATE|SESSION|PASSWORD/.test(k)));
    assert(Object.values(normalized.volumes).every(v => v.external && v.name.startsWith(context.namespace + "_")));
    const vault = service.volumes.find(v => v.target === "/app/wallet-vault");
    assert.equal(vault.source, "cafeca-vault-" + role);
    assert.equal(!!vault.read_only, mode !== "provision");
    if (mode === "mine") {
      assert.equal(role, "claim");
      assert.deepEqual(Object.keys(service.networks), ["project"]);
      assert.equal(normalized.networks.project.name, "testsite-production_default");
      assert.equal(service.volumes.length, 3);
      assert(service.volumes.find(v => v.target === "/app/borg-evidence").read_only);
      assert(!service.volumes.find(v => v.target === "/app/funding-ledger").read_only);
      assert(!service.environment.CAFECA_FIRST_GENESIS);
      assert(service.environment.CAFECA_RELEASE);
      return { status: "TRANSFER_ONLY" };
    }
    assert.equal(service.network_mode, "none");
    assert.equal(service.volumes.length, 1);
    assert(!service.environment.CAFECA_RELEASE && !service.environment.CAFECA_BORG_GENESIS);
    return { role, anchor: context.anchor, chainId: plan.chain, address: "0x" + sha(role).slice(0,40) };
  };
  const stage = (mode, input) => {
    const bytes = Buffer.from(JSON.stringify(input));
    return runWalletStage(mode, bytes, sha(bytes), config);
  };
  await assert.rejects(runWalletStage("prepare", Buffer.from("{}"), sha("wrong"), config), /WALLET_JOB_PIN/);
  await assert.rejects(stage("prepare", { ...context, base, station: { ...context.station, environment: "staging" } }));
  await assert.rejects(stage("prepare", { ...context, base, privateKey: "forbidden" }));
  assert.equal(count, 0);
  const { allocation, digest } = await stage("prepare", { ...context, base });
  assert.equal(count, 4);
  const release = { proofs: ["g".repeat(86), "h".repeat(86)], body: { anchor: context.anchor, image: context.image, commit: context.commit,
    pilot: { chainId: plan.chain, origin: context.station.origin, project: context.station.project, genesis: "0x" + sha("genesis"),
      wallet: { roles: { deployer: allocation.accounts.deployer } }, mining: { ...allocation.mining, owner: accounts.proposer } } } };
  const input = { ...context, release, allocation, allocationDigest: digest,
    signers: { contract: "c".repeat(43), worker: "d".repeat(43), acceptance: "e".repeat(43) } };
  await assert.rejects(stage("fund", { ...input, image: sha("wrong") }));
  assert.equal(count, 4);
  assert.equal((await stage("fund", input)).status, "TRANSFER_ONLY");
  assert.equal(count, 5);
});

test("只對持續停滯、零同儕且出塊端仍前進的跟隨節點重撥", () => {
  const local = { head: 10, peers: 0 };
  const remote = { head: 12, head_age_secs: 2 };
  let last;
  for (let n = 0; n <= 9; n++) {
    last = guard(last, local, { ...remote, head: remote.head + n }, n * 10000);
    assert.equal(last.redial, n === 9);
  }
  assert.equal(guard(last, { ...local, peers: 1 }, remote, 95000), null);
  assert.equal(guard(last, local, { ...remote, head_age_secs: 40 }, 95000), null);
  assert.equal(guard(last, local, null, 95000), null);
  assert.equal(guard(last, local, { ...remote, head: 26 }, 130000).redial, false);
  assert.equal(guard(guard(null, local, remote, 0), local, remote, 90000).redial, false);
});

const spec = { origin: "https://abcdefgh.caloud.tw", allocation: sha("allocation"), launcher: sha("launch"),
  previousCommit: "b".repeat(40), revision: "c".repeat(40), previousSupply: sha("previous") };

test("節點只在指定 production 啟動，兩個獨立包裝鑰，跟隨端無出塊卷及公開連接埠", () => {
  const { services, volumes } = nodeServices(spec);
  const [producer, reader] = services.split("  borg-reader:");
  assert(!services.includes("ports:") && !services.includes("expose:"));
  assert.match(producer, /GEN_CAFECA_SEAT_WRAP/);
  assert.match(producer, /borg-cafeca-1-seats:\/seats/);
  assert.match(reader, /GEN_CAFECA_READER_WRAP/);
  assert.match(reader, /borg-cafeca-1-boot:\/boot:ro/);
  assert(!/seats|SEAT_WRAP|PILOT_WRAP/.test(reader));
  assert(!/READER_WRAP|PILOT_WRAP/.test(producer));
  for (const service of [producer, reader]) {
    assert(service.includes("!= production") && service.includes(spec.origin));
    assert(service.includes(spec.launcher) && service.includes(spec.allocation));
    assert(service.includes("read_only: true") && service.includes("/engine:ro"));
  }
  assert.equal(volumes.trim().split("\n").length, 6);
  assert.throws(() => nodeServices({ ...spec, origin: spec.origin + "/callback" }));
  assert.throws(() => nodeServices({ ...spec, launcher: "0".repeat(64) }));
});

test("站台換版必須核對先前完整模板與三把原核准鑰，保留原卷及 staging 模式", () => {
  const keys = ["1", "2", "3"].map(k => k.repeat(43));
  const trust = sha(JSON.stringify(["trust", ...keys, null, null, null, "1", "28222"]));
  const base = [
    "services:", "  app:", "      CAFECA_BORG_WATCH: '1'", "      RPC_URL: http://borg-node:8555",
    "      BORG_RPC_URL: http://borg-node:8555", "      BORG_CHAIN_ID: '28222'", "      - app-data-v2:/app/data",
    '        if [ "$$CALOUD_ENV" != production ]; then unset CAFECA_PILOT_WRAP_KEY CAFECA_PILOT_SUPPLY; fi',
    '"$$CALOUD_ORIGIN" = ' + spec.origin + " ]", spec.previousCommit,
    ...["CONTRACT","WORKER","ACCEPTANCE"].map((role,i) => "export CAFECA_" + role + "_SIGNER=" + keys[i]),
    "e.CAFECA_BORG_NODE,e.BORG_CHAIN_ID])", spec.previousCommit, trust,
    '        if [ "$$CALOUD_ENV" = verify ]; then exec sleep infinity; fi', "volumes:", "  app-data-v2: null", "",
  ].join("\n");
  const pins = { ...spec, previousCompose: sha(base) };
  const result = render(base, pins);
  assert(result.yaml.includes("BORG_CHAIN_ID: '13303498'") && result.yaml.includes("export BORG_CHAIN_ID=28222"));
  assert(result.yaml.includes("app-data-v2:/app/data") && result.yaml.includes(spec.previousSupply));
  assert.equal(result.template, sha(result.yaml));
  assert.match(result.yaml, /cafeca-orders:\/app\/deployment-inbox:ro/);
  assert.match(result.yaml, /cafeca-reward-status:\/app\/funding-ledger:ro/);
  assert(!/wallet-vault|CAFECA_DEPLOY_WALLET_WRAP|CAFECA_REWARD_WRAP/.test(result.yaml));
  assert.throws(() => attachDelivery(result.yaml, result.template));
  assert.throws(() => attachDelivery(base, sha("wrong")));
  assert.equal(result.trust, sha(JSON.stringify(["trust", ...keys, null, null, null, "1", "13303498", "dedicated-v1"])));
  assert.throws(() => render(base + "\n", pins));
  const swapped = base.replace(keys[0], "4".repeat(43));
  assert.throws(() => render(swapped, { ...pins, previousCompose: sha(swapped) }));
  assert.throws(() => render(base, { ...pins, revision: pins.previousCommit }));
  // Info: (20261228 - Luphia) 舊專用模板沒有交付卷。替換時比對兩個節點的完整原命令，原卷不應重新掛載到新鏈。
  const prior = result.yaml.replace("      - cafeca-orders:/app/deployment-inbox:ro\n", "")
    .replace("      - cafeca-reward-status:/app/funding-ledger:ro\n", "")
    .replace("  cafeca-orders: null\n  cafeca-reward-status: null\n", "");
  const replace = { ...pins, previousCompose: sha(prior), previousCommit: pins.revision, previousAllocation: spec.allocation,
    previousLauncher: spec.launcher, previousGenesis: "0x" + sha("original"), previousSupply: sha("sealed again"),
    revision: "e".repeat(40), launcher: sha("new version"), allocation: sha("new addresses") };
  const updated = render(prior, replace);
  const web = { mode: "web-v1", previousCompose: updated.template, previousCommit: replace.revision,
    origin: spec.origin, previousGenesis: "0x" + sha("same genesis"), previousSupply: sha("rewarded"),
    launcher: replace.launcher, allocation: replace.allocation, revision: "f".repeat(40) };
  const hosted = render(updated.yaml, web);
  assert.equal(hosted.trust, sha(JSON.stringify(["trust", ...keys, null, null, null, "1", "13303498", "dedicated-v1", "web-v1"])));
  assert.equal(hosted.template, sha(hosted.yaml));
  assert.equal(hosted.yaml.split("  borg-producer:")[1].split("\nvolumes:")[0], updated.yaml.split("  borg-producer:")[1].split("\nvolumes:")[0]);
  assert.match(hosted.yaml, /cafeca-order-requests:\/app\/deployment-outbox\n/);
  assert.match(hosted.yaml, /CAFECA_PREVIOUS_GENESIS CAFECA_DEPLOYMENT_MODE\n/);
  assert(!/docker\.sock|wallet-vault|deployment-authority|deployment-ledger|CAFECA_DEPLOY_WALLET_WRAP/.test(hosted.yaml));
  const renew = { ...web, mode: "web-renewal", previousCompose: hosted.template,
    previousCommit: web.revision, previousSupply: sha("installed web directory"), revision: "a".repeat(40) };
  const renewed = render(hosted.yaml, renew);
  assert.equal(renewed.trust, hosted.trust);
  assert.equal(renewed.template, sha(renewed.yaml));
  assert.equal(renewed.yaml, hosted.yaml.replaceAll(web.revision, renew.revision)
    .replace(web.previousSupply, renew.previousSupply).replace(web.previousCommit, renew.previousCommit));
  for (const change of [{ previousGenesis: replace.previousGenesis }, { previousSupply: web.previousSupply },
    { previousCommit: replace.revision }, { launcher: sha("changed") }, { mode: "web-v1" }]) {
    assert.throws(() => render(hosted.yaml, { ...renew, ...change }));
  }
  for (const mutate of [s => s.replace("deployment-inbox:ro", "deployment-inbox"), s => s.replace(keys[1], "8".repeat(43)),
    s => s.replace("services:", "services:\n# docker.sock")]) {
    const invalid = mutate(hosted.yaml);
    assert.throws(() => render(invalid, { ...renew, previousCompose: sha(invalid) }));
  }
  for (const change of [{ previousSupply: replace.previousSupply }, { origin: "https://badsite1.caloud.tw" },
    { previousGenesis: replace.previousGenesis }, { mode: "web" }, { issuer: true }, { allocation: sha("new") }]) {
    assert.throws(() => render(updated.yaml, { ...web, ...change }));
  }
  for (const mutate of [s => s.replace("deployment-inbox:ro", "deployment-inbox"), s => s.replace(keys[0], "9".repeat(43)),
    s => s.replace("services:", "services:\n# docker.sock")]) {
    const invalid = mutate(updated.yaml);
    assert.throws(() => render(invalid, { ...web, previousCompose: sha(invalid) }));
  }
  assert.equal(updated.trust, result.trust);
  assert.equal(sha(updated.yaml), updated.template);
  assert.equal(updated.yaml.split(replace.previousCommit).length, 2);
  assert.equal(updated.yaml.split(replace.revision).length, 3);
  assert.match(updated.yaml, /borg-cafeca-2-seats:\/seats/);
  assert.match(updated.yaml, /borg-cafeca-2-reader:\/history/);
  assert.match(updated.yaml, /GEN_CAFECA_SEAT2_WRAP/);
  assert.match(updated.yaml, /GEN_CAFECA_READER2_WRAP/);
  for (const pin of [replace.previousGenesis, replace.previousSupply, replace.allocation, replace.launcher]) {
    assert(updated.yaml.includes(pin));
  }
  assert(!/borg-cafeca-1-|_SEAT_WRAP|_READER_WRAP|wallet-vault/.test(updated.yaml));
  assert.throws(() => render(prior, { ...replace, previousGenesis: "0x" + "0".repeat(64) }));
  assert.throws(() => render(prior, { ...replace, previousLauncher: sha("unknown") }));
  assert.throws(() => render(prior, { ...replace, allocation: replace.previousAllocation }));
  assert.throws(() => render(prior, { ...replace, previousSupply: pins.previousSupply }));
  assert.throws(() => render(prior, { ...replace, origin: "https://elsewhere.caloud.tw" }));
  const unsafe = prior.replace("borg-cafeca-1-engine:/engine:ro", "borg-cafeca-1-engine:/engine");
  assert.throws(() => render(unsafe, { ...replace, previousCompose: sha(unsafe) }));
});
