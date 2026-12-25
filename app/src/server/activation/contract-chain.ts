import "server-only";
import { createPublicClient, getAddress, http, keccak256, parseAbi, parseAbiItem, stringToHex,
  toHex, zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import type { Deployment } from "@/lib/config";
import { checkContracts } from "../contract-checks";
import { BORG_NODE } from "../borg-node";
import { predictAccount } from "../passkey-auth/identities";
import { checkRuntime, components, type Roles } from "./contract-policy";
import { hashOf, requireCondition } from "./trust";

export function projectReader() {
  return createPublicClient({ transport: http(BORG_NODE.rpc, { timeout: 10_000, retryCount: 0,
    fetchOptions: { redirect: "error", cache: "no-store" } }), cacheTime: 0 });
}

const rolesAbi = parseAbi([
  "function owners() view returns (address[])", "function threshold() view returns (uint256)",
  "function authorities(uint8) view returns (address)", "function issuerClass() view returns (uint8)",
  "function pending() view returns (address,uint48,bytes32)", "function signerClass(address) view returns (uint8)",
  "function distrusted(address) view returns (bool)", "function tiers(uint8) view returns (uint128,uint32)",
  "function getDepositInfo(address) view returns (uint256,bool,uint112,uint32,uint48)",
  "function getAddress(bytes32,bytes32) view returns (address)",
  "function isOwner(address) view returns (bool)", "function isAnchorer(address) view returns (bool)",
  "function isOperator(address) view returns (bool)",
]);

const events = [
  "OwnerAdded(address)", "OwnerRemoved(address)", "ThresholdChanged(uint256)", "OperatorSet(address,bool)",
  "AnchorerSet(address,bool)", "OwnerChanged(address)", "OwnershipTransferred(address)", "OwnershipTransferStarted(address)",
  "OwnershipTransferred(address,address)", "OwnershipTransferStarted(address,address)", "PolicySignerSet(address)",
  "TierSet(uint8,uint128,uint32)", "AuthorityChanged(uint8,address,address)", "GovernanceTransferred(address,address,uint64)",
  "GovernanceTransferred(address,address)", "GovernanceTransferStarted(address,address)", "SignerSet(address,uint8)",
  "SignerRetired(address,uint8)", "Proposed(uint64,address,uint48,bytes32)", "Cancelled(uint64)", "Distrusted(address)",
  "LimitAdminChanged(address)", "LimitAdminTransferStarted(address)",
].map(e => keccak256(stringToHex(e)));
const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();

// Info: (20261225 - Luphia) 由創世起查完整治理事件，避免只驗已知的部署者。分頁不超過 Borg RPC 的 10,000 個區塊上限。
async function history(client: PublicClient, d: Deployment, r: Roles, block: bigint) {
  const targets = components(d).map(k => d[k]!);
  const records: unknown[] = [];
  const lists = [new Map<Address, boolean>(), new Map<Address, boolean>(), new Map<Address, boolean>()];
  let last = -1n, index = -1;
  for (let from = 0n; from <= block; from += 10_000n) {
    const to = from + 9999n < block ? from + 9999n : block;
    const logs = await client.request({ method: "eth_getLogs", params: [{
      address: targets, topics: [events], fromBlock: toHex(from), toBlock: toHex(to),
    }] });
    requireCondition(logs.length < 10_000 && records.length + logs.length <= 20_000, "HISTORY_INCOMPLETE");
    for (const e of logs) {
      const height = BigInt(e.blockNumber!), i = Number(e.logIndex);
      requireCondition(!e.removed && e.blockHash && e.transactionHash && e.blockNumber && e.logIndex &&
        height >= from && height <= to && (height > last || (height === last && i > index)) &&
        targets.some(a => same(a, e.address)) && events.includes(e.topics[0]!), "ROLE_EVENT_INVALID");
      last = height;
      index = i;
      records.push([e.address.toLowerCase(), e.blockHash, i, e.topics, e.data]);
      const slot = same(e.address, d.multisig!) ? 0 : d.cafecaAnchor && same(e.address, d.cafecaAnchor) ? 1 :
        d.auditAnchor && same(e.address, d.auditAnchor) ? 2 : -1;
      const topic = events.indexOf(e.topics[0]!);
      if ((slot === 0 && (topic === 0 || topic === 1)) || (slot === 1 && topic === 3) || (slot === 2 && topic === 4)) {
        const target = e.topics[1];
        requireCondition(target && /^0x0{24}[a-f0-9]{40}$/i.test(target) && (slot === 0 || /^0x0{63}[01]$/.test(e.data)),
          "ROLE_EVENT_INVALID");
        lists[slot].set(getAddress("0x" + target.slice(-40)), slot === 0 ? topic === 0 : BigInt(e.data) === 1n);
      }
    }
  }
  for (const [slot, target] of [d.multisig, d.cafecaAnchor, d.auditAnchor].entries()) {
    if (!target) continue;
    const fn = (["isOwner", "isOperator", "isAnchorer"] as const)[slot];
    const expected = slot === 0 ? r.members : [r.anchor!];
    const list = lists[slot];
    requireCondition(list.size > 0 && list.size <= 256 && expected.every(a => list.get(getAddress(a)) === true),
      "ROLE_HISTORY_MISSING");
    for (const a of new Set([...list.keys(), getAddress(r.deployer)])) {
      const live = await client.readContract({ address: target, abi: rolesAbi, functionName: fn, args: [a], blockNumber: block });
      requireCondition(live === (list.get(a) ?? false) && live === expected.some(allowed => same(allowed, a)),
        "UNAPPROVED_" + fn);
    }
  }
  return hashOf(records);
}

const qx = "0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296";
const qy = "0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5";

export async function inspectAt(client: PublicClient, d: Deployment, roles: Roles, block: bigint, blockHash: Hex) {
  const [chainId, genesis, header] = await Promise.all([client.getChainId(), client.getBlock({ blockNumber: 0n }),
    client.getBlock({ blockNumber: block })]);
  requireCondition(header.hash === blockHash && genesis.hash === d.genesisHash && chainId === d.chainId, "BLOCK_CHANGED");
  const get = async (address: Address, getter: string) => client.readContract({ address, blockNumber: block,
    abi: [parseAbiItem("function " + getter + "() view returns (address)")], functionName: getter }) as Promise<Address>;
  const codes = new Map<string, Hex>();
  const checked = await checkContracts(d, {
    network: async () => ({ chainId, genesis: genesis.hash, head: block, historyBase: 0 }),
    read: get,
    code: async address => {
      const runtime = await client.getCode({ address, blockNumber: block });
      if (runtime) codes.set(address, runtime);
      return runtime;
    },
  });
  const code = Object.fromEntries(components(d).map(k => [k, checkRuntime(k, d, roles, codes.get(d[k]!)!)]));
  const at = (address: Address) => ({ address, abi: rolesAbi, blockNumber: block });
  const council = d.multisig!;
  const members = await client.readContract({ ...at(council), functionName: "owners" });
  const threshold = await client.readContract({ ...at(council), functionName: "threshold" });
  requireCondition(members.length === roles.members.length && members.every((v, i) => same(v, roles.members[i])) &&
    threshold === BigInt(roles.threshold), "COUNCIL_MISMATCH");
  const owner = async (target: Address, field: string, wanted: Address) =>
    requireCondition(same(await get(target, field), wanted), "WRONG_" + field);
  const controls: Promise<void>[] = [];
  for (const a of [d.keyring, d.keyring2, d.memberValidator]) if (a)
    controls.push(owner(a, "limitAdmin", council), owner(a, "pendingLimitAdmin", zeroAddress));
  for (const a of [d.cafecaAnchor, d.paymaster]) if (a)
    controls.push(owner(a, "owner", council), owner(a, "pendingOwner", zeroAddress));
  if (d.auditAnchor) controls.push(owner(d.auditAnchor, "owner", council));
  await Promise.all(controls);
  const w = roles.wallet;
  let walletVector: Address | null = null;
  if (d.deployed && w) {
    await owner(d.attestation, "governance", council);
    await owner(d.identityRegistry!, "pendingGovernance", zeroAddress);
    await owner(d.paymaster, "policySigner", w.policySigner);
    const [pending, cls, current, denied] = await Promise.all([
      client.readContract({ ...at(d.attestation), functionName: "pending" }),
      client.readContract({ ...at(d.attestation), functionName: "issuerClass" }),
      client.readContract({ ...at(d.identityRegistry!), functionName: "signerClass", args: [w.kyc] }),
      client.readContract({ ...at(d.attestation), functionName: "distrusted", args: [w.kyc] }),
    ]);
    requireCondition(pending[0] === zeroAddress && pending[1] === 0 && cls === 2 && current === 2 && !denied, "ISSUER_UNVERIFIED");
    for (const [level, role] of [w.kyc, w.card, w.guardian].entries()) {
      const authority = await client.readContract({ ...at(d.attestation), functionName: "authorities", args: [level] });
      requireCondition(same(authority, role), "AUTHORITY_MISMATCH");
      const [wei, ops] = await client.readContract({ ...at(d.paymaster), functionName: "tiers", args: [level] });
      requireCondition(wei === BigInt(w.tiers[level].wei) && ops === w.tiers[level].ops, "TIER_MISMATCH");
    }
    const [deposit, staked, stake, delay, withdraw] = await client.readContract({
      ...at(d.entryPoint), functionName: "getDepositInfo", args: [d.paymaster],
    });
    requireCondition(deposit >= BigInt(w.deposit) && staked && stake >= BigInt(w.stake) && delay >= w.delay && !withdraw,
      "PAYMASTER_UNFUNDED");
    for (const factory of [d.factory, d.factory3]) if (factory) {
      walletVector = await client.readContract({ ...at(factory), functionName: "getAddress", args: [qx, qy] });
      requireCondition(walletVector === predictAccount(factory, d.accountImpl, qx, qy), "WALLET_PREDICTION_MISMATCH");
    }
  }
  const events = await history(client, d, roles, block);
  requireCondition((await client.getBlock({ blockNumber: block })).hash === blockHash, "BLOCK_CHANGED");
  return { code, events, walletVector, links: checked.links };
}
