import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, getContractAddress, http, keccak256, toHex, zeroAddress, zeroHash } from "viem";
import { foundry } from "viem/chains";
import { rpIdHash, snapshot } from "./proof.mjs";

const artifacts = new Map();
function artifact(name) {
  if (!artifacts.has(name)) {
    const src = name === "Erc7739Hasher" ? "Erc7739Lib" : name;
    artifacts.set(name, JSON.parse(readFileSync(new URL("../../contracts/out/" + src + ".sol/" + name + ".json", import.meta.url))));
  }
  return artifacts.get(name);
}

// Info: (20261222 - Luphia) 只使用此測試啟動的回環節點，不接受外部 RPC 或簽章設定。未印出 Anvil 的測試金鑰。
async function anvil(t, start) {
  const proc = spawn("anvil", ["--host", "127.0.0.1", "--port", "0", "--chain-id", "31337", "--hardfork", "prague",
    "--timestamp", String(start)], { stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH, NO_COLOR: "1" } });
  t.after(async () => {
    if (proc.exitCode === null && proc.pid) {
      const done = once(proc, "exit");
      proc.kill();
      await done;
    }
  });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("ANVIL_TIMEOUT")), 10000);
    proc.on("error", reject);
    proc.on("exit", () => { clearTimeout(timer); reject(new Error("ANVIL_EXIT")); });
    let output = "";
    proc.stdout.on("data", (chunk) => {
      output += chunk.toString();
      const m = output.match(/Listening on 127\.0\.0\.1:(\d+)\s/);
      if (m) {
        clearTimeout(timer);
        resolve("http://127.0.0.1:" + m[1]);
        output = "";
      }
    });
  });
  return { url, transport: http(url, { retryCount: 0, fetchOptions: { redirect: "error" } }) };
}

export async function localChain(t, start = 1790000000, issuer) {
  const { url, transport, fetch } = process.env.PILOT_EVM === "anvil"
    ? await anvil(t, start)
    : await (await import("./embedded.mjs")).embedded(start);
  const cfg = { chain: foundry, transport, cacheTime: 0 };
  const node = createPublicClient(cfg);
  assert.equal(await node.getChainId(), 31337);
  const [admin] = await node.request({ method: "eth_accounts" });
  const wallet = createWalletClient({ ...cfg, account: admin });
  let clock = start;
  async function mine(tx) {
    await node.request({ method: "evm_setNextBlockTimestamp", params: [++clock] });
    const hash = await tx();
    const receipt = await node.waitForTransactionReceipt({ hash, pollingInterval: 10, timeout: 10000 });
    assert.equal(receipt.status, "success");
    return receipt;
  }
  const fees = { gas: 10000000n, gasPrice: 2000000000n, type: "legacy" };
  async function deploy(name, ...args) {
    const { abi, bytecode } = artifact(name);
    const result = await mine(() => wallet.deployContract({ abi, bytecode: bytecode.object, args, ...fees }));
    return { address: result.contractAddress, abi };
  }
  const write = (contract, functionName, ...args) =>
    mine(() => wallet.writeContract({ ...contract, functionName, args, ...fees }));
  const ep = await deploy("EntryPoint");
  const impl = await deploy("CafecaAccount", ep.address);
  const att = issuer
    ? await deploy("RotatingAttestationRegistry", admin, [issuer, "0x" + "1".repeat(40), "0x" + "2".repeat(40)], 2)
    : await deploy("AttestationRegistry", admin);
  const registry = issuer
    ? { address: await node.readContract({ ...att, functionName: "identityRegistry" }), abi: artifact("IdentityRegistry").abi }
    : await deploy("IdentityRegistry", admin);
  const dd = await deploy("DeviceDirectory");
  const cv = await deploy("ChannelValidator");
  const cm = await deploy("ChannelManager", impl.address, cv.address);
  const helper = await deploy("Erc7739Hasher");
  const next = BigInt(await node.getTransactionCount({ address: admin })) + 1n;
  const recoveryAddress = getContractAddress({ from: admin, nonce: next });
  const keyring = await deploy("KeyringValidator2", recoveryAddress, cm.address, cv.address, dd.address, att.address,
    admin, zeroAddress, helper.address);
  const recovery = await deploy("RecoveryValidator", keyring.address, att.address);
  assert.equal(recovery.address.toLowerCase(), recoveryAddress.toLowerCase());
  const factory = await deploy("IdentityAccountFactory", impl.address, keyring.address, recovery.address, zeroAddress, 0n, 0n, 0n, 0n);
  const deployment = [impl, registry, keyring, recovery, factory].map((v) => v.address);
  return {
    node, factory, keyring, recovery, registry, deployment, att, url, fetch,
    signer: (address, cls) => write(registry, "setSigner", address, cls),
    rotate: (old, next) => write(att, "rotate", 0, old, next),
    async add(device) {
      const args = [device.x, device.y];
      await write(factory, "createAccount", ...args, rpIdHash);
      return (await node.readContract({ ...factory, functionName: "getAddress", args })).toLowerCase();
    },
    async attest(account, signer, nonce = 1n, expiry = start + 3600, kind = 0, root) {
      const args = [account, kind, 2, expiry, root ?? keccak256(toHex("synthetic:" + account)), "0x5457", nonce];
      const digest = await node.readContract({ ...registry, functionName: "attestDigest", args });
      await write(registry, "attest", ...args, await signer.sign({ hash: digest }));
    },
    change: (action, account, nonce) => issuer ? write(att, action, account, 1, nonce) : write(registry, action, account, 1, nonce, "0x"),
    async advance(seconds) {
      clock += seconds;
      await node.request({ method: "evm_setNextBlockTimestamp", params: [clock] });
      await node.request({ method: "evm_mine" });
    },
  };
}

