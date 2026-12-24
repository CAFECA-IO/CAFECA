import { before, test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { type Address, type Hex, getContractAddress, zeroAddress } from "viem";
import type { Deployment } from "@/lib/config";
import { contractGroups, importDeployment, parseDeployment, publicDeployment } from "@/lib/deployment";
import type { ContractReader } from "./contract-checks";
import { addr, sandbox } from "../test/sandbox";

const chainId = 28222;
const genesis = ("0x" + "11".repeat(32)) as Hex;
const wallet = parseDeployment({
  deployed: true, chainId, startBlock: 42, genesisHash: genesis,
  ...Object.fromEntries(contractGroups[0].keys.map((k, i) => [k, addr(i + 1)])),
}, chainId);
const anchor = { chainId, deployed: false, cafecaAnchor: addr(30) };
sandbox({ CAFECA_DEPLOYMENT: JSON.stringify({ ...wallet, ignored: "secret" }), BORG_OWNER_FACTORY: "" });
let settings: typeof import("./contract-settings");
let audit: typeof import("./audit");
let checks: typeof import("./contract-checks");
before(async () => {
  settings = await import("./contract-settings");
  audit = await import("./audit");
  checks = await import("./contract-checks");
  await settings.loadContractSettings();
});

const reader: ContractReader = {
  async network() { return { chainId, genesis, head: 52n }; },
  async code(_, block) { assert.equal(block, 52n); return "0x6000"; },
  async read(_address, getter, block) {
    assert.equal(block, 52n);
    const alias: Record<string, keyof Deployment> = { channels: "channelManager", channelControl: "channelValidator", authority: "attestation", cardIssuerRegistry: "attestation" };
    return wallet[alias[getter] ?? (getter as keyof Deployment)] as Address;
  },
};

test("部署檔與單行設定共用欄位白名單，舊代幣與未知秘密不會出現在公開設定", () => {
  const legacy = { ...wallet, paymasterV1: addr(88), twdc: addr(89) };
  assert.deepEqual(importDeployment("CAFECA_DEPLOYMENT=" + JSON.stringify(legacy), chainId), wallet);
  assert.deepEqual(publicDeployment({ ...legacy, privateKey: "secret" } as Deployment), wallet);
  assert.throws(() => parseDeployment({ ...wallet, privateKey: "secret" }, chainId), /不支援/);
  assert.throws(() => importDeployment("DEPLOYER_PRIVATE_KEY=secret", chainId), /解析/);
  assert.throws(() => parseDeployment({ ...wallet, chainId: 1 }, chainId), /28222/);
  assert.throws(() => parseDeployment({ ...wallet, startBlock: 1.5 }, chainId), /startBlock/);
  assert.throws(() => parseDeployment({ ...wallet, genesisHash: "0x12" }, chainId), /genesisHash/);
});

test("核心地址、校驗、獨立部署與選填模組的相依規則", () => {
  for (const address of [undefined, wallet.keyring, zeroAddress, "0xabc", "0x52908400098527886E0f7030069857D2E4169EE7"]) {
    assert.throws(() => parseDeployment({ ...wallet, factory: address }, chainId), /factory/);
  }
  assert.deepEqual(parseDeployment(anchor, chainId), anchor);
  assert.throws(() => parseDeployment({ ...wallet, deployed: false }, chainId), /獨立部署/);
  assert.throws(() => parseDeployment({ ...wallet, sharedAccountImpl: addr(23) }, chainId), /sharedAccountFactory/);
  assert.throws(() => parseDeployment({ ...wallet, memberValidator: addr(21), entityFactory: addr(22) }, chainId), /identityRegistry/);
  assert.throws(() => parseDeployment({ ...wallet, factory3: addr(24) }, chainId), /第二代/);
  const stopped = { ...wallet, keyring2: addr(21), recovery2: addr(22), erc7739Hasher: addr(23) };
  assert.deepEqual(parseDeployment(stopped, chainId), stopped);
});

test("以同一高度驗證程式碼、相依地址及創世區塊，RPC 細節不回傳", async () => {
  const result = await checks.checkContracts(parseDeployment(anchor, chainId), reader);
  assert.equal(result.deployment.genesisHash, genesis);
  assert.equal(result.codes.length, 1);
  const bad = (patch: Partial<ContractReader>) => checks.checkContracts(wallet, { ...reader, ...patch });
  await assert.rejects(bad({ network: async () => ({ chainId: 1, genesis, head: 100n }) }), /RPC 連到鏈/);
  await assert.rejects(bad({ network: async () => ({ chainId, genesis, head: 1n }) }), /startBlock/);
  await assert.rejects(bad({ network: async () => ({ chainId, genesis, head: 52n, historyBase: 45 }) }), /歷史資料/);
  await assert.rejects(bad({ network: async () => ({ chainId, genesis: genesis.replaceAll("11", "22") as Hex, head: 99n }) }), /genesisHash/);
  await assert.rejects(bad({ code: async () => "0x" }), /沒有合約程式碼/);
  await assert.rejects(bad({ read: async () => addr(77) }), /不符/);
  await assert.rejects(bad({ code: async () => { throw new Error("private-rpc-key"); } }), (e: Error) => !e.message.includes("private-rpc-key") && e.message.includes("RPC"));
});

test("新增或替換第二代驗證合約需重新同步，單獨停用第三版開戶則保留進度", async () => {
  const { deploymentTag } = await import("@/lib/config");
  const next = { ...wallet, keyring2: addr(24), factory3: addr(25) };
  assert.notEqual(deploymentTag(next), deploymentTag(wallet));
  assert.notEqual(deploymentTag(next), deploymentTag({ ...next, keyring2: addr(26) }));
  const stopped = { ...next, factory3: undefined };
  assert.equal(deploymentTag(next), deploymentTag(stopped));
});

test("拒絕越過預覽、逾時、換人、改內容、程式碼被換掉或移除整套錢包", async () => {
  const who = "測試管理者";
  const proposal = { revision: 0, deployment: { ...wallet, auditAnchor: addr(20) } };
  await assert.rejects(settings.previewContracts(who, { revision: 0, deployment: anchor }, reader), /不可用獨立部署/);
  const preview = await settings.previewContracts(who, proposal, reader);
  const change = { ...preview, revision: 0, reason: "新增稽核合約" };
  await assert.rejects(settings.applyContracts(who, { ...change, token: undefined }, reader), /失效/);
  await assert.rejects(settings.applyContracts(who, { ...change, reason: "" }, reader), /變更原因/);
  await assert.rejects(settings.applyContracts(who, { ...change, expires: 1 }, reader), /失效/);
  await assert.rejects(settings.applyContracts("另一人", change, reader), /失效/);
  await assert.rejects(settings.applyContracts(who, { ...change, deployment: wallet }, reader), /失效/);
  await assert.rejects(settings.applyContracts(who, change, { ...reader, code: async () => "0x6001" }), /失效/);
  assert.equal((await settings.contractSettings()).current, null);
});

test("同時套用只發布一版，舊程序仍使用舊版，重啟優先載入後台設定且檔案損壞不靜默回退", async () => {
  const who = "管理者";
  const preview = await settings.previewContracts(who, { revision: 0, deployment: { ...wallet, cafecaAnchor: addr(31) } }, reader);
  const save = () => settings.applyContracts(who, { ...preview, reason: "新增存證", revision: 0 }, reader);
  const results = await Promise.allSettled([save(), save()]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  await assert.rejects(save(), /版本已變更/);
  const data = await settings.contractSettings();
  assert.equal(data.revision, 0);
  assert.deepEqual(data.active, wallet);
  assert.deepEqual(data.previous[0].deployment, wallet);
  assert.equal(data.current?.revision, 1);
  assert.equal(data.current?.deployment.cafecaAnchor?.toLowerCase(), addr(31));
  assert.equal((await audit.verifyAudit()).ok, true);
  const records = await audit.readAuditEntries();
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].fields, ["cafecaAnchor"]);
  assert.equal(records[0].action, "contracts.approve");
  assert.equal(records[0].who, who);
  await settings.loadContractSettings();
  assert.deepEqual(JSON.parse(process.env.CAFECA_DEPLOYMENT!), data.current?.deployment);
  assert.equal(process.env.CAFECA_ACTIVE_REVISION, "1");
  const file = "data/contracts-borgchain.json";
  const raw = await readFile(file, "utf8");
  assert.ok(!raw.includes("secret"));
  await writeFile(file, raw.replace("新增存證", "不符"));
  await assert.rejects(settings.loadContractSettings(), /損壞/);
});

