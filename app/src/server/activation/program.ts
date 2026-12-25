import "server-only";
import { encodeAbiParameters, encodeDeployData, encodeFunctionData, getContractAddress, keccak256, parseAbi,
  parseAbiParameters, stringToHex, zeroAddress, type Abi, type Address, type Hex } from "viem";
import type { Deployment } from "@/lib/config";
import { address, amount, components, validateRoles, type Roles } from "./contract-policy";
import { creation } from "./creation";
import fingerprints from "./fingerprints.json";
import { exact, hashOf, requireCondition } from "./trust";

type CouncilCall = { target: Address; value: bigint; call: Hex; nonce: bigint; digest: Hex };
export type Step = { name: string; nonce: number; to?: Address; created?: Address; value: bigint; gas: bigint; data: Hex; council?: CouncilCall };
export type Program = {
  kind: "wallet" | "anchor" | "owner"; roles: Roles; nonce: number; maxFee: string; priority: string; maximum: string;
};
export const executeAbi = parseAbi(["function execute(address,uint256,bytes,bytes[]) returns (bytes)"]);
const setupAbi = parseAbi([
  "function deposit() payable", "function addStake(uint32) payable", "function setTier(uint8,uint128,uint32)",
  "function setAnchorer(address,bool)",
]);
export const protocol = "0x000000000000000000000000000000000000b046" as const;

