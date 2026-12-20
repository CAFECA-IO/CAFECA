import "server-only";
import { getAddress, type Address, type Hex } from "viem";
import { DEPLOYMENT } from "@/lib/config";
import { identityAccountFactoryAbi } from "@/lib/contracts/abis";
import { operatorTx, publicClient } from "./chain";
import { assertSameChain } from "./chain-guard";
import { read, type IdentityRecord, type Store } from "./store";

/**
 * Info: (20261214 - Luphia)
 * 由平台部署已登記身分的錢包合約（docs/identity-continuity-plan.md 第 4 階段的補充）。
 *
 * 錢包平常在第一次鏈上操作時才部署（submitOp 附 initCode）。但第三方登入以 ERC-1271
 * （呼叫錢包合約的 isValidSignature）驗證：錢包還沒部署時，網站一定驗不過。
 * IdentityAccountFactory.createAccount 不需要使用者簽章（地址只由根金鑰決定，初始狀態只有根金鑰），
 * 所以平台可以代為部署，由營運錢包付手續費：
 * - 登入第三方網站前（POST /api/identity/deploy）
 * - 鏈重置後重新部署已登記的身分（server/chain-reset.ts）
 *
 * 只部署根金鑰仍有效的身分：根金鑰已被使用者移除時，部署會把它重新裝回鏈上，所以不代為部署。
 */

export type DeployTarget = { account: Address; factory: Address; qx: Hex; qy: Hex; rpIdHash: Hex; kind: IdentityRecord["factoryKind"] };
export type DeploySkip = { account: Address; why: string };

export function factoryOf(kind: IdentityRecord["factoryKind"]): Address | undefined {
  return kind === "legacy" ? DEPLOYMENT.legacyFactory : kind === "v3" ? DEPLOYMENT.factory3 : DEPLOYMENT.factory;
}

/** Info: (20261214 - Luphia) 由資料庫決定怎麼部署這個身分（不碰鏈） */
export function deployTargetOf(s: Store, account: string): DeployTarget | DeploySkip {
  const key = account.toLowerCase();
  let addr: Address;
  try {
    addr = getAddress(account);
  } catch {
    return { account: account as Address, why: "地址格式錯誤" };
  }
  const id = s.identities?.[key];
  if (!id) return { account: addr, why: "沒有身分登記" };
  if (id.closedAt) return { account: addr, why: "帳號已刪除" };
  const root = s.identityKeys?.[key]?.[id.rootKeyId.toLowerCase()];
  if (!root) return { account: addr, why: "找不到根金鑰" };
  if (root.revokedAt) return { account: addr, why: "根金鑰已移除：需要使用者以目前的裝置處理" };
  const factory = factoryOf(id.factoryKind);
  if (!factory) return { account: addr, why: `尚未部署 ${id.factoryKind} 工廠` };
  return { account: addr, factory, qx: root.qx as Hex, qy: root.qy as Hex, rpIdHash: root.rpIdHash as Hex, kind: id.factoryKind };
}

export const isSkip = (t: DeployTarget | DeploySkip): t is DeploySkip => "why" in t;

export async function isDeployed(account: Address): Promise<boolean> {
  const code = await publicClient.getCode({ address: account });
  return !!code && code !== "0x";
}

/** Info: (20261214 - Luphia) 部署一個身分的錢包合約；已部署時不送交易 */
export async function deployIdentityAccount(account: Address): Promise<{ status: "exists" | "deployed"; tx?: Hex }> {
  if (!DEPLOYMENT.deployed) throw new Error("尚未部署合約");
  await assertSameChain();
  if (await isDeployed(account)) return { status: "exists" };
  const t = deployTargetOf(await read(), account);
  if (isSkip(t)) throw new Error(t.why);
  // Info: (20261214 - Luphia) 先模擬：工廠算出的地址必須正是這個身分（工廠或帳戶實作與登記不符時不送交易）
  const { result } = await publicClient.simulateContract({
    address: t.factory,
    abi: identityAccountFactoryAbi,
    functionName: "createAccount",
    args: [t.qx, t.qy, t.rpIdHash],
  });
  if (getAddress(result) !== getAddress(account)) throw new Error(`工廠產生的地址 ${result} 與身分 ${account} 不符`);
  const rc = await operatorTx({ address: t.factory, abi: identityAccountFactoryAbi, functionName: "createAccount", args: [t.qx, t.qy, t.rpIdHash] } as never);
  if (!(await isDeployed(account))) throw new Error("部署交易已確認，但錢包合約不存在");
  return { status: "deployed", tx: rc.transactionHash };
}
