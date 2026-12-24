import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { createTestClient, encodeAbiParameters, http, keccak256, parseAbiParameters, parseEther, publicActions, stringToHex, walletActions } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";

export const artifact = path => JSON.parse(readFileSync(new URL("../../contracts/out/" + path + ".json", import.meta.url), "utf8"));
const amount = parseEther("1");

// Info: (20261224 - Luphia) 合成資料只交給這個測試建立的本機節點，不接受外部傳入的 RPC 或金鑰。
export async function chain(t) {
  const sock = createServer();
  sock.listen(0, "127.0.0.1");
  await once(sock, "listening");
  const port = sock.address().port;
  await new Promise(resolve => sock.close(resolve));
  const child = spawn("anvil", ["--silent", "--host", "127.0.0.1", "--port", String(port), "--chain-id", "31337"],
    { env: { PATH: process.env.PATH, HOME: process.cwd() }, stdio: "ignore" });
  t.after(async () => {
    if (child.exitCode === null && child.pid) {
      const end = once(child, "exit");
      child.kill();
      await end;
    }
  });
  await once(child, "spawn");
  const url = "http://127.0.0.1:" + port;
  const client = createTestClient({ mode: "anvil", chain: foundry, transport: http(url, { retryCount: 0, timeout: 2000 }), cacheTime: 0 })
    .extend(publicActions).extend(walletActions);
  for (let i = 0; i < 60 && child.exitCode === null; i++) {
    const version = await client.request({ method: "web3_clientVersion" }).catch(() => "");
    if (/anvil/i.test(version)) break;
    await delay(80);
  }
  assert.equal(child.exitCode, null);
  assert.match(await client.request({ method: "web3_clientVersion" }), /anvil/i);
  assert.equal(await client.getChainId(), 31337);
  process.env.BORG_RPC_URL = url;
  process.env.RPC_URL = url;
  process.env.NEXT_PUBLIC_CAFECA_NETWORK = JSON.stringify({ key: "local", chainId: 31337, rpc: url });
  const fund = async a => client.setBalance({ address: a.address, value: amount * 100n });
  const receipt = async hash => {
    const r = await client.waitForTransactionReceipt({ hash, pollingInterval: 20, timeout: 5000 });
    assert.equal(r.status, "success");
    return r;
  };
  const deploy = async (who, artifact, args) => {
    const hash = await client.deployContract({ account: who, abi: artifact.abi, bytecode: artifact.bytecode.object ?? artifact.bytecode, args });
    return { address: (await receipt(hash)).contractAddress, abi: artifact.abi };
  };
  const write = async (who, c, functionName, args, value = 0n) =>
    receipt(await client.writeContract({ account: who, ...c, functionName, args, value }));
  const read = (c, functionName, args) => client.readContract({ ...c, functionName, args });
  return { client, fund, deploy, write, read, url };
}

export async function companyFixture(t) {
  const { client, deploy, fund, read, write, url } = await chain(t);
  const operator = generatePrivateKey(), signing = generatePrivateKey();
  const service = privateKeyToAccount(operator), signer = privateKeyToAccount(signing);
  const company = privateKeyToAccount(generatePrivateKey());
  for (const actor of [service, company]) await fund(actor);
  const role = () => privateKeyToAccount(generatePrivateKey()).address;
  const attestation = await deploy(service, artifact("RotatingAttestationRegistry.sol/RotatingAttestationRegistry"),
    [service.address, [signer.address, role(), role()], 2]);
  const registry = { address: await read(attestation, "identityRegistry", []), abi: artifact("IdentityRegistry.sol/IdentityRegistry").abi };
  const roles = await deploy(service, artifact("MemberValidator.sol/MemberValidator"), [registry.address, service.address]);
  return {
    entity: company.address,
    env: { RPC_URL: url, KYC_SIGNER_KEY: signing, DEPLOYER_PRIVATE_KEY: operator },
    deployment: { attestation: attestation.address, memberValidator: roles.address, identityRegistry: registry.address, entityFactory: company.address },
    async setup(accounts) {
      const expiry = Number((await client.getBlock()).timestamp) + 86400 * 10;
      for (const address of accounts) {
        const args = [address, 0, 2, expiry, keccak256(stringToHex(address)), stringToHex("TW"), 1n];
        const hash = await read(registry, "attestDigest", args);
        await write(service, registry, "attest", [...args, await signer.sign({ hash })]);
      }
      // Info: (20261224 - Luphia) 以合成公司地址模擬帳戶安裝模組，校驗真正的成員與身分合約，不測工廠部署。
      const initial = encodeAbiParameters(parseAbiParameters("address, (address, uint128, uint128)[]"), [accounts[0], []]);
      await write(company, roles, "onInstall", [initial]);
      await write(company, roles, "setMember", [accounts[1], 1]);
    },
  };
}
