import "server-only";
import type { Address, Hex } from "viem";
import { identityIdFor } from "./identities";
import { read } from "../store";

/**
 * Info: (20261207 - Luphia)
 * Boltchain 時期的身分（docs/identity-continuity-plan.md 第 7 節）：
 * 舊身分地址 = CREATE2(舊工廠, keccak256(abi.encode(qx, qy)), 舊帳戶實作的 EIP-1167 clone)，完全可以在鏈下算出。
 * 舊工廠與舊帳戶實作以 npm run legacy:replay 在本鏈以相同地址重建後，同一把根金鑰就能在本鏈回到原本的身分地址。
 */
export function legacyAddressOf(qx: Hex, qy: Hex): Address | null {
  return identityIdFor("legacy", qx, qy);
}

/** Info: (20261207 - Luphia) 資料庫中這個舊身分留下的資料（代稱、實名、條款同意…），用來告訴使用者恢復後會沿用哪些資料 */
export async function legacyEvidence(address: Address): Promise<string[]> {
  const s = await read();
  const a = address.toLowerCase();
  const has = (o?: Record<string, unknown>) => !!o && Object.keys(o).some((k) => k.toLowerCase() === a);
  const out: string[] = [];
  if (has(s.profiles)) out.push("代稱");
  if (Object.values(s.handles ?? {}).some((v) => v.toLowerCase() === a)) out.push("代稱");
  if (has(s.kyc)) out.push("實名驗證紀錄");
  if (has(s.termsConsents)) out.push("條款同意紀錄");
  if (Object.values(s.disclosures ?? {}).some((d) => d.account.toLowerCase() === a)) out.push("資料調閱紀錄");
  if (Object.values(s.cardOrders ?? {}).some((o) => o.owner.toLowerCase() === a)) out.push("實體卡訂單");
  return [...new Set(out)];
}
