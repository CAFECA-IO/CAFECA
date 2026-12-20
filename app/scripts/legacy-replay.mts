/**
 * Info: (20261214 - Luphia)
 * 在目前的網路重建 Boltchain 時期的身分工廠（docs/identity-continuity-plan.md 第 7 節）
 *
 *   CAFECA_ENV=production npm run legacy:replay -- <舊部署者金鑰檔>
 *
 * Boltchain 時期的身分地址 = CREATE2(舊工廠, keccak256(qx, qy), 舊帳戶實作的 clone)。
 * 舊工廠與舊帳戶實作是由舊部署者（deployments/legacy-identities.json）以 CREATE 在固定的 nonce 部署，
 * 所以只要舊部署者在新鏈依序送到同樣的 nonce，就能在新鏈得到完全相同的地址：
 *   - 帳戶實作：CafecaAccount(本鏈的 EntryPoint)
 *   - 工廠：IdentityAccountFactory(帳戶實作, 本鏈的 KeyringValidator、RecoveryValidator、BOLT 額度…)
 * 之後同一把 FIDO2 根金鑰在本鏈以這個工廠建立帳戶，就會回到原本的身分地址。
 *
 * 舊部署者金鑰檔只需要一行：LEGACY_DEPLOYER_PRIVATE_KEY=0x…（或 DEPLOYER_PRIVATE_KEY=0x…）。
 * 手續費一律由本環境的部署錢包（有餘額的那一個）自動轉入，舊部署者不需要事先有餘額。
 */
