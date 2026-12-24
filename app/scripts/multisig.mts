/**
 * Info: (20261224 - Luphia) 治理提案只包括公開資料與簽章。核對指定鏈的創世區塊、合約、成員與交易序號後簽署。
 * 實名治理只經 RotatingAttestationRegistry 提名及受領。存證與額度管理另以 operations 明確處理。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  createPublicClient, createWalletClient, defineChain, encodeAbiParameters, encodeFunctionData, getAddress,
  getContractAddress, http, isAddress, isAddressEqual, isHex, keccak256, parseAbiParameters, stringToHex, zeroAddress,
  type Abi, type Address, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { CAFECA_ENV, DEPLOYMENT_FILE as DEP_FILE, ENV_FILE, NETWORK } from "./network.mjs";

const [cmd, ...rest] = process.argv.slice(2);
if (!["deploy", "propose", "handover", "operations", "sign", "execute", "status"].includes(cmd))
  throw new Error("用法 npm run multisig -- deploy | handover | operations | propose | sign <檔案> | execute <檔案> | status");
const flag = (k: string) => {
  const i = rest.indexOf(`--${k}`);
  if (i < 0) return;
  if (!rest[i + 1] || rest[i + 1].startsWith("--") || rest.lastIndexOf(rest[i]) !== i) throw new Error(`參數錯誤 --${k}`);
  return rest[i + 1];
};
function address(input?: string): Address {
  if (!input || !isAddress(input) || input === zeroAddress) throw new Error("缺少有效的非零地址");
  return getAddress(input);
}
const env: Record<string, string> = {};
if (existsSync(ENV_FILE))
  for (const l of readFileSync(ENV_FILE, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m) env[m[1]] = m[2];
  }
Object.assign(env, Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>);

if (!existsSync(DEP_FILE) && cmd !== "deploy") throw new Error("缺少本環境的部署檔");
const dep = existsSync(DEP_FILE) ? JSON.parse(readFileSync(DEP_FILE, "utf8")) : { chainId: NETWORK.chainId, deployed: false };
const art = (n: string) => JSON.parse(readFileSync(path.join("scripts", "artifacts", `${n}.json`), "utf8")) as { abi: Abi; bytecode: Hex };
const MS = art("CafecaMultisig").abi, RA = art("RotatingAttestationRegistry").abi;
const rpc = env.CAFECA_RPC_URL || env.RPC_URL || NETWORK.rpc;
const chain = defineChain({ id: NETWORK.chainId, name: NETWORK.name, nativeCurrency: NETWORK.native, rpcUrls: { default: { http: [rpc] } } });
const transport = http(rpc, { fetchOptions: { redirect: "error" } });
const pub = createPublicClient({ chain, transport, cacheTime: 0 });
const operator = () => createWalletClient({ chain, account: privateKeyToAccount(env.DEPLOYER_PRIVATE_KEY as Hex), transport });
const local = NETWORK.chainId === 31337 && CAFECA_ENV === "development" && env.CAFECA_MODE !== "production" &&
  /^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(rpc);
const genesis = (await pub.getBlock({ blockNumber: 0n })).hash;
if (dep.chainId !== NETWORK.chainId || await pub.getChainId() !== dep.chainId || !genesis ||
    (existsSync(DEP_FILE) && genesis !== dep.genesisHash)) throw new Error("部署檔、網路或創世區塊不符");
dep.genesisHash = genesis;
const same = isAddressEqual;
const read = (address: Address, abi: Abi, functionName: string, args: unknown[] = []) =>
  pub.readContract({ address, abi, functionName, args });
const controller = async () => {
  const a = address(dep.attestation), r = address(dep.identityRegistry);
  if (!same(getContractAddress({ from: a, nonce: 1n }), r) ||
      !same(await read(a, RA, "identityRegistry") as Address, r) ||
      !same(await read(r, art("IdentityRegistry").abi, "governance") as Address, a))
    throw new Error("請核對治理與資格合約的雙向連結");
  return address(await read(a, RA, "governance") as Address);
};

async function council(multisig: Address) {
  const [owners, threshold, nonce] = await Promise.all(["owners", "threshold", "nonce"].map(f =>
    read(multisig, MS, f))) as [Address[], bigint, bigint];
  if (threshold < 2n || threshold > BigInt(owners.length) || new Set(owners.map(address)).size !== owners.length)
    throw new Error("成員或治理門檻錯誤");
  return { owners, threshold, nonce };
}
const specified = () => address(flag("multisig") ?? dep.multisig);
type Proposal = {
  chainId: number; genesis: Hex; multisig: Address; to: Address; value: string; data: Hex; nonce: string; txHash: Hex;
  note: string; createdAt: string; sigs: { signer: Address; sig: Hex }[];
};

async function send(address: Address, abi: Abi, functionName: string, args: unknown[]) {
  const w = operator();
  const hash = await w.writeContract({ address, abi, functionName, args } as never);
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`交易失敗 ${hash}`);
  console.log(`✓ ${functionName} ${hash}`);
  return rc;
}

// Info: (20261224 - Luphia) 提案檔中的說明只供辨識。獨立重算多簽交易並與鏈上結果比對，治理指令另向指定合約模擬。
async function verify(p: Proposal, expected: Address, offset = 0n) {
  if (p.chainId !== NETWORK.chainId || p.genesis !== genesis || !same(address(p.multisig), expected) ||
      !isHex(p.data) || p.data.length % 2 || !/^\d+$/.test(p.value) || !Array.isArray(p.sigs)) throw new Error("提案與預期的網路、多簽或資料格式不符");
  const { owners, threshold, nonce } = await council(expected);
  const n = nonce + offset;
  if (n.toString() !== p.nonce) throw new Error("多簽序號不符，請依序執行或重新提案");
  const to = address(p.to), value = BigInt(p.value);
  const domain = keccak256(stringToHex("CAFECA_MULTISIG_V1"));
  const digest = keccak256(encodeAbiParameters(parseAbiParameters("bytes32, uint256, address, address, uint256, bytes32, uint256"),
    [domain, BigInt(p.chainId), expected, to, value, keccak256(p.data), n]));
  if (digest !== p.txHash || digest !== await read(expected, MS, "txHash", [to, value, p.data, n]))
    throw new Error("待簽交易與提案雜湊不符");
  if (dep.identityRegistry && same(to, dep.identityRegistry)) throw new Error("資格登錄的治理必須經過上層治理合約");
  if (dep.attestation && same(to, dep.attestation)) {
    const gov = await controller();
    const [pending] = await read(to, RA, "pending") as [Address, number, Hex];
    if (value !== 0n || (!same(expected, gov) && !same(expected, pending))) throw new Error("治理權與提案不符");
    await pub.call({ account: expected, to, data: p.data });
  }
  return { threshold, owners };
}

async function propose(multisig: Address, to: Address, data: Hex, value = 0n, note = "", out?: string, offset = 0n) {
  const nonce = (await council(multisig)).nonce + offset;
  const txHash = await read(multisig, MS, "txHash", [to, value, data, nonce]) as Hex;
  const p: Proposal = { chainId: dep.chainId, genesis, multisig, to, data, value: value.toString(), nonce: nonce.toString(),
    txHash, note, createdAt: new Date().toISOString(), sigs: [] };
  await verify(p, multisig, offset);
  const file = out ?? path.join("data", "multisig", `proposal-${nonce}-${Date.now()}.json`);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(p, null, 2) + "\n", { flag: "wx", mode: 0o600, flush: true });
  console.log(`提案 #${nonce}  ${note || to}\n  多簽 ${multisig}\n  檔案 ${file}\n  待簽 ${txHash}`);
}

if (cmd === "deploy") {
  const owners = (flag("owners") ?? "").split(",").map(s => address(s.trim()));
  const threshold = BigInt(flag("threshold") ?? "0");
  if (owners.length < 2 || new Set(owners).size !== owners.length || threshold < 2n || threshold > BigInt(owners.length))
    throw new Error("需要至少兩位獨立成員及至少兩人門檻");
  if (dep.multisig && !rest.includes("--candidate")) throw new Error("已有多簽，另建候選多簽請使用 --candidate");
  const w = operator();
  if (owners.includes(w.account.address)) throw new Error("代送者不得兼任多簽成員");
  const a = art("CafecaMultisig");
  const hash = await w.deployContract({ abi: a.abi, bytecode: a.bytecode, args: [owners, threshold] });
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (!rc.contractAddress || rc.status !== "success") throw new Error("部署失敗");
  const multisig = getAddress(rc.contractAddress);
  await council(multisig);
  if (!rest.includes("--candidate"))
    writeFileSync(DEP_FILE, JSON.stringify({ ...dep, multisig }, null, 2) + "\n", { mode: 0o600, flush: true });
  console.log(`CafecaMultisig ${multisig}（${threshold}-of-${owners.length}）`);
} else if (cmd === "handover") {
  const gov = await controller();
  const receiver = address(flag("receiver") ?? dep.multisig);
  const roles = ["kyc", "card", "guardian"].map(k => address(flag(k)));
  const { owners } = await council(receiver);
  if (new Set([receiver, gov, ...owners, ...roles]).size !== owners.length + 5) throw new Error("治理者與各項角色須獨立");
  const commitment = keccak256(encodeAbiParameters(parseAbiParameters("address[3]"), [roles as [Address, Address, Address]]));
  const pending = async () => read(dep.attestation, RA, "pending") as Promise<[Address, number, Hex]>;
  let [candidate, deadline, hash] = await pending();
  if (candidate === zeroAddress) {
    const until = Number((await pub.getBlock()).timestamp) + 86400;
    const args = [receiver, roles, until];
    if (!local || !rest.includes("--local-nominate")) {
      await propose(gov, dep.attestation, encodeFunctionData({ abi: RA, functionName: "nominate", args }), 0n,
        "提名實名治理與三項新角色", flag("out"));
      console.log("請由現任多簽完成提名，再以相同角色重跑 handover 產生受領提案");
      process.exit(0);
    }
    if (!same(operator().account.address, gov)) throw new Error("本機部署者並非治理者");
    await send(dep.attestation, RA, "nominate", args);
    [candidate, deadline, hash] = await pending();
  }
  if (!same(candidate, receiver) || hash !== commitment || BigInt(deadline) <= (await pub.getBlock()).timestamp)
    throw new Error("提案與指定接收方、三項新角色或受領期限不符");
  const id = await read(dep.attestation, RA, "proposalId");
  await propose(receiver, dep.attestation, encodeFunctionData({ abi: RA, functionName: "accept", args: [id, roles] }),
    0n, "受領實名治理與三項新角色", flag("out"));
} else if (cmd === "operations") {
  const target = specified();
  if (!same(await controller(), target)) throw new Error("請先完成治理受領");
  await council(target);
  const me = operator().account.address;
  let offset = 0n;
  if (!rest.includes("--audit") && !rest.includes("--limits")) throw new Error("請明確指定 --audit 或 --limits");
  if (rest.includes("--audit") && dep.auditAnchor) {
    const a = art("AuditAnchor").abi;
    const owner = await read(dep.auditAnchor, a, "owner") as Address;
    if (same(owner, me)) await send(dep.auditAnchor, a, "transferOwner", [target]);
    else if (!same(owner, target)) throw new Error("需另由目前的稽核管理者核准");
  }
  if (rest.includes("--limits")) {
    for (const [name, addr] of [["KeyringValidator", dep.keyring], ["KeyringValidator2", dep.keyring2],
      ["MemberValidator", dep.memberValidator]] as const) {
      if (!addr) continue;
      const a = art(name).abi;
      const current = await read(addr, a, "limitAdmin") as Address;
      if (same(current, target)) continue;
      if (!same(current, me)) throw new Error(`${name} 需由目前的額度管理者核准`);
      await send(addr, a, "transferLimitAdmin", [target]);
      await propose(target, addr, encodeFunctionData({ abi: a, functionName: "acceptLimitAdmin" }), 0n,
        `受領 ${name} 額度管理`, undefined, offset++);
    }
  }
} else if (cmd === "propose") {
  const data = flag("data");
  if (!isHex(data)) throw new Error("請指定有效的 --data");
  await propose(specified(), address(flag("to")), data, BigInt(flag("value") ?? "0"), flag("note"), flag("out"));
} else if (cmd === "sign" || cmd === "execute") {
  const file = rest[0], p = JSON.parse(readFileSync(file, "utf8")) as Proposal;
  const { owners, threshold } = await verify(p, specified());
  if (cmd === "sign") {
    const key = process.env.MULTISIG_SIGNER_KEY as Hex | undefined;
    if (!key) throw new Error("請在個人的簽署裝置提供 MULTISIG_SIGNER_KEY");
    const acct = privateKeyToAccount(key);
    if (!owners.includes(acct.address)) throw new Error("並非此多簽的成員");
    console.log(JSON.stringify({ to: p.to, data: p.data, value: p.value, nonce: p.nonce, digest: p.txHash }));
    const sig = await acct.signMessage({ message: { raw: p.txHash } });
    p.sigs = [...p.sigs.filter(s => !same(s.signer, acct.address)), { signer: acct.address, sig }];
    writeFileSync(file, JSON.stringify(p, null, 2) + "\n", { flush: true });
    console.log(`已簽署 ${p.sigs.length}／${threshold}`);
  } else {
    if (BigInt(p.sigs.length) < threshold) throw new Error("簽章未達門檻");
    const sigs = [...p.sigs].sort((a, b) => BigInt(a.signer) < BigInt(b.signer) ? -1 : 1).map(s => s.sig);
    const rc = await send(p.multisig, MS, "execute", [p.to, BigInt(p.value), p.data, sigs]);
    writeFileSync(file, JSON.stringify({ ...p, executedTx: rc.transactionHash }, null, 2) + "\n", { flush: true });
  }
} else {
  const gov = dep.attestation ? await controller() : undefined;
  const multisig = specified();
  const { owners, threshold, nonce } = await council(multisig);
  const [kyc, card, guardian] = gov ? await Promise.all([0, 1, 2].map(i =>
    read(dep.attestation, RA, "authorities", [i]))) : [];
  console.log(JSON.stringify({ multisig, owners, threshold: String(threshold), nonce: String(nonce), governance: gov,
    kyc, card, guardian,
    attestation: dep.attestation, identityRegistry: dep.identityRegistry, active: !!gov && same(gov, multisig) }));
}
