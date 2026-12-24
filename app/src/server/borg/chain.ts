import "server-only";
import { chainTransport } from "@/server/borg-node";
import { BaseError, createPublicClient, createWalletClient, defineChain, formatEther } from "viem";
import { HttpError } from "../session";
import { borgConfig } from "./config";
import { relayerAccount } from "./keys";

/**
 * Info: (20261210 - Luphia)
 * BorgChain 用戶端（只給 server/borg 使用；ADR-15）。
 * 代送錢包只付主人合約的部署與代送手續費，與存證用的上鏈錢包分開。
 */
let cache: { key: string; pub: ReturnType<typeof makePublic> } | null = null;

function chainOf(rpcUrl: string, chainId: number) {
  return defineChain({ id: chainId, name: "BorgChain", nativeCurrency: { name: "BOLT", symbol: "BOLT", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
}

function makePublic(rpcUrl: string, chainId: number) {
  return createPublicClient({ chain: chainOf(rpcUrl, chainId), transport: chainTransport(rpcUrl, { timeout: 15_000 }) });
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
  if (!account) throw new HttpError(503, "代送錢包尚未設定（管理後台 → 區塊鏈智能代理）");
  return createWalletClient({ account, chain: chainOf(c.rpcUrl, c.chainId), transport: chainTransport(c.rpcUrl, { timeout: 15_000 }) });
}

/**
 * Info: (20261210 - Luphia)
 * 把 viem 的鏈上錯誤轉成簡短的中文訊息（完整內容只寫到伺服器 log）。
 * admin：可以說明代送錢包的狀況；member：不透露營運錢包細節。
 */
export function chainError(e: unknown, what: string, audience: "admin" | "member" = "member"): HttpError {
  if (e instanceof HttpError) return e;
  const b = e instanceof BaseError ? e : null;
  const text = b ? [b.shortMessage, b.details, ...(b.metaMessages ?? [])].join(" ") : String((e as Error)?.message ?? e);
  console.error(`[borg] ${what}失敗`, b?.shortMessage ?? text.slice(0, 500));
  const displayBolt = (wei: string) => `${Number(formatEther(BigInt(wei))).toPrecision(3)} BOLT`;
  const lack = /LackOfFundForMaxFee \{ fee: (\d+), balance: (\d+)/.exec(text);
  if (lack || /insufficient funds/i.test(text)) {
    if (audience === "member") return new HttpError(503, `${what}暫時無法完成：服務代付手續費的額度不足，已通知管理者，請稍後再試`);
    return new HttpError(
      409,
      lack
        ? `${what}失敗：代送錢包 BOLT 不足，需要約 ${displayBolt(lack[1])}，目前 ${displayBolt(lack[2])}。請先從營運金庫轉入 BOLT。`
        : `${what}失敗：代送錢包 BOLT 不足，請先從營運金庫轉入 BOLT。`,
    );
  }
  if (/timed? ?out|HttpRequestError|fetch failed|ECONNREFUSED|ENOTFOUND/i.test(text)) return new HttpError(502, `${what}失敗：無法連線到區塊鏈節點，請稍後再試`);
  if (/nonce too low|replacement transaction|already known/i.test(text)) return new HttpError(409, `${what}失敗：前一筆交易還在處理，請稍後再試`);
  if (/execution reverted/i.test(text)) return new HttpError(400, `${what}失敗：合約拒絕這筆交易${b?.shortMessage ? `（${b.shortMessage.slice(0, 120)}）` : ""}`);
  return new HttpError(502, `${what}失敗：${(b?.shortMessage ?? text).split("\n")[0].slice(0, 160)}`);
}
