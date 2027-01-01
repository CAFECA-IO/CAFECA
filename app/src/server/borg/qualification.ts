import "server-only";
import { getAddress, type Address, type PublicClient, type Hex } from "viem";
import { identityRegistryAbi, recoveryValidatorAbi } from "@/lib/contracts/abis";
import { managedRegistry } from "@/lib/deployment";
import { checkAccountAttestation } from "../federation/eligibility";
import { projectReader } from "../activation/contract-chain";
import { finalized } from "../activation/contracts";
import { websiteOnly } from "../activation/website-policy";
import { requireCondition as check } from "../activation/trust";
import type { Store } from "../store";
import { requirePermit } from "./authority";
import { kycOf } from "./owner";

type Head = { height: number; hash: Hex };

// Info: (20270102 - Luphia) 站內紀錄可能早於暫停、撤銷或到期。實名與復原狀態都以同一已確認區塊讀取，查核失敗不沿用舊結果。
export async function qualifiedAt(s: Store, account: Address, registry: Address, recoveries: Address[],
  client: PublicClient, head: Head) {
  const { l2, idHash } = kycOf(s, account);
  if (!l2 || !idHash) return false;
  const blockNumber = BigInt(head.height);
  const [proof, pending] = await Promise.all([
    client.readContract({ address: registry, abi: identityRegistryAbi, functionName: "statusOf", args: [account], blockNumber }),
    Promise.all(recoveries.map(address => client.readContract({ address, abi: recoveryValidatorAbi,
      functionName: "isPending", args: [account], blockNumber }))),
  ]);
  const block = await client.getBlock({ blockNumber });
  check(block.hash === head.hash && Math.abs(Number(block.timestamp) - Date.now() / 1000) <= 60,
    "BORG_CHAIN_CHANGED", 503);
  try {
    const verified = checkAccountAttestation(s, account, {
      kind: proof[0], effective: proof[2], status: proof[3], expires: Number(proof[4]),
      cls: proof[9], root: proof[10], pending: pending.some(Boolean),
    });
    return verified.index === idHash;
  } catch {
    return false;
  }
}

export async function memberLevel(s: Store, account: string) {
  const local = kycOf(s, account).l2;
  if (!local || !websiteOnly()) return local;
  const { binding } = requirePermit(s, "agents");
  const d = s.activation?.contracts?.current?.deployment;
  check(s.borgSettings?.enabled && d?.deployed && managedRegistry(d) && d.identityRegistry && d.recovery && d.recovery2 &&
    d.chainId === binding.chainId && d.genesisHash === binding.genesis, "BORG_SITE_CHANGED", 403);
  return qualifiedAt(s, getAddress(account), d.identityRegistry, [d.recovery, d.recovery2], projectReader(), await finalized());
}

export async function requireMemberLevel(s: Store, account: string) {
  if (websiteOnly()) check(await memberLevel(s, account), "請先確認實名資格有效，且帳戶未在復原中", 403);
}
