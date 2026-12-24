import "server-only";
import { keccak256, toHex, type Address, type Hex } from "viem";
import { managedRegistry } from "@/lib/deployment";
import { DEPLOYMENT, IdentityStatus } from "@/lib/config";
import { attestationRegistryAbi, identityRegistryAbi } from "@/lib/contracts/abis";
import { operatorTx, publicClient } from "./chain";
import { kycSigner, type DigestSigner } from "./keys";
import type { KycCase } from "./store";

// Info: (20261224 - Luphia) 私密登入、企業核驗與綁卡共用 IdentityRegistry 的同一份資格。新簽發只允許成對的治理合約。
export type IdentityState = {
  subjectType: number;
  level: number;
  effectiveLevel: number;
  status: number;
  expiry: number;
  issuedAt: number;
  nonce: bigint;
  signer: Address;
  signerClass: number;
};

export const hasV2 = () => !!DEPLOYMENT.identityRegistry;

export async function identityState(account: Address, blockNumber?: bigint): Promise<IdentityState | null> {
  if (!DEPLOYMENT.identityRegistry) return null;
  const r = await publicClient.readContract({ address: DEPLOYMENT.identityRegistry, abi: identityRegistryAbi, functionName: "statusOf", args: [account], blockNumber });
  return { subjectType: r[0], level: r[1], effectiveLevel: r[2], status: r[3], expiry: Number(r[4]), issuedAt: Number(r[5]), nonce: r[7], signer: r[8], signerClass: r[9] };
}

/** Info: (20260929 - Luphia) 目前實名等級：有 v2 時以 v2 的有效等級為準（撤銷、暫停、簽章者失效都會降為 0），否則讀 v1 */
export async function effectiveLevel(account: Address): Promise<number> {
  if (DEPLOYMENT.identityRegistry) {
    return publicClient.readContract({ address: DEPLOYMENT.identityRegistry, abi: identityRegistryAbi, functionName: "levelOf", args: [account] });
  }
  return publicClient.readContract({ address: DEPLOYMENT.attestation, abi: attestationRegistryAbi, functionName: "levelOf", args: [account] });
}

async function nextNonce(account: Address): Promise<bigint> {
  return (await publicClient.readContract({ address: DEPLOYMENT.identityRegistry!, abi: identityRegistryAbi, functionName: "nonceOf", args: [account] })) + 1n;
}

const jur = (iso2: string) => `0x${Buffer.from(iso2.toUpperCase().slice(0, 2), "ascii").toString("hex")}` as Hex;

export async function attestIdentity(
  account: Address,
  p: { subjectType?: 0 | 1; level: number; claimsRoot: Hex; expiry: number; jurisdiction?: string },
  opts: { signer?: DigestSigner; expectedNonce?: bigint } = {},
): Promise<{ v2Tx: Hex; nonce: bigint }> {
  const reg = DEPLOYMENT.identityRegistry;
  if (!reg || !managedRegistry(DEPLOYMENT)) throw new Error("REGISTRY_PAIR_REQUIRED");
  const kyc = opts.signer ?? kycSigner();
  const nonce = await nextNonce(account);
  if (opts.expectedNonce !== undefined && nonce !== opts.expectedNonce + 1n) throw new Error("KYC_STATE_CHANGED");
  const st = p.subjectType ?? 0;
  const j = jur(p.jurisdiction ?? "TW");
  const digest = await publicClient.readContract({ address: reg, abi: identityRegistryAbi, functionName: "attestDigest", args: [account, st, p.level, p.expiry, p.claimsRoot, j, nonce] });
  const sig = await kyc.signDigest(digest);
  const rc = await operatorTx({ address: reg, abi: identityRegistryAbi, functionName: "attest", args: [account, st, p.level, p.expiry, p.claimsRoot, j, nonce, sig] } as never);
  return { v2Tx: rc.transactionHash, nonce };
}

export async function changeIdentityStatus(account: Address, action: "suspend" | "revoke", reason: number, signer?: DigestSigner): Promise<Hex | null> {
  if (!DEPLOYMENT.identityRegistry) return null;
  if (!managedRegistry(DEPLOYMENT)) throw new Error("REGISTRY_PAIR_REQUIRED");
  const reg = DEPLOYMENT.identityRegistry;
  const cur = await identityState(account);
  if (!cur || cur.status === IdentityStatus.NONE || cur.status === IdentityStatus.REVOKED) return null;
  if (action === "suspend" && cur.status !== IdentityStatus.ACTIVE) return null;
  const nonce = cur.nonce + 1n;
  const status = action === "suspend" ? IdentityStatus.SUSPENDED : IdentityStatus.REVOKED;
  const digest = await publicClient.readContract({ address: reg, abi: identityRegistryAbi, functionName: "statusDigest", args: [account, status, reason, nonce] });
  const sig = await (signer ?? kycSigner()).signDigest(digest);
  const rc = await operatorTx({ address: reg, abi: identityRegistryAbi, functionName: action, args: [account, reason, nonce, sig] } as never);
  return rc.transactionHash;
}

function merkleRoot(leaves: Hex[]): Hex {
  let level = [...leaves];
  while (level.length > 1) {
    const next: Hex[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const [a, b] = [level[i], level[i + 1] ?? level[i]];
      next.push(keccak256((a < b ? `${a}${b.slice(2)}` : `${b}${a.slice(2)}`) as Hex));
    }
    level = next;
  }
  return level[0];
}

/** Info: (20261224 - Luphia) 目前的 claimsRoot：證據雜湊的 Merkle root（規格 16.3 會改為各欄位加鹽雜湊） */
export function claimsRootOf(c: KycCase): Hex {
  return merkleRoot((["front", "back", "face"] as const).map((k) => keccak256(toHex(`${k}:${c.hashes[k]}`)) as Hex));
}
