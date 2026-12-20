/**
 * Info: (20261207 - Luphia)
 * 把 CafecaAnchor 的擁有者移交給另一把部署金鑰（兩段式：舊擁有者 transferOwnership → 新擁有者 acceptOwnership）。
 * 私鑰只從金鑰檔讀取，不會印出。
 *
 *   npx tsx scripts/anchor-transfer-owner.mts <合約地址> <舊擁有者金鑰檔> <新擁有者金鑰檔>
 *   例：npx tsx scripts/anchor-transfer-owner.mts 0x2f2E…A4F6 .env.deploy.production.0xd9e8 .env.local
 *
 * 兩個地址都需要少量原生幣（nanite）付手續費。
 */
import { readFileSync } from "fs";
import { createPublicClient, createWalletClient, http, parseAbi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { NETWORK } from "./network.mjs";

const [contract, fromFile, toFile] = process.argv.slice(2);
if (!contract || !fromFile || !toFile) {
  console.error("用法：npx tsx scripts/anchor-transfer-owner.mts <合約地址> <舊擁有者金鑰檔> <新擁有者金鑰檔>");
  process.exit(1);
}
const keyOf = (f: string) => {
  const m = readFileSync(f, "utf8").match(/^DEPLOYER_PRIVATE_KEY=(0x[0-9a-fA-F]{64})\s*$/m);
  if (!m) throw new Error(`${f} 沒有 DEPLOYER_PRIVATE_KEY`);
  return privateKeyToAccount(m[1] as Hex);
};
const from = keyOf(fromFile);
const to = keyOf(toFile);
const rpc = process.env.CAFECA_RPC_URL ?? NETWORK.rpc;
const chain = { id: NETWORK.chainId, name: NETWORK.name, nativeCurrency: NETWORK.native, rpcUrls: { default: { http: [rpc] } } } as const;
const pub = createPublicClient({ chain, transport: http(rpc) });
const abi = parseAbi(["function owner() view returns (address)", "function pendingOwner() view returns (address)", "function transferOwnership(address)", "function acceptOwnership()"]);
const addr = contract as Address;

const owner = await pub.readContract({ address: addr, abi, functionName: "owner" });
console.log(`合約 ${addr}（${NETWORK.name} ${NETWORK.chainId}）目前擁有者 ${owner}`);
if (owner.toLowerCase() === to.address.toLowerCase()) {
  console.log("新擁有者已經是", to.address);
  process.exit(0);
}
if (owner.toLowerCase() !== from.address.toLowerCase()) throw new Error(`舊擁有者金鑰 ${from.address} 不是目前的擁有者`);

const send = async (account: typeof from, functionName: "transferOwnership" | "acceptOwnership", args: readonly [Address] | readonly [] = []) => {
  const w = createWalletClient({ account, chain, transport: http(rpc) });
  const hash = await w.writeContract({ address: addr, abi, functionName, args } as never);
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`${functionName} 失敗 ${hash}`);
  console.log(`✓ ${functionName}  ${NETWORK.explorer}/tx/${hash}`);
};

if ((await pub.readContract({ address: addr, abi, functionName: "pendingOwner" })).toLowerCase() !== to.address.toLowerCase())
  await send(from, "transferOwnership", [to.address]);
await send(to, "acceptOwnership");
console.log(`完成：擁有者 ${await pub.readContract({ address: addr, abi, functionName: "owner" })}`);
