import "server-only";
import { encodeAbiParameters, getContractAddress, isAddress, keccak256, padHex, stringToHex, toHex,
  zeroAddress, type Address, type Hex } from "viem";
import { contractKeys, deploymentKeys, managedRegistry, parseDeployment, type ContractKey } from "@/lib/deployment";
import type { Deployment } from "@/lib/config";
import fingerprints from "./fingerprints.json";
import { exact, requireCondition } from "./trust";

export type Artifact = keyof typeof fingerprints;
export const artifacts = {
  entryPoint: "EntryPoint", accountImpl: "CafecaAccount", factory: "IdentityAccountFactory", keyring: "KeyringValidator",
  recovery: "RecoveryValidator", channelValidator: "ChannelValidator", channelManager: "ChannelManager",
  attestation: "RotatingAttestationRegistry", deviceDirectory: "DeviceDirectory", paymaster: "CafecaPaymaster",
  identityRegistry: "IdentityRegistry", memberValidator: "MemberValidator", entityFactory: "EntityAccountFactory",
  cafecaAnchor: "CafecaAnchor", auditAnchor: "AuditAnchor", multisig: "CafecaMultisig",
  sharedAccountImpl: "CafecaSharedAccount", sharedAccountFactory: "CafecaSharedAccountFactory",
  keyring2: "KeyringValidator2", recovery2: "RecoveryValidator", factory3: "IdentityAccountFactory", erc7739Hasher: "Erc7739Hasher",
} as const satisfies Record<Exclude<ContractKey, "legacyFactory" | "legacyAccountImpl">, Artifact>;
export type Component = keyof typeof artifacts;
export const components = (d: Deployment) => contractKeys.filter(k => d[k] && k in artifacts) as Component[];
export type Roles = {
  deployer: Address; members: Address[]; threshold: number; anchor?: Address;
  wallet?: {
    kyc: Address; card: Address; guardian: Address; relay: Address; policySigner: Address;
    perTx: string; daily: string; deposit: string; stake: string; delay: number;
    tiers: { wei: string; ops: number }[];
  };
};
export const amount = (n: unknown, max = 128) => typeof n === "string" && /^[1-9]\d{0,77}$/.test(n) && BigInt(n) < 1n << BigInt(max);
export const address = (x: unknown): x is Address => typeof x === "string" && isAddress(x) && x !== zeroAddress;

export function validateRoles(value: unknown, wallet: boolean, anchor: boolean, contracts: Address[]) {
  exact(value, "deployer members threshold" + (anchor ? " anchor" : "") + (wallet ? " wallet" : ""));
  const r = value as Roles;
  requireCondition(Array.isArray(r.members) && r.members.length >= 2 && r.members.length <= 32 &&
    Number.isSafeInteger(r.threshold) && r.threshold >= 2 && r.threshold <= r.members.length, "COUNCIL_REQUIRED");
  const addresses = [...contracts, ...r.members, r.deployer];
  if (anchor) addresses.push(r.anchor!);
  if (wallet) {
    const w = r.wallet;
    exact(w, "kyc card guardian relay policySigner perTx daily deposit stake delay tiers");
    addresses.push(w.kyc, w.card, w.guardian, w.relay, w.policySigner);
    requireCondition(amount(w.perTx) && amount(w.daily) && BigInt(w.perTx) <= BigInt(w.daily) && amount(w.deposit) &&
      amount(w.stake, 112) && Number.isSafeInteger(w.delay) && w.delay > 0 && w.delay < 2 ** 32 &&
      Array.isArray(w.tiers) && w.tiers.length === 3, "BOLT_POLICY_INVALID");
    for (const tier of w.tiers) {
      exact(tier, "wei ops");
      requireCondition(amount(tier.wei) && Number.isSafeInteger(tier.ops) && tier.ops > 0 && tier.ops < 2 ** 32, "TIER_INVALID");
    }
  }
  requireCondition(addresses.every(address) && new Set(addresses.map(a => a.toLowerCase())).size === addresses.length, "ROLE_CONFLICT");
  return r;
}

export function deployment(value: unknown, chainId: number) {
  requireCondition(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every(k => (deploymentKeys as readonly string[]).includes(k)) &&
    Object.values(value).every(v => v !== "" && v !== undefined), "UNEXPECTED_DEPLOYMENT_FIELDS");
  const d = parseDeployment(value, chainId);
  requireCondition(d.genesisHash && Number.isSafeInteger(d.startBlock) && d.startBlock > 0 && !d.legacyFactory && d.multisig &&
    (!d.deployed || (managedRegistry(d) && (!d.keyring2 || d.factory3))), "MANAGED_DEPLOYMENT_REQUIRED");
  return d;
}

