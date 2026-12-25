import "server-only";
import { chainTransport } from "@/server/borg-node";
import { createPublicClient, createWalletClient, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { cafecaChain } from "@/lib/config";
import { env } from "./env";

export const publicClient = createPublicClient({ chain: cafecaChain, transport: chainTransport(env.rpcUrl, { timeout: 30_000 }) });

export function operatorWallet(anchor = false) {
  return createWalletClient({
    account: privateKeyToAccount(anchor ? env.anchorKey() : env.operatorKey()),
    chain: cafecaChain,
    transport: chainTransport(env.rpcUrl, { timeout: 60_000 }),
  });
}

export function signerOf(pk: Hex) {
  return privateKeyToAccount(pk);
}

/** Info: (20260927 - Luphia) 營運錢包的交易需要序列化，避免 nonce 衝突 */
let chain: Promise<unknown> = Promise.resolve();
export function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
}

/** Info: (20260927 - Luphia) 送出營運錢包交易並等待確認 */
export async function operatorTx(params: Parameters<ReturnType<typeof operatorWallet>["writeContract"]>[0], anchor = false) {
  return serialize(async () => {
    const wallet = operatorWallet(anchor);
    const hash = await wallet.writeContract(params);
    const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (receipt.status !== "success") throw new Error(`交易失敗 ${hash}`);
    return receipt;
  });
}