test("主人合約工廠尊重環境鎖定、既有會員和舊地址檢查", async () => {
  const { adminImportFactory } = await import("./borg/setup");
  const { update } = await import("./store");
  await assert.rejects(adminImportFactory("管理者", zeroAddress, null, true), /有效/);
  await assert.rejects(adminImportFactory("管理者", addr(1), addr(2), true), /已變更/);
  process.env.BORG_OWNER_FACTORY = addr(3);
  await assert.rejects(adminImportFactory("管理者", addr(1), addr(3), true), /環境變數/);
  delete process.env.BORG_OWNER_FACTORY;
  await update((s) => { s.borgOwners = { [addr(1)]: {} as never }; });
  await assert.rejects(adminImportFactory("管理者", addr(1), null, true), /不能更換/);
});

test("新版實名合約須為治理者建立的第一個子合約，並回讀雙向治理權與代付來源", async () => {
  const registry = getContractAddress({ from: wallet.attestation, nonce: 1n });
  const d = { ...wallet, identityRegistry: registry };
  const live: ContractReader = {
    ...reader,
    async read(a, fn, block) {
      if (a === wallet.attestation && fn === "identityRegistry") return registry;
      if (a === registry && fn === "governance") return wallet.attestation;
      if (a === wallet.paymaster && fn === "attestation") return registry;
      return reader.read(a, fn, block);
    },
  };
  assert.equal((await checks.checkContracts(d, live)).deployment.identityRegistry, registry);
  await assert.rejects(checks.checkContracts({ ...d, identityRegistry: wallet.keyring }, live), /禁止混用/);
  for (const fn of ["governance", "identityRegistry", "attestation"]) {
    await assert.rejects(checks.checkContracts(d, {
      ...live, read: async (a, name, n) => name === fn ? addr(999) : live.read(a, name, n),
    }), /不符/);
  }
});
