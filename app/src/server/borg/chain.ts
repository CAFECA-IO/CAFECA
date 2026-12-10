import "server-only";
import { createPublicClient, createWalletClient, defineChain, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { HttpError } from "../session";
import { borgConfig } from "./config";

/**
 * BorgChain 用戶端（只給 server/borg 使用；ADR-15）。
 * 代送錢包（BORG_RELAYER_KEY）只付主人合約的部署與代送手續費，與存證用的上鏈錢包分開。
 */
let cache: { key: string; pub: ReturnType<typeof makePublic> } | null = null;

function chain() {
  const c = borgConfig();
  return defineChain({ id: c.chainId, name: "BorgChain", nativeCurrency: { name: "nanite", symbol: "NANITE", decimals: 18 }, rpcUrls: { default: { http: [c.rpcUrl] } } });
}

function makePublic() {
  return createPublicClient({ chain: chain(), transport: http(borgConfig().rpcUrl, { timeout: 15_000 }) });
}

export function borgPublic() {
  const key = `${borgConfig().rpcUrl}|${borgConfig().chainId}`;
  if (!cache || cache.key !== key) cache = { key, pub: makePublic() };
  return cache.pub;
}

export function borgRelayer() {
  const pk = process.env.BORG_RELAYER_KEY?.trim() as Hex | undefined;
  if (!pk || !/^0x[0-9a-fA-F]{64}$/.test(pk)) throw new HttpError(503, "缺少代送錢包金鑰（BORG_RELAYER_KEY）");
  return createWalletClient({ account: privateKeyToAccount(pk), chain: chain(), transport: http(borgConfig().rpcUrl, { timeout: 15_000 }) });
}