const short = (s: string) => (padHex(stringToHex(s), { size: 31, dir: "right" }) + toHex(s.length, { size: 1 }).slice(2)) as Hex;
const word = (v: Address | Hex | bigint) => typeof v === "bigint" ? toHex(v, { size: 32 }) : padHex(v, { size: 32 });
const text = (s: string) => keccak256(stringToHex(s));
type Slots = Record<string, Address | Hex | bigint | undefined>;

function eip712(d: Deployment, target: Address, name: string, version: string): Slots {
  const _hashedName = text(name), _hashedVersion = text(version), _cachedChainId = BigInt(d.chainId);
  const type = text("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
  const _cachedDomainSeparator = keccak256(encodeAbiParameters(
    [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "address" }],
    [type, _hashedName, _hashedVersion, _cachedChainId, target]));
  return { _cachedChainId, _cachedThis: target, _hashedName, _hashedVersion, _cachedDomainSeparator,
    _name: short(name), _version: short(version) };
}

function slots(key: Component, d: Deployment, r: Roles): Slots {
  const limits = () => ({ defaultToken: zeroAddress, defaultPerTx: BigInt(r.wallet!.perTx), defaultDaily: BigInt(r.wallet!.daily),
    nativePerTx: 0n, nativeDaily: 0n });
  switch (key) {
    case "entryPoint": return { ...eip712(d, d.entryPoint, "ERC4337", "1"), _senderCreator: getContractAddress({ from: d.entryPoint, nonce: 1n }) };
    case "sharedAccountImpl": return eip712(d, d.sharedAccountImpl!, "CafecaSharedAccount", "1");
    case "identityRegistry": return eip712(d, d.identityRegistry!, "CAFECA IdentityRegistry", "2");
    case "sharedAccountFactory": return { implementation: d.sharedAccountImpl };
    case "attestation": return { identityRegistry: d.identityRegistry, issuerClass: 2n };
    case "memberValidator": return { registry: d.identityRegistry };
    case "accountImpl": return { entryPoint: d.entryPoint };
    case "entityFactory": return { accountImpl: d.accountImpl, memberValidator: d.memberValidator, ...limits() };
    case "factory": case "factory3": return { accountImpl: d.accountImpl, keyring: key === "factory" ? d.keyring : d.keyring2,
      recovery: key === "factory" ? d.recovery : d.recovery2, ...limits() };
    case "keyring": case "keyring2": return { recovery: key === "keyring" ? d.recovery : d.recovery2, channelManager: d.channelManager,
      channelControl: d.channelValidator, deviceDirectory: d.deviceDirectory, cardIssuerRegistry: d.attestation,
      ...(key === "keyring2" ? { legacyKeyring: d.keyring, hasher: d.erc7739Hasher } : {}) };
    case "recovery": case "recovery2": return { keyring: key === "recovery" ? d.keyring : d.keyring2, authority: d.attestation };
    case "channelManager": return { accountImpl: d.accountImpl, channelValidator: d.channelValidator };
    case "paymaster": return { entryPoint: d.entryPoint, channels: d.channelManager, attestation: d.identityRegistry };
    default: return {};
  }
}

// Info: (20261225 - Luphia) 逐一重算建構時寫入的常數，再還原編譯器的零值欄位。長度、每個位置和含 metadata 的程式碼都須吻合。
export function verifyArtifact(name: Artifact, code: Hex, expected: Slots) {
  const spec = fingerprints[name];
  requireCondition(/^0x[0-9a-f]+$/i.test(code) && code.length === spec.size * 2 + 2 &&
    Object.keys(spec.slots).length === Object.keys(expected).length, "RUNTIME_MISMATCH_" + name);
  const raw = Buffer.from(code.slice(2), "hex");
  for (const [label, offsets] of Object.entries(spec.slots) as [string, number[]][]) {
    const value = expected[label];
    requireCondition(value !== undefined && offsets.length, "MISSING_IMMUTABLE_" + label);
    const canonical = word(value).slice(2).toLowerCase();
    for (const start of offsets) {
      requireCondition(raw.subarray(start, start + 32).toString("hex") === canonical, "IMMUTABLE_MISMATCH_" + label);
      raw.fill(0, start, start + 32);
    }
  }
  requireCondition(keccak256(raw) === spec.runtime, "UNTRUSTED_CODE_" + name);
  return keccak256(code);
}

export const checkRuntime = (key: Component, d: Deployment, r: Roles, code: Hex) =>
  verifyArtifact(artifacts[key], code, slots(key, d, r));
