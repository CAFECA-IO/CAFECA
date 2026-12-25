import "server-only";
import { isAddress, zeroAddress, type Address } from "viem";
import { DEPLOYMENT, SignerClass } from "@/lib/config";
import { managedRegistry } from "@/lib/deployment";
import { rotatingAttestationRegistryAbi, identityRegistryAbi } from "@/lib/contracts/abis";
import { publicClient } from "../chain";
import { BORG_NODE, chainWindow, inspectNode, projectNodeEnabled } from "../borg-node";
import { env } from "../env";
import { check } from "./check";

const is = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function localHandoff() {
  const url = URL.parse(env.rpcUrl);
  return !projectNodeEnabled() && url?.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname) &&
    !url.username && !url.password && process.env.CAFECA_MODE !== "production" && process.env.CAFECA_ENV !== "production" && DEPLOYMENT.chainId === 31337;
}

// Info: (20261222 - Luphia) 不把個別身分的查核送往公開 RPC。只允許專案節點與獨立的本機演練網路。
async function confirmedHead() {
  if (localHandoff()) return publicClient.getBlock();
  check(projectNodeEnabled() && DEPLOYMENT.chainId === BORG_NODE.chainId && DEPLOYMENT.genesisHash === BORG_NODE.genesis,
    "PROJECT_NODE_REQUIRED");
  const node = await inspectNode();
  if (process.env.CALOUD_ENV === "production") check(chainWindow(node).ready, "NODE_NOT_STABLE");
  check(node.source === "project" && node.status === "ready" && node.height && node.height === node.finalized &&
    node.blockHash, "NODE_NOT_READY");
  const head = await publicClient.getBlock({ blockNumber: BigInt(node.height) });
  check(is(head.hash, node.blockHash), "CHAIN_CHANGED");
  return head;
}


export function readKycRow(registry: Address, account: Address, blockNumber?: bigint) {
  return publicClient.readContract({ address: registry, abi: identityRegistryAbi, functionName: "statusOf", args: [account], blockNumber });
}

type Signer = {
  allowed: boolean; used: boolean; active: number; historical: number; distrusted: boolean;
};
type Snapshot = {
  authority: Address; candidate: Address; issuerClass: number;
  from: Signer; to: Signer;
};

// Info: (20261224 - Luphia) 單筆換鑰只更換寫入權限。獨立檢查舊證據的效力，拒絕把失陷撤權當作日常換鑰成功。
export function handoffPhase(source: Address, target: Address, state: Snapshot) {
  const { authority, candidate, issuerClass, from, to } = state;
  check([source, target].every(a => isAddress(a) && a !== zeroAddress) && !is(source, target), "INVALID_SIGNER");
  check(issuerClass === SignerClass.PRODUCTION, "SIGNER_CLASS_MISMATCH");
  check(candidate === zeroAddress, "GOVERNANCE_PENDING");
  check(!from.distrusted && !to.distrusted && from.used, "INVALID_SIGNER_HISTORY");
  const current = (a: Signer) => a.used && a.allowed && a.active === issuerClass && !a.historical;
  if (is(authority, source)) {
    check(current(from) && !to.used && !to.allowed && !to.active && !to.historical, "TARGET_NOT_FRESH");
    return "ready";
  }
  check(is(authority, target) && current(to) && !from.allowed && !from.active && from.historical === issuerClass,
    "UNEXPECTED_AUTHORITY");
  return "applied";
}

// Info: (20261224 - Luphia) 同一高度核對治理與資格合約的雙向關係。換鑰無須列舉帳戶、讀取證件或改變原序號。
export async function planHandoff(source: Address, target: Address) {
  const { identityRegistry: registry, attestation: address, genesisHash, chainId } = DEPLOYMENT;
  check(registry && address && managedRegistry(DEPLOYMENT), "REGISTRY_PAIR_REQUIRED");
  const head = await confirmedHead();
  const genesis = await publicClient.getBlock({ blockNumber: 0n });
  check(genesisHash && is(genesisHash, genesis.hash) && await publicClient.getChainId() === chainId, "CHAIN_CHANGED");
  check(Math.abs(Math.floor(Date.now() / 1000) - Number(head.timestamp)) <= 60, "STALE_CHAIN");
  const parent = { address, abi: rotatingAttestationRegistryAbi, blockNumber: head.number };
  const child = { address: registry, abi: identityRegistryAbi, blockNumber: head.number };
  const signer = async (a: Address) => {
    const args = [a] as const;
    const [allowed, used, active, historical, distrusted] = await Promise.all([
      publicClient.readContract({ ...parent, functionName: "isKycSigner", args }),
      publicClient.readContract({ ...parent, functionName: "used", args }),
      publicClient.readContract({ ...child, functionName: "signerClass", args }),
      publicClient.readContract({ ...child, functionName: "historicalClass", args }),
      publicClient.readContract({ ...parent, functionName: "distrusted", args }),
    ]);
    return { allowed, used, active, historical, distrusted };
  };
  const [governance, controller, linked, issuerClass, authority, [candidate], epoch, from, to] = await Promise.all([
    publicClient.readContract({ ...parent, functionName: "governance" }),
    publicClient.readContract({ ...child, functionName: "governance" }),
    publicClient.readContract({ ...parent, functionName: "identityRegistry" }),
    publicClient.readContract({ ...parent, functionName: "issuerClass" }),
    publicClient.readContract({ ...parent, functionName: "authorities", args: [0] }),
    publicClient.readContract({ ...parent, functionName: "pending" }),
    publicClient.readContract({ ...parent, functionName: "epoch" }),
    signer(source), signer(target),
  ]);
  check(is(controller, address) && is(linked, registry) && governance !== zeroAddress && !is(target, address), "REGISTRY_PAIR_REQUIRED");
  const phase = handoffPhase(source, target, { authority, candidate, issuerClass, from, to });
  check((await publicClient.getBlock({ blockNumber: head.number })).hash === head.hash, "CHAIN_CHANGED");
  return { phase, governance, address, registry, epoch: epoch.toString(), block: head.number.toString(), source, target };
}
