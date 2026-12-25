/**
 * Info: (20261224 - Luphia)
 * 部署 CAFECA 合約（網路由 CAFECA_NETWORK 指定，預設 BorgChain 主網 28222）
 *
 *   npm run deploy
 *
 * 開發環境可產生獨立的測試金鑰。正式環境須先準備部署錢包、治理多簽與各角色的公開地址。
 * 僅使用指定的部署者，餘額不足時停止。
 * 每個環境（CAFECA_ENV＝development／staging／production）部署自己的合約、使用自己的金鑰：
 *   金鑰：development 用 .env.local，其他用 .env.deploy.<env>；部署結果：deployments/<network>.<env>.json。
 *   兩者都不進 git。部署完成後將公開 JSON 或印出的 CAFECA_DEPLOYMENT=… 匯入該環境的 /admin/contracts。
 *   例：CAFECA_ENV=staging npm run deploy -- --cafeca-anchor
 *
 * 增量部署 ERC-7739 世代（docs/erc7739-deploy.md）：npm run deploy -- --erc7739
 *   部署 Erc7739Hasher、KeyringValidator2、第二代 RecoveryValidator 與第三版工廠；不動既有合約與身分地址。
 *
 * 增量部署法人帳戶（規格 16.4）：npm run deploy -- --entity
 *   只部署 MemberValidator 與 EntityAccountFactory（讀 IdentityRegistry v2），不動既有自然人帳戶。
 *
 * 增量部署稽核紀錄上鏈合約（規格 16.6 P3-A6）：npm run deploy -- --anchor
 *
 * 確定性部署（換鏈後錢包地址不變）：每條新鏈先執行一次 npm run deploy -- --create3-factory
 *   （以 .env.create3 的專用金鑰在 nonce 0 部署 CafecaCreate3Factory，地址寫入 networks.json），
 *   之後的部署都經由它以 CREATE3 進行；合約地址只由（部署者、合約名稱）決定。
 *
 * 增量部署通用存證合約 CafecaAnchor（資產 epoch、資料證明、稽核紀錄）：npm run deploy -- --cafeca-anchor
 * 增量部署共同帳戶（CafecaSharedAccount 實作＋工廠）：npm run deploy -- --shared-account
 *   上鏈金鑰 ANCHOR_PRIVATE_KEY 會被設為 operator；部署者為 owner。
 *
 * 新部署建立 RotatingAttestationRegistry 及其唯一的 IdentityRegistry 子合約。舊式雙寫及資料匯入流程已封存。
 */
import { readFileSync, writeFileSync, existsSync } from "fs";
import { CAFECA_ENV, DEPLOYMENT_FILE, ENV_FILE, NETWORK } from "./network.mjs";
import path from "path";
import {
  createPublicClient,
  createWalletClient,
  encodeDeployData,
  formatEther,
  getAddress,
  getContractAddress,
  http,
  keccak256,
  parseEther,
  toBytes,
  toHex,
  type Abi,
  type Address,
  type Hex,
  zeroAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import { p256 } from "@noble/curves/p256";
import { sha256 } from "@noble/hashes/sha256";

/** Info: (20261014 - Luphia) 新帳戶預設的 BOLT（原生幣）額度：開戶即可轉帳 BOLT（與 server/native-limits.ts 一致） */
function native(env: Record<string, string>) {
  const v = (k: string, d: string) => parseEther(process.env[k] ?? env[k] ?? d);
  return [v("NATIVE_DEFAULT_PER_TX", "10"), v("NATIVE_DEFAULT_DAILY", "50")] as const;
}

/**
 * Info: (20261214 - Luphia)
 * 工廠的預設額度參數（defaultToken, defaultPerTx, defaultDaily, nativePerTx, nativeDaily）：額度只以 BOLT 計價。
 * defaultToken＝address(0)（原生幣）並帶 BOLT 額度；nativeDaily＝0，工廠就只安裝這一筆額度。
 */
function boltLimits(env: Record<string, string>) {
  const [perTx, daily] = native(env);
  return [zeroAddress, perTx, daily, 0n, 0n] as const;
}

// Info: (20261225 - Luphia) 託管環境一律禁止舊腳本。離線開發的正式角色檢查只能在明確指定的 31337 回環鏈執行。
const localRehearsal = CAFECA_ENV === "development" && NETWORK.key === "local" && NETWORK.chainId === 31337 &&
  /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(process.env.CAFECA_RPC_URL ?? "");
if (process.env.CALOUD_ENV || process.env.CAFECA_STATION || (process.env.CAFECA_MODE === "production" && !localRehearsal))
  throw new Error("託管站台部署請使用外部簽署與受限部署工作程序");
const ROOT = process.cwd();
// Info: (20261207 - Luphia) 部署結果只寫在本機、不進 git（每個環境一個檔案）
const OUT_FILE = DEPLOYMENT_FILE;
const IN_FILE = DEPLOYMENT_FILE;
if (process.argv.includes("--publish")) {
  console.error("部署結果不進 git，已不支援 --publish。請在該環境的 /admin/contracts 匯入公開部署檔。");
  process.exit(1);
}

/** Info: (20261214 - Luphia) 部署時鏈的創世區塊雜湊（main 一開始讀取）：寫進部署檔，App 以此偵測鏈重置（server/chain-guard.ts） */
let GENESIS: Hex | undefined;

/** Info: (20261207 - Luphia) 寫入部署檔，並印出要設定到該環境的 CAFECA_DEPLOYMENT */
function saveDeployment(d: Record<string, unknown>) {
  if (GENESIS) {
    // Info: (20261214 - Luphia) 部署檔屬於重置前的鏈：不可把新合約混進舊部署檔（舊位址在新鏈上不存在）
    if (d.genesisHash && String(d.genesisHash).toLowerCase() !== GENESIS.toLowerCase())
      throw new Error(`部署檔 ${path.relative(ROOT, OUT_FILE)} 屬於創世區塊 ${d.genesisHash} 的鏈，目前的鏈是 ${GENESIS}（鏈已重置）：請先完整部署（npm run deploy）`);
    d = { ...d, genesisHash: GENESIS };
  }
  writeFileSync(OUT_FILE, JSON.stringify(d, null, 2) + "\n", { mode: 0o600 });
  console.log(`\n[${CAFECA_ENV}] 部署位址已寫入 ${path.relative(ROOT, OUT_FILE)}（不進 git）。`);
  console.log(`請在 ${CAFECA_ENV} 的 /admin/contracts 匯入部署檔或貼上以下整行，驗證後再套用。\nCAFECA_DEPLOYMENT=${JSON.stringify(d)}\n`);
}

// Deprecated: (20261220 - Luphia) remove eslint-disable
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Dep = Record<string, any>;

function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, "");
  }
  return out;
}

