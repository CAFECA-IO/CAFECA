import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { checkPlan, checkGenesis, guard } from "./dedicated/start.cjs";
import { render, nodeServices } from "./dedicated/render.mjs";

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
  for (const mutate of [g => g.devTeeRoot = "test", g => g.devValidators[3] = g.devValidators[1],
    g => g.devValidators[1].stakeNanite = 1, g => g.alloc.extra = {}, g => g.config.chainId = 28222,
    g => g.alloc[accounts.council1].nonce = 1, g => g.alloc[accounts.deployer].balance = "1",
    g => g.alloc[protocol].code = "0x", g => delete g.alloc[protocol].storage.p]) {
    const copy = structuredClone(genesis);
    mutate(copy);
    assert.throws(() => checkGenesis(copy, plan));
  }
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
  assert.equal(result.trust, sha(JSON.stringify(["trust", ...keys, null, null, null, "1", "13303498", "dedicated-v1"])));
  assert.throws(() => render(base + "\n", pins));
  const swapped = base.replace(keys[0], "4".repeat(43));
  assert.throws(() => render(swapped, { ...pins, previousCompose: sha(swapped) }));
  assert.throws(() => render(base, { ...pins, revision: pins.previousCommit }));
});
