/**
 * Info: (20261222 - Luphia) 既有正式資格的同級簽發者換鑰。prepare 只預備 KYC 簽章者。
 * plan 盤點事件與核准證據，execute 檢查完整性後按戶接續。原型升級及舊鏈缺口須另案查核。
 * 不重寫 v1 無序號的歷史證明，不輪替識別 HMAC、調閱金鑰或其他用途的後端。
 * 使用多簽時產生指定交易資料，受領並確認後可再執行。執行窗口須暫停其他簽發與管理作業。
 */
import { existsSync, readFileSync, writeFileSync } from "fs";
import { deploymentFile, ENV_FILE, NETWORK } from "./network.mjs";

const [cmd, ...flags] = process.argv.slice(2);

function loadEnv() {
  if (!existsSync(ENV_FILE)) return;
  for (const l of readFileSync(ENV_FILE, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
  const p = deploymentFile();
  if (p && !process.env.CAFECA_DEPLOYMENT) process.env.CAFECA_DEPLOYMENT = JSON.stringify(JSON.parse(readFileSync(p, "utf8")));
  if (!process.env.NEXT_PUBLIC_CAFECA_NETWORK) process.env.NEXT_PUBLIC_CAFECA_NETWORK = JSON.stringify(NETWORK);
}

function setEnvLines(changes: Record<string, string | null>) {
  const lines = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8").split("\n") : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    const k = /^([A-Z0-9_]+)=/.exec(l)?.[1];
    if (k && k in changes) {
      if (seen.has(k)) continue;
      seen.add(k);
      if (changes[k] !== null) out.push(`${k}=${changes[k]}`);
    } else out.push(l);
  }
  for (const [k, v] of Object.entries(changes)) if (!seen.has(k) && v !== null) out.push(`${k}=${v}`);
  writeFileSync(ENV_FILE, out.join("\n").replace(/\n*$/, "\n"), { mode: 0o600 });
}

loadEnv();
const { generatePrivateKey } = await import("viem/accounts");

if (cmd === "prepare") {
  const backend = process.env.KEY_BACKEND_NEXT ?? process.env.KEY_BACKEND ?? "local";
  const add: Record<string, string> = {};
  if (backend === "pkcs11") {
    const { pkcs11Generate } = await import("../src/server/keys-pkcs11");
    const label = process.env.PKCS11_NEXT_KYC_SIGNER_LABEL ?? "cafeca-kyc-" + Date.now();
    await pkcs11Generate("secp256k1", label);
    if (!process.env.PKCS11_NEXT_KYC_SIGNER_LABEL) add.PKCS11_NEXT_KYC_SIGNER_LABEL = label;
  } else if (backend === "local" && process.env.CAFECA_MODE !== "production") {
    if (!process.env.NEXT_KYC_SIGNER_KEY) add.NEXT_KYC_SIGNER_KEY = generatePrivateKey();
  } else throw new Error("請先配置正式簽發者後端");
  if (Object.keys(add).length) setEnvLines(add);
  Object.assign(process.env, add);
  const { kycSigner } = await import("../src/server/keys");
  console.log("下一把 KYC 簽章者：", await kycSigner("next").address());
  console.log(Object.keys(add).length ? `已寫入 .env.local：${Object.keys(add).join("、")}` : "下一把金鑰已設定，未變更");
  process.exit(0);
}

if (cmd !== "plan" && cmd !== "execute") {
  console.log("用法：npm run cutover -- prepare | plan | execute [--skip-gate]");
  process.exit(1);
}

await (await import("../src/server/contract-settings")).loadContractSettings();
const { DEPLOYMENT } = await import("../src/lib/config");
const { attestationRegistryAbi, identityRegistryAbi } = await import("../src/lib/contracts/abis");
const { operatorTx, operatorWallet, publicClient } = await import("../src/server/chain");
const { kycSigner } = await import("../src/server/keys");
const { localHandoff, planHandoff, readKycRow, recoveryPending, reissueArgs } = await import("../src/server/migration/kyc-handoff");
const { read } = await import("../src/server/store");
const { writeAudit } = await import("../src/server/audit");
const { launchGateProblems } = await import("../src/server/mode");
const { encodeFunctionData } = await import("viem");
type Address = `0x${string}`;

const reg = DEPLOYMENT.identityRegistry as Address | undefined;
if (!reg) throw new Error("IdentityRegistry v2 尚未部署");
const v1 = DEPLOYMENT.attestation as Address;
const cur = kycSigner("current");
const next = kycSigner("next");
const [oldAddr, newAddr] = [await cur.address(), await next.address()];
if (oldAddr.toLowerCase() === newAddr.toLowerCase()) throw new Error("新舊簽章者相同；請先執行 prepare");
const snapshot = async () => planHandoff(await read(), oldAddr, newAddr);
const plan = await snapshot();
console.log(JSON.stringify(plan.summary));
if (cmd === "plan") process.exit(Object.keys(plan.summary.blocked).length ? 2 : 0);
if (Object.keys(plan.summary.blocked).length) throw new Error("盤點未通過");
const backend = process.env.KEY_BACKEND ?? "local";
if ((process.env.KEY_BACKEND_NEXT ?? backend) !== backend) throw new Error("更換全站後端會影響其他用途的金鑰，須分開移交");
const slot = backend === "local" ? "KYC_SIGNER_KEY" : "PKCS11_KYC_SIGNER_LABEL";
const staged = backend === "local" ? "NEXT_KYC_SIGNER_KEY" : "PKCS11_NEXT_KYC_SIGNER_LABEL";
const before = readFileSync(ENV_FILE, "utf8");
const value = before.match(new RegExp("^" + staged + "=(.*)$", "m"))?.[1]?.trim();
if (!value || process.env[staged] !== value || !/^[a-zA-Z0-9_:.-]+$/.test(value)) throw new Error("下一把簽章者設定未就緒");
const operator = operatorWallet().account!.address;
const who = "cutover:" + operator;
if (flags.includes("--skip-gate")) {
  if (!localHandoff()) throw new Error("--skip-gate 只允許本機 RPC 演練");
  console.log("\n⚠ 略過上線閘門（本機演練）");
} else {
  const p = launchGateProblems();
  if (p.length) throw new Error("上線閘門未通過：\n  - " + p.join("\n  - "));
  const { pkcs11Extractable } = await import("../src/server/keys-pkcs11");
  if (backend !== "pkcs11" || await pkcs11Extractable("ec", value)) throw new Error("新金鑰必須在 HSM 且不可匯出");
}
const cls = async (address: Address) => publicClient.readContract({ address: reg, abi: identityRegistryAbi, functionName: "signerClass", args: [address] });
const legacy = async (address: Address) => publicClient.readContract({ address: v1, abi: attestationRegistryAbi, functionName: "isKycSigner", args: [address] });
if (await cls(newAddr) === 1) throw new Error("不得將原型金鑰升為正式簽發者");
await writeAudit({ who, action: "signer.cutover.start", old: oldAddr, next: newAddr, reattest: plan.todo.length });

async function governed(address: Address, abi: readonly unknown[], functionName: string, args: unknown[], label: string) {
  const gov = (await publicClient.readContract({ address, abi: abi as never, functionName: "governance" })) as Address;
  if (gov.toLowerCase() !== operator.toLowerCase()) {
    const data = encodeFunctionData({ abi: abi as never, functionName, args } as never);
    console.log(`\n${label}：治理權在 ${gov}（多簽）。請建立提案、由成員簽署並執行後，再重跑 execute：\n  npm run multisig -- propose --to ${address} --data ${data} --note "${label}"`);
    process.exit(2);
  }
  const rc = await operatorTx({ address, abi, functionName, args } as never);
  console.log(`✓ ${label} ${rc.transactionHash}`);
  await writeAudit({ who, action: "signer.cutover.tx", step: label, tx: rc.transactionHash });
}

// Info: (20260930 - Luphia) 2) 登記新簽章者
if (Number(await publicClient.readContract({ address: reg, abi: identityRegistryAbi, functionName: "signerClass", args: [newAddr] })) !== 2)
  await governed(reg, identityRegistryAbi, "setSigner", [newAddr, 2], "v2 登記新簽章者（PRODUCTION）");
if (!(await publicClient.readContract({ address: v1, abi: attestationRegistryAbi, functionName: "isKycSigner", args: [newAddr] })))
  await governed(v1, attestationRegistryAbi, "setKycSigner", [newAddr, true], "v1 登記新簽章者");

// Info: (20261222 - Luphia) 簽署盤點時的完整欄位及預定序號，拒絕改用簽章後的較新序號。
for (const item of plan.todo) {
  const latest = await readKycRow(reg, item.account);
  if (await recoveryPending(item.account) || await cls(newAddr) !== 2) throw new Error("資格或簽發者狀態已變更");
  const args = reissueArgs(item, latest, Math.floor(Date.now() / 1000));
  const digest = await publicClient.readContract({ address: reg, abi: identityRegistryAbi, functionName: "attestDigest", args });
  const sig = await next.signDigest(digest);
  const rc = await operatorTx({ address: reg, abi: identityRegistryAbi, functionName: "attest", args: [...args, sig] } as never);
  const after = await readKycRow(reg, item.account);
  if (after[7] !== args[6] || after[8].toLowerCase() !== newAddr.toLowerCase() || after[9] !== 2 ||
    ![0, 1, 2, 3, 4, 6, 10].every((idx) => after[idx] === latest[idx])) throw new Error("重簽結果已變更");
  await writeAudit({ who, action: "signer.cutover.reattest", account: item.account, nonce: String(after[7]), tx: rc.transactionHash });
}

// Info: (20261222 - Luphia) 退役前後都要重新查鏈。曾有其他異動時，停止並重新盤點。
async function verify() {
  const fresh = await snapshot();
  const outstanding = new Map(fresh.done.map((r) => [r.account, r.row]));
  if (fresh.todo.length || Object.keys(fresh.summary.blocked).length || await cls(newAddr) !== 2 || !await legacy(newAddr)) {
    throw new Error("新簽發者尚未完成接續");
  }
  for (const item of [...plan.todo, ...plan.done]) {
    const r = outstanding.get(item.account);
    const offset = item.row[8].toLowerCase() === oldAddr.toLowerCase() ? 1n : 0n;
    if (!r || item.row[7] + offset !== r[7] || ![0, 1, 2, 3, 4, 6, 10].every((i) => r[i] === item.row[i])) {
      throw new Error("盤點後資格異動，請停止並重新查核");
    }
  }
  if (readFileSync(ENV_FILE, "utf8") !== before) throw new Error("部署設定已變更");
}
await verify();
if (await cls(oldAddr)) await governed(reg, identityRegistryAbi, "setSigner", [oldAddr, 0], "v2 移除舊簽章者");
if (await legacy(oldAddr)) await governed(v1, attestationRegistryAbi, "setKycSigner", [oldAddr, false], "v1 移除舊簽章者");
await verify();
if (await cls(oldAddr) || await legacy(oldAddr)) throw new Error("舊簽章者仍有權限");
const backup = ".env.cutover-" + Date.now() + ".local";
writeFileSync(backup, before, { flag: "wx", mode: 0o600, flush: true });
setEnvLines({ [slot]: value, [staged]: null, RETIRED_KYC_SIGNER: oldAddr });
await writeAudit({ who, action: "signer.cutover.done", old: oldAddr, next: newAddr, pairwiseRotated: false });
console.log("KYC 簽發者已接續，識別碼金鑰保持不變。請依維護流程重啟服務並保護備份 " + backup);
process.exit(0);
