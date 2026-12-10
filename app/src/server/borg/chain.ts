import "server-only";
import { createPublicClient, createWalletClient, defineChain, http } from "viem";
import { HttpError } from "../session";
import { borgConfig } from "./config";
import { relayerAccount } from "./keys";

/**
 * BorgChain 用戶端（只給 server/borg 使用；ADR-15）。
 * 代送錢包只付主人合約的部署與代送手續費，與存證用的上鏈錢包分開。
 */
let cache: { key: string; pub: ReturnType<typeof makePublic> } | null = null;

function chainOf(rpcUrl: string, chainId: number) {
  return defineChain({ id: chainId, name: "BorgChain", nativeCurrency: { name: "nanite", symbol: "NANITE", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
}

function makePublic(rpcUrl: string, chainId: number) {
  return createPublicClient({ chain: chainOf(rpcUrl, chainId), transport: http(rpcUrl, { timeout: 15_000 }) });
}

export async function borgPublic() {
  const c = await borgConfig();
  const key = `${c.rpcUrl}|${c.chainId}`;
  if (!cache || cache.key !== key) cache = { key, pub: makePublic(c.rpcUrl, c.chainId) };
  return cache.pub;
}

export async function borgRelayer() {
  const c = await borgConfig();
  const account = await relayerAccount();
  if (!account) throw new HttpError(503, "代送錢包尚未設定（管理後台 → Borg drone）");
  return createWalletClient({ account, chain: chainOf(c.rpcUrl, c.chainId), transport: http(c.rpcUrl, { timeout: 15_000 }) });
}
