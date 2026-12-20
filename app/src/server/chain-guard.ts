import "server-only";
import { DEPLOYMENT } from "@/lib/config";
import { publicClient } from "./chain";

/**
 * Info: (20261214 - Luphia)
 * 鏈重置偵測：鏈重置後 chainId 不變、CREATE3 合約地址也相同，只有創世區塊不同。
 * 部署檔記錄了部署時的創世區塊雜湊（genesisHash，npm run deploy 自動寫入）；
 * 與鏈上不符時代表 CAFECA_DEPLOYMENT 指向重置前的鏈：索引、金鑰目錄同步與上鏈都暫停，
 * 避免把新鏈上的空狀態當成真實狀態，或把交易送進地址相同、內容不同的合約。
 * 舊部署沒有 genesisHash 時不檢查。
 */

export type GenesisCheck = { ok: boolean; expected?: string; actual?: string; error?: string };

const OK_TTL_MS = 10 * 60_000;
const FAIL_TTL_MS = 60_000;
let cache: { at: number; ttl: number; r: GenesisCheck } | null = null;

export async function checkGenesis(opts: { force?: boolean } = {}): Promise<GenesisCheck> {
  const expected = DEPLOYMENT.genesisHash?.toLowerCase();
  if (!expected) return { ok: true };
  if (!opts.force && cache && Date.now() - cache.at < cache.ttl) return cache.r;
  let r: GenesisCheck;
  try {
    const actual = (await publicClient.getBlock({ blockNumber: 0n })).hash?.toLowerCase();
    r =
      actual === expected
        ? { ok: true, expected, actual }
        : { ok: false, expected, actual, error: `鏈已重置：創世區塊 ${actual} 與部署檔的 ${expected} 不符，請重新部署合約並在管理後台更新合約地址` };
  } catch (e) {
    // Info: (20261214 - Luphia) RPC 不可用不是重置：交給各模組原本的重試處理
    return { ok: true, expected, error: e instanceof Error ? e.message.split("\n")[0] : String(e) };
  }
  if (!r.ok) console.error(`[CAFECA] ${r.error}`);
  cache = { at: Date.now(), ttl: r.ok ? OK_TTL_MS : FAIL_TTL_MS, r };
  return r;
}

/** Info: (20261214 - Luphia) 鏈已重置時丟出錯誤（索引、同步、上鏈前呼叫） */
export async function assertSameChain(): Promise<void> {
  const r = await checkGenesis();
  if (!r.ok) throw new Error(r.error);
}
