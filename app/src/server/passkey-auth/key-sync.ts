import "server-only";
import { getAddress, type Address, type Hex } from "viem";
import { dedicated, DEPLOYMENT } from "@/lib/config";
import { keyringValidatorAbi } from "@/lib/contracts/abis";
import { publicClient } from "../chain";
import { assertSameChain } from "../chain-guard";
import { queryEvents, syncIndex } from "../indexer";
import { read, update } from "../store";
import { ensureCurrent, isCurrentDirectory, putDirectoryKey, removeDirectoryKey } from "./key-directory";
import { revokeKeyFromChain, upsertKeyFromChain } from "./identities";
import { keyringFor, markKeyring2 } from "../keyring-gen";

/**
 * Info: (20261207 - Luphia)
 * 金鑰目錄同步：身分模組中唯一會讀區塊鏈的地方，而且只在背景執行。
 * 鏈不可用時同步失敗、目錄維持原狀，登入照常（以目錄中的金鑰驗證）。
 */

const MIN_INTERVAL_MS = dedicated ? 1_500 : process.env.CAFECA_STATION ? 10_000 : 30_000;
const CHAIN_TIMEOUT_MS = 5_000;
let running: Promise<void> | null = null;
let lastRun = 0;

function withTimeout<T>(p: Promise<T>, ms = CHAIN_TIMEOUT_MS): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("區塊鏈逾時")), ms))]);
}

/** Info: (20261207 - Luphia) 從鏈上讀一把金鑰寫進目錄；金鑰不存在時從目錄移除。鏈不可用時丟出錯誤 */
export async function learnKey(account: Address, keyId: Hex): Promise<boolean> {
  if (!DEPLOYMENT.deployed || !DEPLOYMENT.keyring) throw new Error("尚未部署 KeyringValidator");
  const keyring = await keyringFor(account);
  const k = await withTimeout(publicClient.readContract({ address: keyring, abi: keyringValidatorAbi, functionName: "getKey", args: [account, keyId] }));
  if (k.keyClass === 0) {
    await removeDirectoryKey(account, keyId);
    await revokeKeyFromChain(account, keyId);
    return false;
  }
  await putDirectoryKey(account, keyId, { qx: k.qx, qy: k.qy, rpIdHash: k.rpIdHash, keyClass: k.keyClass, addedAt: Number(k.addedAt) });
  // Info: (20261207 - Luphia) 身分登記（資料庫為準）：鏈上已有的金鑰補進身分
  await upsertKeyFromChain(account, keyId, { qx: k.qx, qy: k.qy, rpIdHash: k.rpIdHash, keyClass: k.keyClass, addedAt: Number(k.addedAt) });
  return true;
}

/** Info: (20261207 - Luphia) 重新讀取一個帳戶的全部金鑰（恢復、清除金鑰之後） */
async function relearnAccount(account: Address) {
  const keyring = await keyringFor(account);
  const ids = await withTimeout(publicClient.readContract({ address: keyring, abi: keyringValidatorAbi, functionName: "keysOf", args: [account] }));
  await removeDirectoryKey(account);
  await revokeKeyFromChain(account);
  for (const id of ids) await learnKey(account, id);
}

/** Info: (20261207 - Luphia) 依索引的鏈上事件更新目錄（背景呼叫；不阻擋登入） */
export function syncKeyDirectory(opts: { force?: boolean } = {}): Promise<void> {
  if (!DEPLOYMENT.deployed) return Promise.resolve();
  if (running) return running;
  if (!opts.force && Date.now() - lastRun < MIN_INTERVAL_MS) return Promise.resolve();
  lastRun = Date.now();
  running = (async () => {
    // Info: (20261214 - Luphia) 鏈已重置而部署檔還是舊的：不同步（新鏈上是空的，照讀會把目錄與身分的金鑰當成已移除）
    await assertSameChain();
    const head = await syncIndex({ force: opts.force }).catch(() => null);
    // Info: (20261214 - Luphia) 目錄屬於另一個部署（換鏈、鏈重置或重新部署）時清空、從頭同步
    if (!isCurrentDirectory(await read())) await update(ensureCurrent);
    // Info: (20261214 - Luphia) 同步進度超過索引高度（鏈被重置、舊部署沒有 genesisHash 可比對）：同樣作廢
    if (head !== null && (await read()).keyDirectorySync?.lastBlock !== undefined && (await read()).keyDirectorySync!.lastBlock > head)
      await update((s) => {
        s.keyDirectory = {};
        delete s.keyDirectorySync;
      });
    const st = await read();
    const from = st.keyDirectorySync?.lastBlock ?? -1;
    // Info: (20261207 - Luphia) queryEvents 由新到舊取；不設上限，再改成由舊到新處理
    const events = (
      await queryEvents({ names: ["KeyAdded", "KeyRemoved", "KeysWiped", "RecoveryExecuted", "Migrated"], afterBlock: from, limit: Number.MAX_SAFE_INTEGER })
    ).sort((x, y) => x.b - y.b || x.li - y.li);
    let last = from;
    for (const e of events) {
      const account = getAddress(e.a.account as string);
      if (e.e === "Migrated") {
        // Info: (20261211 - Luphia) 第一代身分安裝了 keyring2：之後以 keyring2 的金鑰為準
        await markKeyring2(account);
        await relearnAccount(account);
        last = Math.max(last, e.b);
        continue;
      }
      // Info: (20261211 - Luphia) 已改用 keyring2 的身分：忽略第一代的事件（遷移時加入封存金鑰、移除其餘金鑰）
      const src = e.c.toLowerCase();
      if (src === DEPLOYMENT.keyring.toLowerCase() && DEPLOYMENT.keyring2 && (await keyringFor(account)) !== DEPLOYMENT.keyring) {
        last = Math.max(last, e.b);
        continue;
      }
      if (e.e === "KeyAdded") await learnKey(account, e.a.keyId as Hex);
      else if (e.e === "KeyRemoved") {
        await removeDirectoryKey(account, e.a.keyId as Hex);
        await revokeKeyFromChain(account, e.a.keyId as Hex);
      }
      else await relearnAccount(account);
      last = Math.max(last, e.b);
    }
    // Info: (20261225 - Luphia) 已完整掃過且沒有事件的區塊也算進度。索引未確認時絕不前移。
    if (head !== null) last = Math.max(last, head);
    if (last > from) {
      await update((s) => {
        ensureCurrent(s);
        s.keyDirectorySync = { lastBlock: last, at: Date.now() };
      });
    }
  })()
    .catch((e) => console.warn("[key-sync] 同步失敗（鏈可能不可用，登入不受影響）：", e instanceof Error ? e.message : e))
    .finally(() => {
      running = null;
    });
  return running;
}
