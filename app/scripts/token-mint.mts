/**
 * 鑄造 CTWD／CUSD（CafecaStable，只有擁有者能鑄造）
 *
 *   CAFECA_ENV=production npm run token:mint -- CUSD 0x收款地址 100.5 [參考編號]
 *
 * 以本環境的部署錢包（擁有者）簽署；數量以代幣單位輸入（6 位小數）。
 * 參考編號（例如入金單號）會以 keccak256 雜湊寫進 Minted 事件，方便對帳；不帶時為 0。
 */
import { existsSync, readFileSync } from "fs";
import path from "path";
import { createPublicClient, createWalletClient, formatUnits, getAddress, http, isAddress, keccak256, parseUnits, toBytes, zeroHash, type Abi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { CAFECA_ENV, DEPLOYMENT_FILE, ENV_FILE, NETWORK } from "./network.mjs";

const ROOT = process.cwd();
const [symbolArg, toArg, amountArg, refArg] = process.argv.slice(2);
const symbol = (symbolArg ?? "").toUpperCase();
if (!["CTWD", "CUSD"].includes(symbol) || !toArg || !isAddress(toArg) || !amountArg) {
  console.error("用法：CAFECA_ENV=production npm run token:mint -- <CTWD|CUSD> <收款地址> <數量> [參考編號]");
  process.exit(1);
}

const parseEnv = (f: string) =>
  Object.fromEntries(
    readFileSync(f, "utf8")
      .split(/\r?\n/)
      .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/))
      .filter(Boolean)
      .map((m) => [m![1], m![2].replace(/^['"]|['"]$/g, "")]),
  ) as Record<string, string>;
const { abi } = JSON.parse(readFileSync(path.join(ROOT, "scripts", "artifacts", "CafecaStable.json"), "utf8")) as { abi: Abi };

if (!existsSync(DEPLOYMENT_FILE)) throw new Error(`找不到 ${path.relative(ROOT, DEPLOYMENT_FILE)}，請先部署`);
const dep = JSON.parse(readFileSync(DEPLOYMENT_FILE, "utf8"));
const token = dep[symbol.toLowerCase()] as Address | undefined;
if (!token) throw new Error(`部署檔沒有 ${symbol}，請先執行 npm run deploy -- --tokens`);
if (!existsSync(ENV_FILE)) throw new Error(`找不到金鑰檔 ${path.relative(ROOT, ENV_FILE)}`);
const owner = privateKeyToAccount(parseEnv(ENV_FILE).DEPLOYER_PRIVATE_KEY as Hex);

const rpc = process.env.CAFECA_RPC_URL ?? NETWORK.rpc;
const chain = { id: NETWORK.chainId, name: NETWORK.name, nativeCurrency: NETWORK.native, rpcUrls: { default: { http: [rpc] } } } as const;
const pub = createPublicClient({ chain, transport: http(rpc, { timeout: 60_000 }) });
const wallet = createWalletClient({ account: owner, chain, transport: http(rpc, { timeout: 120_000 }) });

const onchainOwner = (await pub.readContract({ address: token, abi, functionName: "owner" } as never)) as Address;
if (getAddress(onchainOwner) !== getAddress(owner.address)) throw new Error(`${symbol} 的擁有者是 ${onchainOwner}，不是本環境的部署錢包 ${owner.address}`);

const amount = parseUnits(amountArg, 6);
const ref = refArg ? keccak256(toBytes(refArg)) : zeroHash;
console.log(`環境 ${CAFECA_ENV}：鑄造 ${formatUnits(amount, 6)} ${symbol} → ${getAddress(toArg)}${refArg ? `（參考 ${refArg}）` : ""}`);
const hash = await wallet.writeContract({ address: token, abi, functionName: "mint", args: [getAddress(toArg), amount, ref] } as never);
const rc = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
if (rc.status !== "success") throw new Error(`鑄造失敗 ${hash}`);
const supply = (await pub.readContract({ address: token, abi, functionName: "totalSupply" } as never)) as bigint;
console.log(`完成 ✓ ${NETWORK.explorer}/tx/${hash}　總發行量 ${formatUnits(supply, 6)} ${symbol}`);
