/**
 * Info: (20261224 - Luphia) KYC 簽發者換鑰。正式環境只產生多簽提案的內容，受領後再檢查鏈上狀態。
 * 舊的已簽資格保留期限與原始簽發者，未提供批次重簽或自動覆寫正式設定的途徑。
 */
import { closeSync, constants, existsSync, fstatSync, fsyncSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { encodeFunctionData, isAddressEqual, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { CAFECA_ENV, deploymentFile, ENV_FILE, NETWORK } from "./network.mjs";

const [cmd, ...flags] = process.argv.slice(2);
if (!["prepare", "plan", "execute"].includes(cmd) || flags.some(f => f !== "--skip-gate") || (flags.length && cmd !== "execute"))
  throw new Error("用法 npm run cutover -- prepare | plan | execute [--skip-gate]");

if (existsSync(ENV_FILE)) {
  for (const l of readFileSync(ENV_FILE, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
const p = deploymentFile();
if (p && !process.env.CAFECA_DEPLOYMENT) process.env.CAFECA_DEPLOYMENT = JSON.stringify(JSON.parse(readFileSync(p, "utf8")));
process.env.NEXT_PUBLIC_CAFECA_NETWORK = JSON.stringify(NETWORK);
if (CAFECA_ENV === "production") process.env.CAFECA_MODE = "production";

const { backendName, kycSigner } = await import("../src/server/keys");
const { localHandoff, planHandoff } = await import("../src/server/rotation/kyc-handoff");
const { rotatingAttestationRegistryAbi: abi, cafecaMultisigAbi } = await import("../src/lib/contracts/abis");
const { operatorTx, operatorWallet, publicClient } = await import("../src/server/chain");
const { launchGateProblems } = await import("../src/server/mode");
const { pkcs11Extractable, pkcs11Generate } = await import("../src/server/keys-pkcs11");
await (await import("../src/server/contract-settings")).loadContractSettings();

const local = localHandoff();
const backend = backendName();
if (backend !== backendName("next") || (backend !== "pkcs11" && !(local && backend === "local")))
  throw new Error("請使用同一 HSM 後端。檔案金鑰只允許本機演練");
const slot = backend === "local" ? "KYC_SIGNER_KEY" : "PKCS11_KYC_SIGNER_LABEL";
const staged = backend === "local" ? "NEXT_KYC_SIGNER_KEY" : "PKCS11_NEXT_KYC_SIGNER_LABEL";
const source = await kycSigner().address();

if (cmd === "prepare" && backend === "local" && !process.env[staged]) {
  const fd = openSync(ENV_FILE, constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) || st.uid !== process.getuid?.() ||
        /^\s*NEXT_KYC_SIGNER_KEY\s*=/m.test(readFileSync(fd, "utf8"))) throw new Error("測試金鑰檔須為自有的私有檔，且無預設的新金鑰");
    const key = generatePrivateKey();
    writeFileSync(fd, `\n${staged}=${key}\n`);
    fsyncSync(fd);
    process.env[staged] = key;
  } finally { closeSync(fd); }
}
const value = process.env[staged];
if (!value || !/^[a-zA-Z0-9_:.-]+$/.test(value) || process.env[slot] === value)
  throw new Error(`請以 ${staged} 指定獨立的簽發者`);
if (backend === "pkcs11") {
  if (cmd === "prepare") await pkcs11Generate("secp256k1", value);
  for (const label of [process.env[slot], value])
    if (!label || await pkcs11Extractable("ec", label)) throw new Error("HSM 簽發金鑰不可匯出");
}

const target = await kycSigner("next").address();
if (isAddressEqual(source, target)) throw new Error("兩把簽發金鑰相同");
if (cmd === "prepare") {
  console.log(JSON.stringify({ source, target }));
  process.exit(0);
}
const snapshot = () => planHandoff(source, target);
const plan = await snapshot();
console.log(JSON.stringify(plan));
if (cmd === "plan") process.exit(0);

if (flags.includes("--skip-gate")) {
  if (!local) throw new Error("--skip-gate 僅限本機測試鏈");
} else {
  const problems = launchGateProblems();
  if (problems.length || backend !== "pkcs11") throw new Error("上線檢查未通過\n" + problems.join("\n"));
}

if (plan.phase === "ready") {
  const args = [0, source, target] as const;
  const address = plan.address;
  const data: Hex = encodeFunctionData({ abi, functionName: "rotate", args });
  if (local && flags.includes("--skip-gate") && isAddressEqual(operatorWallet().account!.address, plan.governance)) {
    const rc = await operatorTx({ address, abi, functionName: "rotate", args });
    console.log("本機測試交易", rc.transactionHash);
  } else {
    const threshold = await publicClient.readContract({ address: plan.governance, abi: cafecaMultisigAbi, functionName: "threshold" });
    if (threshold < 2n) throw new Error("治理多簽門檻不足");
    console.log("請核對提案、完成多簽後，再次執行 execute 查驗結果");
    console.log(`npm run multisig -- propose --multisig ${plan.governance} --to ${address} --data ${data} --note KYC`);
    process.exit(2);
  }
}
const verified = await snapshot();
if (verified.phase !== "applied" || !isAddressEqual(verified.governance, plan.governance) ||
    (BigInt(verified.epoch) !== BigInt(plan.epoch) + (plan.phase === "ready" ? 1n : 0n))) throw new Error("鏈上授權已變更");
console.log(JSON.stringify(verified));
console.log(`簽發權已切換，原證據仍有效。請將 ${staged} 提升為 ${slot}、移除暫存設定，重啟並查驗。設定檔未自動改寫。`);