function artifact(name: string): { abi: Abi; bytecode: Hex } {
  return JSON.parse(readFileSync(path.join(ROOT, "scripts", "artifacts", `${name}.json`), "utf8"));
}

async function main() {
  // Info: (20261224 - Luphia) 部署身分固定在指定檔案，禁止因餘額不足改用或動用另一個環境的錢包。
  if (process.argv.includes("--identity")) throw new Error("原實名資料移轉已封存。請在新環境執行完整部署。");
  const KEY_FILE = ENV_FILE;
  const envText = existsSync(KEY_FILE) ? readFileSync(KEY_FILE, "utf8") : "";
  const env = parseEnv(envText);
  const production = CAFECA_ENV === "production" || [process.env.CAFECA_MODE, env.CAFECA_MODE].includes("production");
  if (env.CALOUD_ENV || env.CAFECA_STATION || (env.CAFECA_MODE === "production" && !localRehearsal))
    throw new Error("託管站台部署請使用外部簽署與受限部署工作程序");
  const setting = (name: string) => process.env[name] ?? env[name];
  if (production && !env.DEPLOYER_PRIVATE_KEY) throw new Error("正式部署需提供專用部署錢包");
  // Info: (20261224 - Luphia) 開發環境可建立測試密鑰。正式部署只接收使用者核定的公開角色地址。
  const gen: Record<string, () => Promise<string> | string> = {
    DEPLOYER_PRIVATE_KEY: generatePrivateKey,
    RPC_URL: () => NETWORK.rpc,
    // Info: (20261207 - Luphia) 上鏈（存證）專用金鑰，與部署者／營運金鑰分開（計畫 A-7）
    ANCHOR_PRIVATE_KEY: generatePrivateKey,
    PAYMASTER_SIGNER_KEY: generatePrivateKey,
    CARD_ISSUER_KEY: generatePrivateKey,
    KYC_SIGNER_KEY: generatePrivateKey,
    VISA_OPERATOR_KEY: generatePrivateKey,
    MERCHANT_KEY: generatePrivateKey,
    // Info: (20260927 - Luphia) 平台根金鑰（正式版離線保存）：授權安裝與輪替每個帳戶的平台備援金鑰
    GUARDIAN_ROOT_KEY: generatePrivateKey,
    // Info: (20260927 - Luphia) 衍生每個帳戶備援金鑰的種子（正式版：HSM 內每個帳戶產生獨立金鑰，不可匯出）
    GUARDIAN_SEED: () => toHex(crypto.getRandomValues(new Uint8Array(32))),
    SESSION_SECRET: () => toHex(crypto.getRandomValues(new Uint8Array(32))),
    // Info: (20260929 - Luphia) KYC 人工複核後台（/admin/kyc）的登入密碼
    KYC_REVIEW_TOKEN: () => toHex(crypto.getRandomValues(new Uint8Array(16))).slice(2),
    // Info: (20260929 - Luphia) K_pairwise：KYC Credential 的 pairwise_id（§16.3），與 SESSION_SECRET 衍生的 kycIdHash 金鑰分開
    KYC_PAIRWISE_KEY: () => toHex(crypto.getRandomValues(new Uint8Array(32))).slice(2),
    // Info: (20261224 - Luphia) 資料調閱資料包的 ES256 簽章金鑰（P-256 私鑰 hex；公鑰公布在 /api/federation/disclosure-keys）
    DISCLOSURE_SIGNING_KEY: () => Buffer.from(p256.utils.randomPrivateKey()).toString("hex"),
  };
  let appended = "";
  for (const [k, fn] of Object.entries(gen)) {
    // Info: (20261222 - Luphia) 私密登入啟用後不可重新產生已退役的舊代號金鑰。
    if (production || (k === "KYC_PAIRWISE_KEY" && setting("CAFECA_FEDERATION") !== "demo")) continue;
    if (["KYC_SIGNER", "CARD_ISSUER", "GUARDIAN_ROOT", "PAYMASTER_SIGNER"].some((p) => k === p + "_KEY" && setting(p + "_ADDRESS"))) continue;
    if (env[k] === undefined) {
      env[k] = await fn();
      appended += `${k}=${env[k]}\n`;
    }
  }
  if (appended) {
    writeFileSync(KEY_FILE, envText + (envText.endsWith("\n") || !envText ? "" : "\n") + "\n# 由 npm run deploy 產生\n" + appended, { mode: 0o600 });
    console.log("已產生測試金鑰並寫入本環境的金鑰檔");
  }

  /**
   * Info: (20261207 - Luphia)
   * RPC：CAFECA_RPC_URL 優先；其次是金鑰檔的 RPC_URL（但只有在它就是目標網路時才用，
   * 例如伺服器的 .env.local 仍指向 Boltchain 節點時，部署到 BorgChain 會改用 networks.json 的 RPC）
   */
  async function chainIdOf(url: string) {
    return createPublicClient({ transport: http(url, { timeout: 15_000, fetchOptions: { redirect: "error" } }) }).getChainId().catch(() => null);
  }
  let rpc = process.env.CAFECA_RPC_URL ?? "";
  if (!rpc) rpc = env.RPC_URL && (await chainIdOf(env.RPC_URL)) === NETWORK.chainId ? env.RPC_URL : NETWORK.rpc;
  const deployer = privateKeyToAccount(env.DEPLOYER_PRIVATE_KEY as Hex);
  const pub = createPublicClient({ transport: http(rpc, { timeout: 60_000, fetchOptions: { redirect: "error" } }) });
  const chainId = await pub.getChainId();
  if (chainId !== NETWORK.chainId) throw new Error(`RPC 回傳的 chainId ${chainId} 與網路 ${NETWORK.key}（${NETWORK.chainId}）不符`);
  GENESIS = (await pub.getBlock({ blockNumber: 0n })).hash ?? undefined;
  console.log(`RPC 已確認（創世區塊 ${GENESIS}）`);
  const chain = {
    id: chainId,
    name: NETWORK.name,
    nativeCurrency: NETWORK.native,
    rpcUrls: { default: { http: [rpc] } },
  } as const;
  const wallet = createWalletClient({ account: deployer, chain, transport: http(rpc, { timeout: 120_000, fetchOptions: { redirect: "error" } }) });

  const balance = await pub.getBalance({ address: deployer.address });
  console.log(`環境 ${CAFECA_ENV}（金鑰 ${path.relative(ROOT, KEY_FILE)}），chainId ${chainId}，部署者 ${deployer.address}，餘額 ${formatEther(balance)} ${NETWORK.native.symbol}`);
  const factoryOnly = process.argv.includes("--factory");
  const entityOnly = process.argv.includes("--entity");
  const anchorOnly = process.argv.includes("--anchor");
  const cafecaAnchorOnly = process.argv.includes("--cafeca-anchor");
  const create3Only = process.argv.includes("--create3-factory");
  const sharedOnly = process.argv.includes("--shared-account");
  const deposit = factoryOnly ? 0n : parseEther(env.PAYMASTER_DEPOSIT ?? "5");
  const stake = factoryOnly ? 0n : parseEther(env.PAYMASTER_STAKE ?? "1");
  if (!entityOnly && !cafecaAnchorOnly && !create3Only && !sharedOnly && !process.argv.includes("--erc7739") && balance < deposit + stake + parseEther(factoryOnly ? "0.2" : "1")) {
    console.error(`\n部署者地址：${deployer.address}`);
    console.error(`請轉入 ${NETWORK.native.symbol} 到這個地址（目前 ${formatEther(balance)} ${NETWORK.native.symbol}），再執行一次 npm run deploy。`);
    console.error("請確認本環境部署檔的 DEPLOYER_PRIVATE_KEY，請妥善保管。\n");
    console.error(`餘額不足：需要至少 ${formatEther(deposit + stake + parseEther("1"))} ${NETWORK.native.symbol}（paymaster 押金＋質押＋部署 gas）`);
    process.exit(1);
  }

  // Info: (20260927 - Luphia) P-256 precompile 檢查（EIP-7951 / RIP-7212，位址 0x100）
  {
    const priv = p256.utils.randomPrivateKey();
    const pt = p256.getPublicKey(priv, false);
    const h = sha256(new TextEncoder().encode("cafeca"));
    const sig = p256.sign(h, priv, { lowS: true });
    const input = toHex(new Uint8Array([...h, ...hexBytes(sig.r), ...hexBytes(sig.s), ...pt.slice(1)]));
    const r = await pub.call({ to: "0x0000000000000000000000000000000000000100", data: input }).catch(() => ({ data: undefined }));
    console.log(`P-256 precompile：${r.data && BigInt(r.data) === 1n ? "可用 ✓" : "不可用（合約會改用 Solidity 實作，gas 較高）"}`);
  }

  const block = await pub.getBlock();
  const legacy = block.baseFeePerGas === null || block.baseFeePerGas === undefined;
  const feeOpts = async () => (legacy ? { gasPrice: ((await pub.getGasPrice()) * 12n) / 10n } : {});

  /**
   * Info: (20261207 - Luphia)
   * ───────── 確定性部署（docs/identity-continuity-plan.md 第 6 節） ─────────
   * CafecaCreate3Factory 以專用金鑰（.env.create3）在每條鏈的 nonce 0 部署，地址各鏈相同，寫在 networks.json。
   * 有它時，所有合約都以 CREATE3 部署：地址只由（部署者、salt）決定，換鏈後錢包工廠與帳戶實作地址不變，
   * 同一把 FIDO2 金鑰在每條鏈得到同一個錢包地址。
   */
  if (create3Only) {
    const f = path.join(ROOT, ".env.create3");
    let key = existsSync(f) ? parseEnv(readFileSync(f, "utf8")).CREATE3_FACTORY_DEPLOYER_KEY : "";
    if (!key) {
      if (production) throw new Error("正式環境需另備 CREATE3 專用部署金鑰，不自動生成");
      key = generatePrivateKey();
      writeFileSync(
        f,
        "# CafecaCreate3Factory 專用部署金鑰：每條新鏈只用它送第一筆交易（nonce 0）部署工廠，讓工廠地址各鏈相同。\n" +
          "# 請備份到安全的地方；不可遺失，也不可拿去做任何其他交易。\n" +
          `CREATE3_FACTORY_DEPLOYER_KEY=${key}\n`,
        { mode: 0o600 },
      );
      console.log(`已產生專用金鑰並寫入 ${path.relative(ROOT, f)}（不進 git，請備份）`);
    }
    const acct = privateKeyToAccount(key as Hex);
    const expected = getContractAddress({ from: acct.address, nonce: 0n });
    const code = await pub.getCode({ address: expected });
    if (code && code !== "0x") {
      console.log(`CafecaCreate3Factory 已部署：${expected}`);
    } else {
      const nonce = await pub.getTransactionCount({ address: acct.address });
      if (nonce !== 0) throw new Error(`專用金鑰 ${acct.address} 在這條鏈的 nonce 是 ${nonce}，不是 0，無法部署到各鏈相同的地址`);
      // Info: (20261224 - Luphia) 正式部署不由其他錢包自動補款。
      const a = artifact("CafecaCreate3Factory");
      const gas = ((await pub.estimateGas({ account: acct.address, data: a.bytecode })) * 13n) / 10n;
      const fees = legacy ? { gasPrice: ((await pub.getGasPrice()) * 15n) / 10n } : await pub.estimateFeesPerGas();
      const unit = "gasPrice" in fees && fees.gasPrice ? fees.gasPrice : (fees as { maxFeePerGas: bigint }).maxFeePerGas;
      const need = gas * unit;
      const bal = await pub.getBalance({ address: acct.address });
      if (bal < need) {
        if (production) throw new Error("CREATE3 專用錢包餘額不足，請另行核准手續費");
        const topUp = await wallet.sendTransaction({ to: acct.address, value: need - bal, ...(await feeOpts()) } as never);
        await pub.waitForTransactionReceipt({ hash: topUp, timeout: 180_000 });
        console.log(`已由部署錢包轉入 ${formatEther(need - bal)} ${NETWORK.native.symbol} 給專用金鑰 ${acct.address}（只付這一筆部署的手續費）`);
      }
      const w = createWalletClient({ account: acct, chain, transport: http(rpc, { timeout: 120_000, fetchOptions: { redirect: "error" } }) });
      const hash = await w.deployContract({ abi: a.abi, bytecode: a.bytecode, gas, ...fees } as never);
      const rc = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
      if (rc.status !== "success" || !rc.contractAddress || getAddress(rc.contractAddress) !== getAddress(expected)) throw new Error(`CafecaCreate3Factory 部署失敗 ${hash}`);
      console.log(`CafecaCreate3Factory 已部署：${expected}（${NETWORK.explorer}/tx/${hash}）`);
    }
    const nf = path.join(ROOT, "deployments", "networks.json");
    const nets = JSON.parse(readFileSync(nf, "utf8"));
    if (nets[NETWORK.key].create3Factory !== expected) {
      nets[NETWORK.key].create3Factory = expected;
      writeFileSync(nf, JSON.stringify(nets, null, 2) + "\n");
      console.log(`已寫入 deployments/networks.json（${NETWORK.key}.create3Factory），請提交這個檔案`);
    }
    return;
  }

  const C3 = NETWORK.create3Factory as Address | undefined;
  const c3Abi = artifact("CafecaCreate3Factory").abi;
  // Info: (20261224 - Luphia) 身分相關模組採新部署命名空間，避免 CREATE3 沿用舊治理者與不可變的舊合約引用。
  const saltOf = (name: string) => {
    const independent = ["CafecaAnchor", "CafecaSharedAccount", "CafecaSharedAccountFactory"].includes(name);
    return keccak256(toBytes((independent ? "CAFECA_V2/" : "CAFECA_IDENTITY_V3/") + name));
  };
  /** Info: (20261207 - Luphia) 確定性部署時預測合約地址（與建構子參數無關） */
  async function predicted(name: string): Promise<Address> {
    // Info: (20261214 - Luphia) name 是 CREATE3 的 salt 標籤（同一份合約部署多次時，例如兩代工廠，以標籤區分）
    return getAddress((await pub.readContract({ address: C3!, abi: c3Abi, functionName: "getDeployed", args: [deployer.address, saltOf(name)] })) as Address);
  }
  if (C3) {
    const code = await pub.getCode({ address: C3 });
    if (!code || code === "0x") throw new Error(`networks.json 的 create3Factory ${C3} 在這條鏈上沒有合約，請先執行 npm run deploy -- --create3-factory`);
    console.log(`確定性部署：CafecaCreate3Factory ${C3}，部署者 ${deployer.address}`);
  } else if (!process.argv.includes("--non-deterministic") && !cafecaAnchorOnly && !anchorOnly) {
    throw new Error("這個網路還沒有 CafecaCreate3Factory。請先執行 npm run deploy -- --create3-factory（換鏈後錢包地址才會相同）；確定不需要時加 --non-deterministic");
  }

  async function deploy(name: string, args: unknown[] = [], label = name): Promise<Address> {
    const a = artifact(name);
    if (C3) {
      const addr = await predicted(label);
      const existing = await pub.getCode({ address: addr });
      if (existing && existing !== "0x") {
        console.log(`  ${label.padEnd(24)} ${addr}（已存在，沿用）`);
        return addr;
      }
      const initCode = encodeDeployData({ abi: a.abi, bytecode: a.bytecode, args } as never);
      const hash = await wallet.writeContract({ address: C3, abi: c3Abi, functionName: "deploy", args: [saltOf(label), initCode], ...(await feeOpts()) } as never);
      const rc = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
      if (rc.status !== "success") throw new Error(`${label} 部署失敗 ${hash}`);
      console.log(`  ${label.padEnd(24)} ${addr}`);
      return addr;
    }
    const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode, args, ...(await feeOpts()) } as never);
    const rc = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (rc.status !== "success" || !rc.contractAddress) throw new Error(`${name} 部署失敗 ${hash}`);
    const addr = getAddress(rc.contractAddress);
    console.log(`  ${name.padEnd(24)} ${addr}`);
    return addr;
  }

  /**
   * Info: (20261224 - Luphia) 增量部署前確認指定部署者有足夠的手續費。
   * 估算：每個合約 (initcode bytes × 216 + 30 萬) gas × 目前的 gas 價格 × 1.5。
   */
  async function ensureDeployerFunds(contracts: string[]) {
    const gas = contracts.reduce((t, n) => t + BigInt((artifact(n).bytecode.length - 2) / 2) * 216n + 300_000n, 0n);
    const fees = legacy ? { gasPrice: await pub.getGasPrice() } : await pub.estimateFeesPerGas();
    const unit = "gasPrice" in fees && fees.gasPrice ? fees.gasPrice : (fees as { maxFeePerGas: bigint }).maxFeePerGas;
    const need = (gas * unit * 3n) / 2n;
    const have = await pub.getBalance({ address: deployer.address });
    const sym = NETWORK.native.symbol;
    console.log(`手續費估計約 ${formatEther(need)} ${sym}（部署 ${contracts.length} 個合約）；部署錢包 ${deployer.address} 餘額 ${formatEther(have)} ${sym}`);
    if (have >= need) return;
    const short = ((need - have) * 6n) / 5n;
    throw new Error(`指定部署錢包餘額不足，請先補足約 ${formatEther(short)} ${sym}。已停止部署。`);
  }

  async function send(address: Address, name: string, fn: string, args: unknown[] = [], value = 0n) {
    const a = artifact(name);
    const hash = await wallet.writeContract({ address, abi: a.abi, functionName: fn, args, value, ...(await feeOpts()) } as never);
    const rc = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (rc.status !== "success") throw new Error(`${name}.${fn} 失敗 ${hash}`);
  }

  /** Info: (20261211 - Luphia) CREATE3 標籤 → 部署檔欄位（與上面各段 deploy() 使用的標籤一致） */
  const C3_LABELS: Record<string, string> = {
    entryPoint: "EntryPoint",
    accountImpl: "CafecaAccount",
    attestation: "RotatingAttestationRegistry",
    deviceDirectory: "DeviceDirectory",
    keyring: "KeyringValidator",
    recovery: "RecoveryValidator",
    channelValidator: "ChannelValidator",
    channelManager: "ChannelManager",
    factory: "IdentityAccountFactory",
    paymaster: "CafecaPaymaster",
    memberValidator: "MemberValidator",
    entityFactory: "EntityAccountFactory",
    auditAnchor: "AuditAnchor",
    cafecaAnchor: "CafecaAnchor",
    sharedAccountImpl: "CafecaSharedAccount",
    sharedAccountFactory: "CafecaSharedAccountFactory",
    erc7739Hasher: "Erc7739Hasher",
    keyring2: "KeyringValidator2",
    recovery2: "RecoveryValidator2",
    factory3: "IdentityAccountFactory3",
  };

  const hasCode = async (a: unknown) => {
    if (typeof a !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(a)) return false;
    const c = await pub.getCode({ address: a as Address });
    return !!c && c !== "0x";
  };

  /** Info: (20261211 - Luphia) 以 CREATE3 預測地址找出這個部署者在本鏈已部署的合約（有合約才算） */
  async function discoverDeployment(): Promise<Dep> {
    const found: Dep = {};
    if (!C3) return found;
    for (const [k, label] of Object.entries(C3_LABELS)) {
      const a = await predicted(label);
      if (await hasCode(a)) found[k] = a;
    }
    if (found.attestation) found.identityRegistry = await registryOf(found.attestation);
    // Info: (20261211 - Luphia) 索引起點：完整部署最先部署的 EntryPoint（沒有時用 KeyringValidator）所在的區塊（二分搜尋）
    const first = found.entryPoint ?? found.keyring;
    if (first) {
      let lo = 0n;
      let hi = await pub.getBlockNumber();
      while (lo < hi) {
        const mid = (lo + hi) / 2n;
        const c = await pub.getCode({ address: first, blockNumber: mid }).catch(() => undefined);
        if (c && c !== "0x") hi = mid;
        else lo = mid + 1n;
      }
      found.startBlock = Number(lo);
    }
    return found;
  }

  /**
   * Info: (20261224 - Luphia)
   * 既有的身分合約部署（--erc7739、--factory、--entity、--anchor 共用），並自動更新部署檔：
   * 1. 讀 --from <檔案>、環境變數 CAFECA_DEPLOYMENT、deployments/<network>.<env>.json 中第一個屬於本鏈的；
   * 2. 有 CafecaCreate3Factory 時，以預測地址找出鏈上實際已部署的合約，補上部署檔缺少的欄位
   *    （例如部署檔只記了存證合約、或在別台機器部署）；
   * 3. 確認 keyring／recovery／factory 在鏈上有合約，寫回部署檔後回傳。
   * 不看 deployed 旗標，以鏈上實際狀態為準。
   */
  async function existingIdentityDeployment(): Promise<Dep> {
    const fromIdx = process.argv.indexOf("--from");
    const sources: { name: string; load: () => string | null }[] = [
      { name: fromIdx > 0 ? (process.argv[fromIdx + 1] ?? "--from") : "", load: () => (fromIdx > 0 && process.argv[fromIdx + 1] ? readFileSync(path.resolve(process.argv[fromIdx + 1]), "utf8") : null) },
      { name: "環境變數 CAFECA_DEPLOYMENT", load: () => process.env.CAFECA_DEPLOYMENT || null },
      { name: path.relative(ROOT, IN_FILE), load: () => (existsSync(IN_FILE) ? readFileSync(IN_FILE, "utf8") : null) },
    ].filter((x) => x.name);
    const notes: string[] = [];
    let base: Dep = {};
    let baseName = "";
    for (const src of sources) {
      let d: Dep;
      try {
        const raw = src.load();
        if (!raw) continue;
        d = JSON.parse(raw);
      } catch (e) {
        notes.push(`${src.name}：無法讀取（${e instanceof Error ? e.message : e}）`);
        continue;
      }
      if (d.chainId !== chainId) {
        notes.push(`${src.name}：chainId 是 ${d.chainId ?? "（沒有）"}，不是 ${chainId}，略過`);
        continue;
      }
      if (d.genesisHash && GENESIS && String(d.genesisHash).toLowerCase() !== GENESIS.toLowerCase()) {
        notes.push(`${src.name}：屬於重置前的鏈（創世區塊 ${d.genesisHash}），略過`);
        continue;
      }
      base = d;
      baseName = src.name;
      break;
    }
    const found = await discoverDeployment();
    // Info: (20261211 - Luphia) 部署檔裡的位址在鏈上沒有合約時，以鏈上找到的為準
    const merged: Dep = { ...found };
    for (const [k, v] of Object.entries(base)) {
      if (typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) && !(await hasCode(v))) {
        if (!found[k]) notes.push(`${baseName}：${k} ${v} 在鏈上沒有合約`);
        continue;
      }
      if (v !== undefined && v !== null) merged[k] = v;
    }
    merged.chainId = chainId;
    const missing = ["keyring", "recovery", "factory", "accountImpl", "entryPoint"].filter((k) => !merged[k]);
    if (missing.length) {
      throw new Error(
        [
          `這條鏈上找不到 ${CAFECA_ENV} 環境的身分合約（缺少 ${missing.join("、")}）：`,
          ...notes.map((w) => `  - ${w}`),
          C3 ? `  - 以部署者 ${deployer.address} 的 CREATE3 預測地址也找不到；請確認用的是這個環境的部署金鑰（${path.relative(ROOT, KEY_FILE)}）` : "  - 沒有 CafecaCreate3Factory，無法自動找出合約",
          "可以把該環境 App 目前的 CAFECA_DEPLOYMENT 帶進來：CAFECA_DEPLOYMENT='{...}' 或 --from <檔案>；或先完整部署（npm run deploy）。",
        ].join("\n"),
      );
    }
    if (!merged.attestation || !merged.identityRegistry ||
      await registryOf(merged.attestation) !== getAddress(merged.identityRegistry))
      throw new Error("部署的治理與資格合約不成對，禁止混合環境");
    merged.deployed = true;
    // Info: (20261214 - Luphia) 部署檔的 startBlock 比鏈上合約實際出現的區塊還晚：部署檔屬於重置前的鏈，以鏈上為準
    if (found.startBlock !== undefined && typeof merged.startBlock === "number" && merged.startBlock > found.startBlock) {
      notes.push(`${baseName}：startBlock ${merged.startBlock} 晚於合約實際部署的區塊 ${found.startBlock}，改用 ${found.startBlock}`);
      merged.startBlock = found.startBlock;
    }
    merged.startBlock ??= found.startBlock ?? 0;
    if (GENESIS) merged.genesisHash = GENESIS;
    for (const n of notes) console.log(`  註：${n}`);
    const before = existsSync(IN_FILE) ? readFileSync(IN_FILE, "utf8") : "";
    const after = JSON.stringify(merged, null, 2) + "\n";
    if (before !== after) {
      writeFileSync(OUT_FILE, after, { mode: 0o600 });
      const added = Object.keys(merged).filter((k) => !(k in base));
      console.log(`已更新部署檔 ${path.relative(ROOT, OUT_FILE)}（依據：${baseName || "鏈上 CREATE3 預測地址"}${added.length ? `；由鏈上補上 ${added.join("、")}` : ""}）`);
    }
    return merged;
  }

  // Info: (20260927 - Luphia) 只重新部署工廠（其餘合約不變時使用：npm run deploy -- --factory）
  if (factoryOnly) {
    const d = await existingIdentityDeployment();
    console.log("只重新部署 IdentityAccountFactory…");
    const factory = await deploy("IdentityAccountFactory", [d.accountImpl, d.keyring, d.recovery, ...boltLimits(env)]);
    saveDeployment({ ...d, factory });
    console.log(`完成 ✓ 舊工廠 ${d.factory} → 新工廠 ${factory}`);
    console.log("注意：帳戶地址由工廠地址決定，舊工廠建立的測試錢包需重新開戶。");
    return;
  }

  async function registryOf(authority: Address) {
    const child = getContractAddress({ from: authority, nonce: 1n });
    const registry = await pub.readContract({ address: authority, abi: artifact("RotatingAttestationRegistry").abi, functionName: "identityRegistry" }) as Address;
    if (getAddress(registry) !== child || !(await hasCode(child)) ||
      getAddress(await pub.readContract({ address: child, abi: artifact("IdentityRegistry").abi, functionName: "governance" }) as Address) !== getAddress(authority))
      throw new Error("實名治理與子合約地址不符");
    return child;
  }

  function role(name: string): Address {
    const address = setting(name + "_ADDRESS");
    if (address) return getAddress(address);
    if (!production && env[name + "_KEY"]) return privateKeyToAccount(env[name + "_KEY"] as Hex).address;
    throw new Error("缺少核准的公開地址 " + name + "_ADDRESS");
  }

  async function deployPaymaster(entryPoint: Address, registry: Address, channelManager: Address) {
    const paymaster = await deploy("CafecaPaymaster", [entryPoint, pmSigner, registry, channelManager, deployer.address]);
    await send(paymaster, "CafecaPaymaster", "setTier", [0, parseEther("5"), 30]);
    await send(paymaster, "CafecaPaymaster", "setTier", [1, parseEther("15"), 100]);
    await send(paymaster, "CafecaPaymaster", "setTier", [2, parseEther("50"), 300]);
    await send(paymaster, "CafecaPaymaster", "deposit", [], deposit);
    await send(paymaster, "CafecaPaymaster", "addStake", [86400], stake);
    return paymaster;
  }

  /** Info: (20261214 - Luphia) 法人帳戶：MemberValidator（成員簽署、額度只能由管理者調整）＋工廠；預設額度以 BOLT 計價（與自然人相同） */
  async function deployEntity(accountImpl: Address, identityRegistry: Address) {
    const memberValidator = await deploy("MemberValidator", [identityRegistry, deployer.address]);
    const entityFactory = await deploy("EntityAccountFactory", [accountImpl, memberValidator, ...boltLimits(env)]);
    return { memberValidator, entityFactory };
  }

  if (entityOnly) {
    const d = await existingIdentityDeployment();
    if (!d.identityRegistry) throw new Error("請先完成新版實名合約部署");
    if (d.entityFactory && !process.argv.includes("--force")) throw new Error(`已經部署過法人帳戶合約（${d.entityFactory}）；要重新部署請加 --force`);
    console.log("部署法人帳戶合約…");
    const e = await deployEntity(d.accountImpl, d.identityRegistry);
    saveDeployment({ ...d, ...e });
    console.log(`完成 ✓ 已寫入 ${path.relative(ROOT, OUT_FILE)}，請在管理後台更新合約地址`);
    return;
  }

  /** Info: (20261215 - Luphia) 共同帳戶：不可升級的實作＋工廠（不依賴其他合約；CREATE3 部署，換創世後地址不變） */
  async function deploySharedAccount() {
    const sharedAccountImpl = await deploy("CafecaSharedAccount");
    const sharedAccountFactory = await deploy("CafecaSharedAccountFactory", [sharedAccountImpl]);
    return { sharedAccountImpl, sharedAccountFactory };
  }

  // Info: (20261215 - Luphia) 只部署共同帳戶（既有部署增量加上：npm run deploy -- --shared-account）
  if (sharedOnly) {
    const d = existsSync(IN_FILE) ? JSON.parse(readFileSync(IN_FILE, "utf8")) : { chainId, deployed: false };
    if (d.chainId !== chainId) throw new Error("既有部署檔不在這條鏈上");
    const sa = await deploySharedAccount();
    saveDeployment({ ...d, ...sa });
    console.log(`完成 ✓ 共同帳戶實作 ${sa.sharedAccountImpl}、工廠 ${sa.sharedAccountFactory} 已寫入 ${path.relative(ROOT, OUT_FILE)}`);
    return;
  }

  if (cafecaAnchorOnly) {
    // Info: (20261207 - Luphia) 通用存證合約不依賴其他合約：BorgChain 上可以先單獨部署
    const d = existsSync(IN_FILE) ? JSON.parse(readFileSync(IN_FILE, "utf8")) : { chainId, deployed: false };
    if (d.chainId !== chainId) throw new Error("既有部署檔不在這條鏈上");
    // Info: (20261214 - Luphia) 鏈重置後部署檔裡的舊位址沒有合約：視為沒有部署過
    if (d.cafecaAnchor && ((await pub.getCode({ address: d.cafecaAnchor })) ?? "0x") === "0x") delete d.cafecaAnchor;
    if (d.cafecaAnchor && !process.argv.includes("--force")) throw new Error(`已經部署過 CafecaAnchor（${d.cafecaAnchor}）；要重新部署請加 --force`);
    const operatorAddress = setting("ANCHOR_OPERATOR_ADDRESS");
    if (production && !operatorAddress) throw new Error("正式存證部署需提供 ANCHOR_OPERATOR_ADDRESS");
    const operator = operatorAddress ? getAddress(operatorAddress) : privateKeyToAccount(env.ANCHOR_PRIVATE_KEY as Hex).address;
    if (operator === zeroAddress || operator === deployer.address) throw new Error("存證操作者與部署者須獨立");
    const cafecaAnchor = await deploy("CafecaAnchor", [deployer.address, operator]);
    saveDeployment({ ...d, cafecaAnchor });
    console.log(`完成 ✓ CafecaAnchor ${cafecaAnchor}（operator ${operator}）已寫入 ${path.relative(ROOT, OUT_FILE)}`);
    // Info: (20261224 - Luphia) 正式存證操作費由營運端獨立核撥，部署者只負責合約交易。
    if (production) return;
    const opBal = await pub.getBalance({ address: operator });
    const fund = parseEther(env.ANCHOR_INITIAL_FUND ?? "0.05");
    if (opBal < fund / 5n) {
      const h = await wallet.sendTransaction({ to: operator, value: fund - opBal, ...(await feeOpts()) } as never);
      await pub.waitForTransactionReceipt({ hash: h, timeout: 180_000 });
      console.log(`已由部署錢包轉入 ${formatEther(fund - opBal)} ${NETWORK.native.symbol} 給 operator ${operator}`);
    }
    return;
  }

  if (anchorOnly) {
    const d = await existingIdentityDeployment();
    if (d.auditAnchor && !process.argv.includes("--force")) throw new Error(`已經部署過 AuditAnchor（${d.auditAnchor}）；要重新部署請加 --force`);
    const auditAnchor = await deploy("AuditAnchor", [deployer.address]);
    saveDeployment({ ...d, auditAnchor });
    console.log(`完成 ✓ 已寫入 ${path.relative(ROOT, OUT_FILE)}，請在管理後台更新合約地址`);
    return;
  }

  /**
   * Info: (20261211 - Luphia)
   * ───────── ERC-7739 世代（docs/erc7739-deploy.md）：npm run deploy -- --erc7739 ─────────
   * 不動既有合約與身分地址：部署 Erc7739Hasher、KeyringValidator2、RecoveryValidator（第二代）與第三版工廠。
   * 建構子參數一律從鏈上的第一代合約讀取（卡片發行者登記、額度管理者、通道合約、預設額度都與第一代相同）。
   */
  if (process.argv.includes("--erc7739")) {
    const d = await existingIdentityDeployment();
    if (d.keyring2 && d.recovery2 && d.factory3 && !process.argv.includes("--force")) {
      // Info: (20261211 - Luphia) 已部署（可能是上次中斷前完成的）：只更新部署檔並印出設定
      saveDeployment(d);
      console.log(`ERC-7739 世代已部署：keyring2 ${d.keyring2}、recovery2 ${d.recovery2}、factory3 ${d.factory3}（要重新部署請加 --force）`);
      return;
    }
    const kAbi = artifact("KeyringValidator").abi;
    const rAbi = artifact("RecoveryValidator").abi;
    const fAbi = artifact("IdentityAccountFactory").abi;
    const rd = (address: Address, abi: Abi, functionName: string) => pub.readContract({ address, abi, functionName } as never) as Promise<never>;
    const [channelManager, channelControl, deviceDirectory, cardIssuerRegistry, limitAdmin] = await Promise.all(
      ["channelManager", "channelControl", "deviceDirectory", "cardIssuerRegistry", "limitAdmin"].map((f) => rd(d.keyring, kAbi, f)),
    );
    const authority = await rd(d.recovery, rAbi, "authority");
    const [accountImpl, defaultToken, defaultPerTx, defaultDaily, nativePerTx, nativeDaily] = await Promise.all(
      ["accountImpl", "defaultToken", "defaultPerTx", "defaultDaily", "nativePerTx", "nativeDaily"].map((f) => rd(d.factory, fAbi, f)),
    );
    console.log(`第一代：keyring ${d.keyring}、recovery ${d.recovery}、factory ${d.factory}`);
    console.log(`沿用：limitAdmin ${limitAdmin}、cardIssuerRegistry ${cardIssuerRegistry}、guardian authority ${authority}`);
    await ensureDeployerFunds(["Erc7739Hasher", "KeyringValidator2", "RecoveryValidator", "IdentityAccountFactory"]);
    const erc7739Hasher = await deploy("Erc7739Hasher");
    // Info: (20261211 - Luphia) KeyringValidator2 與 RecoveryValidator（第二代）互相以 immutable 綁定：先預測 recovery2 的地址
    const n = await pub.getTransactionCount({ address: deployer.address });
    const pRecovery2 = C3 ? await predicted("RecoveryValidator2") : getContractAddress({ from: deployer.address, nonce: BigInt(n + 1) });
    const keyring2 = await deploy(
      "KeyringValidator2",
      [pRecovery2, channelManager, channelControl, deviceDirectory, cardIssuerRegistry, limitAdmin, d.keyring, erc7739Hasher],
      "KeyringValidator2",
    );
    const recovery2 = await deploy("RecoveryValidator", [keyring2, authority], "RecoveryValidator2");
    if (getAddress(recovery2) !== getAddress(pRecovery2)) throw new Error(`RecoveryValidator2 地址與預測不符（${recovery2} ≠ ${pRecovery2}），請改用確定性部署或重新執行`);
    const factory3 = await deploy(
      "IdentityAccountFactory",
      [accountImpl, keyring2, recovery2, defaultToken, defaultPerTx, defaultDaily, nativePerTx, nativeDaily],
      "IdentityAccountFactory3",
    );
    saveDeployment({ ...d, erc7739Hasher, keyring2, recovery2, factory3 });
    console.log(`完成 ✓ keyring2 ${keyring2}、recovery2 ${recovery2}、factory3 ${factory3}`);
    console.log("請在 /admin/contracts 匯入並套用設定。之後新建立的身分使用第三版工廠，既有身分在「安全」頁升級。");
    return;
  }

  const signerCls = setting("KYC_SIGNER_CLASS") === "PRODUCTION" ? 2 : 1;
  const pmSigner = role("PAYMASTER_SIGNER");
  const roles = [role("KYC_SIGNER"), role("CARD_ISSUER"), role("GUARDIAN_ROOT")] as const;
  const target = setting("ATTESTATION_GOVERNANCE");
  const gov = target ? getAddress(target) : deployer.address;
  if (new Set([zeroAddress, deployer.address, pmSigner, ...roles]).size !== 6 || [zeroAddress, pmSigner, ...roles].includes(gov))
    throw new Error("部署、代付、KYC、發卡與復原地址必須有效且相互獨立");
  if (production) {
    if (!target || !(await hasCode(gov)) || signerCls !== 2)
      throw new Error("正式部署須指定 ATTESTATION_GOVERNANCE 多簽及正式簽發者等級");
    const abi = artifact("CafecaMultisig").abi;
    const threshold = await pub.readContract({ address: gov, abi, functionName: "threshold" }) as bigint;
    const owners = await pub.readContract({ address: gov, abi, functionName: "owners" }) as Address[];
    if (threshold < 2n || threshold > BigInt(owners.length) ||
      owners.some((owner) => [deployer.address, pmSigner, ...roles].includes(getAddress(owner))))
      throw new Error("治理至少需要兩個獨立簽署人，不可兼任服務角色");
  }

  // Info: (20261224 - Luphia) 重新執行完整部署不得重設使用中的代付額度、重複存款或質押。
  if (C3 && await hasCode(await predicted("CafecaPaymaster")))
    throw new Error("本部署已有代付合約，已停止完整部署。請核對現有部署、存款與質押後使用指定的增量流程。");
  const startBlock = Number(await pub.getBlockNumber());
  console.log("部署合約…");
  const entryPoint = await deploy("EntryPoint");
  const accountImpl = await deploy("CafecaAccount", [entryPoint]);
  const attestation = await deploy("RotatingAttestationRegistry", [gov, roles, signerCls]);
  const identityRegistry = await registryOf(attestation);
  const auth = { address: attestation, abi: artifact("RotatingAttestationRegistry").abi };
  if (getAddress(await pub.readContract({ ...auth, functionName: "governance" }) as Address) !== gov ||
    Number(await pub.readContract({ ...auth, functionName: "issuerClass" })) !== signerCls)
    throw new Error("已部署治理或簽發者等級與設定不符");
  for (const [i, expected] of roles.entries()) {
    if (getAddress(await pub.readContract({ ...auth, functionName: "authorities", args: [i] }) as Address) !== expected)
      throw new Error("已部署授權地址與設定不符");
  }
  const deviceDirectory = await deploy("DeviceDirectory");

  // Info: (20261207 - Luphia) KeyringValidator 與 RecoveryValidator、通道合約互相引用：先預測地址再部署
  const n = await pub.getTransactionCount({ address: deployer.address, blockTag: "pending" });
  const predict = (k: number) => getContractAddress({ from: deployer.address, nonce: BigInt(n + k) });
  const [pKeyring, pRecovery, pCv, pCm] = C3
    ? await Promise.all(["KeyringValidator", "RecoveryValidator", "ChannelValidator", "ChannelManager"].map(predicted))
    : [predict(0), predict(1), predict(2), predict(3)];
  // Info: (20260929 - Luphia) limitAdmin：交易額度只能由管理者調整（測試網＝部署者／營運錢包；正式環境改為多簽）
  const keyring = await deploy("KeyringValidator", [pRecovery, pCm, pCv, deviceDirectory, attestation, deployer.address]);
  const recovery = await deploy("RecoveryValidator", [keyring, attestation]);
  const channelValidator = await deploy("ChannelValidator");
  const channelManager = await deploy("ChannelManager", [accountImpl, channelValidator]);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (!same(keyring, pKeyring) || !same(recovery, pRecovery) || !same(channelValidator, pCv) || !same(channelManager, pCm)) {
    throw new Error("預測地址不符，請重新部署");
  }
  // Info: (20261214 - Luphia) 工廠與法人帳戶的預設額度以 BOLT 計價（boltLimits）
  const factory = await deploy("IdentityAccountFactory", [accountImpl, keyring, recovery, ...boltLimits(env)]);

  console.log("設定權限與 paymaster…");
  const paymaster = await deployPaymaster(entryPoint, identityRegistry, channelManager);
  const { memberValidator, entityFactory } = await deployEntity(accountImpl, identityRegistry);
  const auditAnchor = await deploy("AuditAnchor", [deployer.address]);
  const { sharedAccountImpl, sharedAccountFactory } = await deploySharedAccount();

  // Info: (20261207 - Luphia) 完整部署不覆蓋已獨立部署的通用存證合約（CafecaAnchor）與多簽
  const prev = existsSync(IN_FILE) ? (JSON.parse(readFileSync(IN_FILE, "utf8")) as Record<string, unknown>) : {};
  // Info: (20261214 - Luphia) 同一條鏈才沿用：chainId 相同、創世區塊相同（舊部署檔沒有記錄時改為確認合約還在），鏈重置後一律不沿用
  const alive = async (a: unknown) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a) && ((await pub.getCode({ address: a as Address })) ?? "0x") !== "0x";
  const sameChain = prev.chainId === chainId && (prev.genesisHash ? String(prev.genesisHash).toLowerCase() === GENESIS?.toLowerCase() : true);
  const keep = sameChain
    ? { cafecaAnchor: (await alive(prev.cafecaAnchor)) ? prev.cafecaAnchor : undefined, multisig: (await alive(prev.multisig)) ? prev.multisig : undefined }
    : {};
  const out = {
    ...Object.fromEntries(Object.entries(keep).filter(([, v]) => v)),
    ...(await hasCode(gov) ? { multisig: gov } : {}),
    chainId,
    deployed: true,
    entryPoint,
    accountImpl,
    factory,
    keyring,
    recovery,
    channelValidator,
    channelManager,
    attestation,
    identityRegistry,
    deviceDirectory,
    memberValidator,
    entityFactory,
    auditAnchor,
    paymaster,
    sharedAccountImpl,
    sharedAccountFactory,
    startBlock,
  };
  saveDeployment(out);
  console.log(`完成 ✓ 已寫入 ${path.relative(ROOT, OUT_FILE)}`);
  console.log(`剩餘 ${formatEther(await pub.getBalance({ address: deployer.address }))} ${NETWORK.native.symbol}`);
}

function hexBytes(v: bigint): number[] {
  return Array.from(Buffer.from(v.toString(16).padStart(64, "0"), "hex"));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
