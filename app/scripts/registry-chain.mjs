import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { encodeFunctionData, getContractAddress, keccak256, stringToHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { artifact, chain } from "./identity-anvil.mjs";

const exec = promisify(execFile);
const account = () => privateKeyToAccount(generatePrivateKey());
const readJSON = file => JSON.parse(readFileSync(file, "utf8"));

// Info: (20261224 - Luphia) 僅建立臨時鏈、測試錢包和部署目錄。每個子程序只看得到這一個回環 RPC 和合成金鑰。
test("新站完整部署、雙向掛接、KYC 換鑰、治理受領與多簽撤權", { timeout: 180000 }, async t => {
  for (const key of Object.keys(process.env)) if (/^(CAFECA_|BORG_|KEY_BACKEND|KYC_|CALOUD_|RPC_|DEPLOYER_|PKCS11_)/.test(key))
    delete process.env[key];
  const { client, fund, read, url } = await chain(t);
  const root = mkdtempSync(join(tmpdir(), "cafeca-registry-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "deployments"));
  mkdirSync(join(root, "scripts"));
  symlinkSync(fileURLToPath(new URL("./artifacts", import.meta.url)), join(root, "scripts/artifacts"));
  const net = { name: "Synthetic", native: { name: "Synthetic", symbol: "TEST", decimals: 18 }, rpc: url, explorer: url, chainId: 31337 };
  writeFileSync(join(root, "deployments/networks.json"), JSON.stringify({ local: net }));
  const pk = generatePrivateKey(), service = privateKeyToAccount(pk), signing = generatePrivateKey();
  await fund(service);
  const envFile = join(root, ".env.local"), depFile = join(root, "deployments/local.development.json");
  writeFileSync(envFile, `DEPLOYER_PRIVATE_KEY=${pk}\nRPC_URL=${url}\nKYC_SIGNER_KEY=${signing}\nKYC_SIGNER_CLASS=PRODUCTION\n`,
    { flag: "wx", mode: 0o600 });
  const run = async (file, args, env = {}, expected = 0) => {
    const source = fileURLToPath(new URL(file, import.meta.url));
    const command = ["--conditions", "react-server", "--import", import.meta.resolve("tsx"), source, ...args];
    const opts = { cwd: root, timeout: 65000, env: { PATH: process.env.PATH, TMPDIR: root, HOME: root, NODE_ENV: "test",
      TSX_TSCONFIG_PATH: fileURLToPath(new URL("../tsconfig.json", import.meta.url)), CAFECA_ENV: "development",
      CAFECA_NETWORK: "local", CAFECA_MODE: "development", CAFECA_RPC_URL: url, RPC_URL: url, ...env } };
    let code = 0, output = "";
    try { output = (await exec(process.execPath, command, opts)).stdout; }
    catch (e) { code = e.code; output = e.stdout + "\n" + e.stderr; }
    if (code !== expected)
      assert.fail(`${file} ${args[0]} (${code}) ${output.slice(-2000).replace(/0x[0-9a-f]{64,}/ig, "[hex]")}`);
    return output;
  };
  const cutover = (...args) => run("signer-cutover.mts", args);
  const multi = (...args) => run("multisig.mts", args);
  const proposal = join(root, "proposal.json");
  const keys = [generatePrivateKey(), generatePrivateKey()];
  const ownerList = keys.map(k => privateKeyToAccount(k).address);
  const signer = (key, file = proposal, code = 0, who) =>
    run("multisig.mts", ["sign", file, ...(who ? ["--multisig", who] : [])], { MULTISIG_SIGNER_KEY: key }, code);

  assert.match(await run("deploy.ts", ["--identity"], {}, 1), /封存/);
  await run("deploy.ts", ["--non-deterministic"]);
  await run("deploy.ts", ["--non-deterministic", "--erc7739"]);
  const d = readJSON(depFile);
  assert.equal(getContractAddress({ from: d.attestation, nonce: 1n }), d.identityRegistry);
  Object.assign(process.env, { CAFECA_DEPLOYMENT: JSON.stringify(d), DEPLOYER_PRIVATE_KEY: pk, KYC_SIGNER_KEY: signing,
    CAFECA_NETWORK: "local", CAFECA_MODE: "development", CAFECA_FEDERATION: "private" });
  const { checkContracts } = await import("../src/server/contract-checks.ts");
  const { parseDeployment } = await import("../src/lib/deployment.ts");
  const { identityState, attestIdentity } = await import("../src/server/identity.ts");
  const parsed = parseDeployment(d, 31337);
  assert.ok((await checkContracts(parsed)).links >= 24);
  await assert.rejects(checkContracts({ ...parsed, identityRegistry: d.keyring }), /禁止混用/);
  const regulator = { address: d.attestation, abi: artifact("RotatingAttestationRegistry.sol/RotatingAttestationRegistry").abi };
  const user = account().address;
  const signal = { level: 2, expiry: Math.floor(Date.now() / 1000) + 3600, claimsRoot: keccak256(stringToHex("test")) };
  assert.equal((await attestIdentity(user, signal)).nonce, 1n);
  const stable = await identityState(user);
  assert.equal(stable.effectiveLevel, 2);
  assert.equal(await read(regulator, "levelOf", [user]), 2);
  const prepare = await cutover("prepare");
  assert.equal(await cutover("prepare"), prepare);
  assert.match(await cutover("plan"), /"phase":"ready"/);
  assert.match(await cutover("execute", "--skip-gate"), /"phase":"applied"/);
  assert.match(await cutover("plan"), /"phase":"applied"/);
  assert.deepEqual(await identityState(user), stable);
  await assert.rejects(attestIdentity(user, signal));
  const local = readFileSync(envFile, "utf8");
  const next = local.match(/^NEXT_KYC_SIGNER_KEY=(\S+)$/m)[1];
  process.env.KYC_SIGNER_KEY = next;
  assert.equal((await attestIdentity(account().address, { ...signal, subjectType: 1 })).nonce, 1n);
  await assert.rejects(attestIdentity(user, signal, { expectedNonce: 0n }), /KYC_STATE_CHANGED/);

  await multi("deploy", "--owners", ownerList.join(","), "--threshold", "2");
  const ms = readJSON(depFile).multisig;
  const roles = [account().address, account().address, account().address];
  const give = ["handover", "--receiver", ms, "--kyc", roles[0], "--card", roles[1], "--guardian", roles[2]];
  await multi(...give, "--out", proposal, "--local-nominate");
  assert.equal(await read(regulator, "governance", []), service.address);
  assert.match(await run("multisig.mts", [...give.slice(0, -1), account().address], {}, 1), /提案與指定/);
  const bad = join(root, "bad.json");
  writeFileSync(bad, JSON.stringify({ ...readJSON(proposal), genesis: "0x" + randomBytes(32).toString("hex") }));
  assert.match(await signer(keys[0], bad, 1), /提案與預期/);
  writeFileSync(bad, JSON.stringify({ ...readJSON(proposal), value: "1" }));
  assert.match(await signer(keys[0], bad, 1), /雜湊不符/);
  await signer(keys[0]);
  assert.match(await run("multisig.mts", ["execute", proposal], {}, 1), /未達門檻/);
  await signer(keys[1]);
  await multi("execute", proposal);
  assert.match(await multi("status"), /"active":true/);
  assert.equal(await read(regulator, "governance", []), ms);
  assert.deepEqual(await identityState(user), stable);
  for (const [i, role] of roles.entries()) assert.equal(await read(regulator, "authorities", [i]), role);
  assert.equal(await read(regulator, "isKycSigner", [privateKeyToAccount(next).address]), false);
  assert.match(await run("multisig.mts", ["execute", proposal], {}, 1), /序號不符/);
  // Info: (20261224 - Luphia) 第二次由現任多簽正式提名。驗證交接前後只有當屆成員可以執行治理。
  const incoming = [generatePrivateKey(), generatePrivateKey()];
  const newOwners = incoming.map(k => privateKeyToAccount(k).address);
  const created = await multi("deploy", "--candidate", "--owners", newOwners.join(","), "--threshold", "2");
  const receiver = created.match(/CafecaMultisig (0x[0-9a-f]{40})/i)[1];
  assert.equal(readJSON(depFile).multisig, ms);
  const [kyc, card, guardian] = [account().address, account().address, account().address];
  const transfer = ["handover", "--receiver", receiver, "--kyc", kyc, "--card", card, "--guardian", guardian];
  const nomination = join(root, "nominate.json"), acceptance = join(root, "accept.json");
  await multi(...transfer, "--out", nomination);
  assert.equal(readJSON(nomination).multisig, ms);
  for (const key of keys) await signer(key, nomination, 0, ms);
  await multi("execute", nomination, "--multisig", ms);
  assert.equal(await read(regulator, "governance", []), ms);
  await multi(...transfer, "--out", acceptance);
  assert.match(await signer(keys[0], acceptance, 1, receiver), /並非此多簽的成員/);
  for (const key of incoming) await signer(key, acceptance, 0, receiver);
  await multi("execute", acceptance, "--multisig", receiver);
  assert.equal(JSON.parse(await multi("status", "--multisig", ms)).active, false);
  const current = JSON.parse(await multi("status", "--multisig", receiver));
  assert.equal(current.active, true);
  assert.deepEqual([current.governance, current.kyc, current.card, current.guardian], [receiver, kyc, card, guardian]);
  assert.deepEqual(await identityState(user), stable);
  for (const [i, fn] of ["isKycSigner", "isCardIssuer", "isGuardianAuthority"].entries())
    assert.equal(await read(regulator, fn, [roles[i]]), false);
  const revoke = join(root, "revoke.json");
  const data = encodeFunctionData({ abi: regulator.abi, functionName: "revoke", args: [user, 1, 2n] });
  const target = ["--to", d.attestation, "--data", data, "--out", revoke];
  assert.match(await run("multisig.mts", ["propose", "--multisig", ms, ...target], {}, 1), /治理權與提案不符/);
  await multi("propose", "--multisig", receiver, ...target);
  for (const key of incoming) await signer(key, revoke, 0, receiver);
  await multi("execute", revoke, "--multisig", receiver);
  assert.equal((await identityState(user)).effectiveLevel, 0);
  assert.equal(await read(regulator, "levelOf", [user]), 0);

  // Info: (20261224 - Luphia) 以全新合成角色走正式設定檢查，全程固定在上述 Anvil 與臨時部署目錄。
  const supplied = { CAFECA_MODE: "production", ATTESTATION_GOVERNANCE: receiver, KYC_SIGNER_ADDRESS: account().address,
    CARD_ISSUER_ADDRESS: account().address, GUARDIAN_ROOT_ADDRESS: account().address, PAYMASTER_SIGNER_ADDRESS: account().address };
  const fresh = ["--non-deterministic"];
  // Info: (20261225 - Luphia) 即使 RPC 指向測試節點，只要帶託管識別就必須在送出或改檔前拒絕。
  const beforeGate = await client.getTransactionCount({ address: service.address });
  for (const ban of [{ CALOUD_ENV: "verify" }, { CALOUD_ENV: "production" }, { CAFECA_STATION: "invalid" },
    { CAFECA_MODE: "production", CAFECA_RPC_URL: "https://invalid.example" }])
    assert.match(await run("deploy.ts", fresh, ban, 1), /受限部署工作程序/);
  assert.equal(await client.getTransactionCount({ address: service.address }), beforeGate);
  assert.match(await run("deploy.ts", fresh, { ...supplied, KYC_SIGNER_CLASS: "PROTOTYPE" }, 1), /正式簽發者等級/);
  assert.match(await run("deploy.ts", fresh, { ...supplied, CARD_ISSUER_ADDRESS: newOwners[0] }, 1), /不可兼任/);
  assert.match(await run("deploy.ts", ["--create3-factory"], supplied, 1), /專用部署金鑰/);
  const factoryKey = generatePrivateKey();
  writeFileSync(join(root, ".env.create3"), `CREATE3_FACTORY_DEPLOYER_KEY=${factoryKey}\n`, { flag: "wx", mode: 0o600 });
  const factoryOperator = privateKeyToAccount(factoryKey);
  assert.match(await run("deploy.ts", ["--create3-factory"], supplied, 1), /餘額不足/);
  assert.equal(await client.getBalance({ address: factoryOperator.address }), 0n);
  await fund(factoryOperator);
  await run("deploy.ts", ["--create3-factory"], supplied);
  await run("deploy.ts", [], supplied);
  await run("deploy.ts", ["--erc7739"], supplied);
  const deployed = readJSON(depFile);
  assert.notEqual(deployed.attestation, d.attestation);
  assert.equal(deployed.multisig, receiver);
  const summary = JSON.parse(await multi("status"));
  assert.equal(summary.active, true);
  assert.deepEqual([summary.kyc, summary.card, summary.guardian],
    [supplied.KYC_SIGNER_ADDRESS, supplied.CARD_ISSUER_ADDRESS, supplied.GUARDIAN_ROOT_ADDRESS]);
  assert.equal(await read({ ...regulator, address: deployed.attestation }, "issuerClass", []), 2);
  assert.ok((await checkContracts(parseDeployment(deployed, 31337))).links >= 24);
  const nonce = await client.getTransactionCount({ address: service.address });
  assert.match(await run("deploy.ts", [], supplied, 1), /已有代付合約/);
  assert.equal(await client.getTransactionCount({ address: service.address }), nonce);
  assert.deepEqual(readJSON(depFile), deployed);
});