// Info: (20261222 - Luphia) Anvil 各自產生隨機 mixHash。僅合成重播可使用雙區塊檢查點，兩個實際雜湊一併綁定。
export async function checkpoint(chains) {
  const [a, b] = await Promise.all(chains.map((c) => c.node.getBlock()));
  for (const name of ["number", "timestamp", "stateRoot", "transactionsRoot", "receiptsRoot"]) {
    if (a[name] == null || a[name] !== b[name]) throw new Error("INCONSISTENT");
  }
  return Object.freeze([a.hash, b.hash]);
}

// Info: (20261222 - Luphia) 兩個節點採不同事件探索候選者，回讀固定高度的實際狀態。回傳全體快照供錢包本地取路徑。
export async function reconstruct(chain, discover, pinned) {
  const { node, factory, keyring, recovery, registry, deployment } = chain;
  const [genesis, head] = await Promise.all([node.getBlock({ blockNumber: 0n }), node.getBlock()]);
  const blockNumber = head.number;
  assert.equal(head.hash, pinned[discover === "AccountCreated" ? 0 : 1], "CHAIN_CHANGED");
  const read = (target, functionName, ...args) => node.readContract({ ...target, functionName, args, blockNumber });
  const source = discover === "AccountCreated" ? factory : registry;
  const events = await node.getContractEvents({ ...source, eventName: discover, fromBlock: 0n, toBlock: blockNumber, strict: true });
  const candidates = new Set(events.map((e) => e.args.account.toLowerCase()));
  const records = [];
  for (const account of candidates) {
    const status = await read(registry, "statusOf", account);
    if (status[0] !== 0 || status[2] !== 2 || status[3] !== 1 || status[9] !== 2 ||
      status[10] === zeroHash || BigInt(status[4]) <= head.timestamp) continue;
    const installed = (m) => read({ address: account, abi: artifact("CafecaAccount").abi }, "isModuleInstalled", 1n, m.address, "0x");
    if (!await installed(keyring) || !await installed(recovery) || await read(recovery, "isPending", account)) continue;
    const ids = await read(keyring, "keysOf", account);
    if (ids.length !== 1) continue;
    const k = await read(keyring, "getKey", account, ids[0]);
    if (k.keyClass !== 1 || k.rpIdHash !== rpIdHash || await read(keyring, "keyIdOf", k.qx, k.qy) !== ids[0] ||
      (await read(factory, "getAddress", k.qx, k.qy)).toLowerCase() !== account) continue;
    records.push({ account, qx: k.qx, qy: k.qy, expiry: Number(status[4]) });
  }
  assert.equal((await node.getBlock({ blockNumber })).hash, head.hash);
  return snapshot({ chainId: await node.getChainId(), genesis: genesis.hash, block: Number(blockNumber),
    timestamp: Number(head.timestamp), hash: pinned, deployment }, records);
}