import { existsSync, readFileSync, statSync, writeFileSync } from "fs";
import path from "path";
import {
  createPublicClient,
  createWalletClient,
  encodeDeployData,
  formatEther,
  getAddress,
  getContractAddress,
  http,
  parseEther,
  type Abi,
  type Address,
  type Hex,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { CAFECA_ENV, DEPLOYMENT_FILE, ENV_FILE, NETWORK } from "./network.mjs";

const ROOT = process.cwd();
const keyFileArg = process.argv[2];
if (!keyFileArg) {
  console.error("用法：CAFECA_ENV=production npm run legacy:replay -- <舊部署者金鑰檔>");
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
const artifact = (name: string) => JSON.parse(readFileSync(path.join(ROOT, "scripts", "artifacts", `${name}.json`), "utf8")) as { abi: Abi; bytecode: Hex };

const legacyCfg = JSON.parse(readFileSync(path.join(ROOT, "deployments", "legacy-identities.json"), "utf8"))["boltchain-testnet"] as {
  deployer: Address;
  accountImpl: { address: Address; nonce: number };
  factory: { address: Address; nonce: number };
};

if (!existsSync(keyFileArg) || statSync(keyFileArg).isDirectory()) {
  console.error(`${keyFileArg} 不是金鑰檔${existsSync(keyFileArg) ? "（是資料夾；scp 可能把檔案放進了這個資料夾，請指定裡面的檔案）" : "（不存在）"}`);
  process.exit(1);
}
const legacyEnv = parseEnv(keyFileArg);
const legacyKey = (legacyEnv.LEGACY_DEPLOYER_PRIVATE_KEY ?? legacyEnv.DEPLOYER_PRIVATE_KEY) as Hex;
if (!legacyKey) throw new Error(`${keyFileArg} 沒有 LEGACY_DEPLOYER_PRIVATE_KEY`);
const legacy = privateKeyToAccount(legacyKey);
if (getAddress(legacy.address) !== getAddress(legacyCfg.deployer)) throw new Error(`金鑰 ${legacy.address} 不是舊部署者 ${legacyCfg.deployer}`);

// Info: (20261207 - Luphia) 部署錢包：本環境的金鑰檔；沒有餘額時改用 app/ 下其他有餘額的部署金鑰
const funderFile = [ENV_FILE, ...["", ".production", ".staging"].map((x) => path.join(ROOT, `.env.deploy${x}`))].find((f) => existsSync(f) && parseEnv(f).DEPLOYER_PRIVATE_KEY);
if (!funderFile) throw new Error(`找不到部署錢包的金鑰檔（${path.relative(ROOT, ENV_FILE)}）`);
const funder = privateKeyToAccount(parseEnv(funderFile).DEPLOYER_PRIVATE_KEY as Hex);

if (!existsSync(DEPLOYMENT_FILE)) throw new Error(`找不到 ${path.relative(ROOT, DEPLOYMENT_FILE)}，請先完成本環境的部署`);
const dep = JSON.parse(readFileSync(DEPLOYMENT_FILE, "utf8"));
for (const k of ["entryPoint", "keyring", "recovery"]) if (!dep[k]) throw new Error(`部署檔缺少 ${k}`);

const rpc = process.env.CAFECA_RPC_URL ?? NETWORK.rpc;
const chain = { id: NETWORK.chainId, name: NETWORK.name, nativeCurrency: NETWORK.native, rpcUrls: { default: { http: [rpc] } } } as const;
const pub = createPublicClient({ chain, transport: http(rpc, { timeout: 60_000 }) });
if ((await pub.getChainId()) !== NETWORK.chainId) throw new Error("RPC 的 chainId 與網路不符");
const legacyWallet = createWalletClient({ account: legacy, chain, transport: http(rpc, { timeout: 120_000 }) });
const funderWallet = createWalletClient({ account: funder, chain, transport: http(rpc, { timeout: 120_000 }) });
const sym = NETWORK.native.symbol;

console.log(`環境 ${CAFECA_ENV}，${NETWORK.name}（${NETWORK.chainId}）`);
console.log(`舊部署者 ${legacy.address}；手續費由部署錢包 ${funder.address}（${path.relative(ROOT, funderFile)}）支付`);

const codeAt = async (a: Address) => {
  const c = await pub.getCode({ address: a });
  return !!c && c !== "0x";
};
const implDone = await codeAt(legacyCfg.accountImpl.address);
const factoryDone = await codeAt(legacyCfg.factory.address);
let nonce = await pub.getTransactionCount({ address: legacy.address, blockTag: "pending" });
const target = legacyCfg.factory.nonce;
if (!factoryDone && nonce > target) throw new Error(`舊部署者在本鏈的 nonce 已是 ${nonce}，超過工廠的 nonce ${target}，無法重建`);
if (!implDone && nonce > legacyCfg.accountImpl.nonce) throw new Error(`舊部署者在本鏈的 nonce 已是 ${nonce}，超過帳戶實作的 nonce ${legacyCfg.accountImpl.nonce}，無法重建`);

if (implDone && factoryDone) {
  console.log("舊工廠與帳戶實作已在本鏈，略過部署");
} else {
  // Info: (20261207 - Luphia) 估算並轉入手續費：空交易（推進 nonce）＋兩筆部署
  const fees = await pub.estimateFeesPerGas();
  const accountData = encodeDeployData({ ...artifact("CafecaAccount"), args: [dep.entryPoint] } as never);
  const native = (k: string, d: string) => parseEther(process.env[k] ?? d);
  const factoryArgs = [
    legacyCfg.accountImpl.address,
    dep.keyring,
    dep.recovery,
    // Info: (20261214 - Luphia) 額度只以 BOLT 計價（與 deploy.ts 的 boltLimits 相同）：defaultToken＝address(0)，nativeDaily＝0
    zeroAddress,
    native("NATIVE_DEFAULT_PER_TX", "10"),
    native("NATIVE_DEFAULT_DAILY", "50"),
    0n,
    0n,
  ];
  const factoryData = encodeDeployData({ ...artifact("IdentityAccountFactory"), args: factoryArgs } as never);
  const gasAccount = ((await pub.estimateGas({ account: legacy.address, data: accountData })) * 13n) / 10n;
  const gasFactory = ((await pub.estimateGas({ account: legacy.address, data: factoryData })) * 13n) / 10n;
  const fillers = BigInt(Math.max(0, target - nonce - 1));
  const need = (fillers * 21_000n + gasAccount + gasFactory) * fees.maxFeePerGas!;
  const bal = await pub.getBalance({ address: legacy.address });
  if (bal < need) {
    const h = await funderWallet.sendTransaction({ to: legacy.address, value: need - bal });
    await pub.waitForTransactionReceipt({ hash: h, timeout: 180_000 });
    console.log(`已由部署錢包轉入 ${formatEther(need - bal)} ${sym} 給舊部署者（推進 ${fillers} 個 nonce＋兩筆部署）`);
  }
  const fee = { maxFeePerGas: fees.maxFeePerGas!, maxPriorityFeePerGas: fees.maxPriorityFeePerGas! };

  let last: Hex | null = null;
  const fillTo = async (n: number) => {
    while (nonce < n) {
      last = await legacyWallet.sendTransaction({ to: legacy.address, value: 0n, nonce, gas: 21_000n, ...fee });
      nonce++;
      // Info: (20261207 - Luphia) 每 10 筆等一次確認，避免節點的交易池對單一帳戶的待處理數量有上限
      if (nonce % 10 === 0) {
        await pub.waitForTransactionReceipt({ hash: last, timeout: 180_000 });
        process.stdout.write(`  nonce ${nonce}\n`);
      }
    }
    if (last) await pub.waitForTransactionReceipt({ hash: last, timeout: 180_000 });
  };
  const deployAt = async (label: string, data: Hex, gas: bigint, expected: Address) => {
    if (getAddress(getContractAddress({ from: legacy.address, nonce: BigInt(nonce) })) !== getAddress(expected)) throw new Error(`${label} 的 nonce 不符`);
    const h = await legacyWallet.sendTransaction({ data, nonce, gas, ...fee });
    nonce++;
    const rc = await pub.waitForTransactionReceipt({ hash: h, timeout: 180_000 });
    if (rc.status !== "success" || getAddress(rc.contractAddress!) !== getAddress(expected)) throw new Error(`${label} 部署失敗 ${h}`);
    console.log(`  ${label.padEnd(24)} ${expected}  ${NETWORK.explorer}/tx/${h}`);
  };

  if (!implDone) {
    await fillTo(legacyCfg.accountImpl.nonce);
    await deployAt("CafecaAccount（舊地址）", accountData, gasAccount, legacyCfg.accountImpl.address);
  }
  await fillTo(target);
  await deployAt("IdentityAccountFactory（舊地址）", factoryData, gasFactory, legacyCfg.factory.address);
}

const out = { ...dep, legacyFactory: legacyCfg.factory.address, legacyAccountImpl: legacyCfg.accountImpl.address };
writeFileSync(DEPLOYMENT_FILE, JSON.stringify(out, null, 2) + "\n", { mode: 0o600 });
console.log(`\n已寫入 ${path.relative(ROOT, DEPLOYMENT_FILE)}（legacyFactory、legacyAccountImpl）`);
console.log(`請在 /admin/contracts 匯入最後的部署檔或貼上以下整行。\nCAFECA_DEPLOYMENT=${JSON.stringify(out)}`);