// Info: (20261225 - Luphia) 由固定建構子與操作生成完整計畫。部署者從未取得治理權，需多簽的後續呼叫另綁多簽 nonce 和原始 calldata。
export function program(value: unknown, chainId: number) {
  exact(value, "kind roles nonce maxFee priority maximum");
  const p = value as Program;
  requireCondition(["wallet", "anchor", "owner"].includes(p.kind) && Number.isSafeInteger(p.nonce) && p.nonce >= 0 &&
    p.nonce < Number.MAX_SAFE_INTEGER - 64 && amount(p.maxFee, 96) && amount(p.priority, 96) && BigInt(p.priority) <= BigInt(p.maxFee) &&
    amount(p.maximum, 192), "PLAN_INVALID");
  const r = validateRoles(p.roles, p.kind === "wallet", p.kind !== "owner", []);
  const steps: Step[] = [];
  const next = (skip = 0) => getContractAddress({ from: r.deployer, nonce: BigInt(p.nonce + steps.length + skip) });
  const add = (step: Omit<Step, "nonce">) => steps.push({ nonce: p.nonce + steps.length, ...step });
  function deploy(name: keyof typeof creation, args: unknown[] = []) {
    const artifact = creation[name];
    const bytecode = artifact.bytecode as Hex;
    requireCondition(keccak256(bytecode) === fingerprints[name].creation, "UNTRUSTED_BUILD");
    const data = encodeDeployData({ bytecode, abi: artifact.abi as Abi, args });
    const created = next();
    const gas = BigInt(500_000 + Math.ceil(data.length / 2) * 285);
    add({ name, created, value: 0n, data, gas });
    return created;
  }
  let counter = 0n;
  let wallet: Partial<Deployment> = {};
  let ownerFactory: Address | undefined;
  if (p.kind === "owner") ownerFactory = deploy("CafecaBorgOwnerFactory", [protocol]);
  else {
    const multisig = deploy("CafecaMultisig", [r.members, BigInt(r.threshold)]);
    const cafecaAnchor = deploy("CafecaAnchor", [multisig, r.anchor]);
    wallet = { deployed: false, multisig, cafecaAnchor };
    function council(name: string, target: Address, call: Hex, value = 0n) {
      const nonce = counter++;
      const digest = keccak256(encodeAbiParameters(
        parseAbiParameters("bytes32,uint256,address,address,uint256,bytes32,uint256"),
        [keccak256(stringToHex("CAFECA_MULTISIG_V1")), BigInt(chainId), multisig, target, value, keccak256(call), nonce]));
      add({ name, to: multisig, value: 0n, gas: 800_000n, data: "0x", council: { target, call, value, nonce, digest } });
    }
    if (p.kind === "wallet") {
      const w = r.wallet!;
      const entryPoint = deploy("EntryPoint");
      const accountImpl = deploy("CafecaAccount", [entryPoint]);
      const attestation = deploy("RotatingAttestationRegistry", [multisig, [w.kyc, w.card, w.guardian], 2]);
      const identityRegistry = getContractAddress({ from: attestation, nonce: 1n });
      const deviceDirectory = deploy("DeviceDirectory");
      const keyring = deploy("KeyringValidator", [next(1), next(3), next(2), deviceDirectory, attestation, multisig]);
      const recovery = deploy("RecoveryValidator", [keyring, attestation]);
      const channelValidator = deploy("ChannelValidator");
      const channelManager = deploy("ChannelManager", [accountImpl, channelValidator]);
      const limits = [zeroAddress, BigInt(w.perTx), BigInt(w.daily), 0n, 0n];
      const factory = deploy("IdentityAccountFactory", [accountImpl, keyring, recovery, ...limits]);
      const erc7739Hasher = deploy("Erc7739Hasher");
      const keyring2 = deploy("KeyringValidator2", [next(1), channelManager, channelValidator, deviceDirectory, attestation,
        multisig, keyring, erc7739Hasher]);
      const recovery2 = deploy("RecoveryValidator", [keyring2, attestation]);
      const factory3 = deploy("IdentityAccountFactory", [accountImpl, keyring2, recovery2, ...limits]);
      const memberValidator = deploy("MemberValidator", [identityRegistry, multisig]);
      const entityFactory = deploy("EntityAccountFactory", [accountImpl, memberValidator, ...limits]);
      const sharedAccountImpl = deploy("CafecaSharedAccount");
      const sharedAccountFactory = deploy("CafecaSharedAccountFactory", [sharedAccountImpl]);
      const auditAnchor = deploy("AuditAnchor", [multisig]);
      const paymaster = deploy("CafecaPaymaster", [entryPoint, w.policySigner, identityRegistry, channelManager, multisig]);
      wallet = { ...wallet, deployed: true, entryPoint, accountImpl, attestation, identityRegistry, deviceDirectory,
        keyring, recovery, channelValidator, channelManager, factory, erc7739Hasher, keyring2, recovery2, factory3,
        memberValidator, entityFactory, sharedAccountImpl, sharedAccountFactory, auditAnchor, paymaster };
      council("audit.grant", auditAnchor, encodeFunctionData({ abi: setupAbi, functionName: "setAnchorer", args: [r.anchor!, true] }));
      council("audit.revoke", auditAnchor, encodeFunctionData({ abi: setupAbi, functionName: "setAnchorer", args: [multisig, false] }));
      for (const [level, tier] of w.tiers.entries()) council("paymaster.tier." + level, paymaster, encodeFunctionData({
        abi: setupAbi, functionName: "setTier", args: [level, BigInt(tier.wei), tier.ops],
      }));
      add({ name: "paymaster.deposit", to: paymaster, value: BigInt(w.deposit), gas: 200_000n,
        data: encodeFunctionData({ abi: setupAbi, functionName: "deposit" }) });
      add({ name: "paymaster.fundStake", to: multisig, value: BigInt(w.stake), gas: 50_000n, data: "0x" });
      council("paymaster.stake", paymaster, encodeFunctionData({ abi: setupAbi, functionName: "addStake", args: [w.delay] }), BigInt(w.stake));
    }
  }
  const contracts = ownerFactory ? [ownerFactory] : components(wallet as Deployment).map(k => wallet[k]!);
  requireCondition(contracts.every(address), "INVALID_CREATE");
  validateRoles(p.roles, p.kind === "wallet", p.kind !== "owner", contracts);
  const fee = BigInt(p.maxFee) * steps.reduce((n, s) => n + s.gas, 0n);
  const principal = steps.reduce((n, s) => n + s.value, 0n);
  const ceiling = fee + principal;
  requireCondition(ceiling <= BigInt(p.maximum), "BUDGET_EXCEEDED");
  const digest = hashOf([chainId, p, steps.map(s => [s.name, s.nonce, s.to, s.created, String(s.value), String(s.gas),
    keccak256(s.data), s.council?.digest])]);
  return { plan: p, digest, steps, wallet, ownerFactory, fee, principal, ceiling };
}
