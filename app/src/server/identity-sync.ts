import "server-only";
import { getAddress, type Address } from "viem";
import { DEPLOYMENT, deploymentTag, IdentityReason, IdentityStatus } from "@/lib/config";
import { publicClient } from "./chain";
import { assertSameChain } from "./chain-guard";
import { indexedHead, queryEvents, syncIndex } from "./indexer";
import { attestIdentity, changeIdentityStatus, claimsRootOf, identityState } from "./identity";
import { read, update } from "./store";

/** Info: (20260929 - Luphia) 恢復請求時重新驗證的案件，在這段時間內執行恢復才算數（時間鎖 48 小時／有卡 7 天，再留緩衝） */
const REVERIFY_WINDOW_MS = 14 * 24 * 3600 * 1000;

let running: Promise<SyncResult> | null = null;
let lastRun = 0;

export type SyncResult = { from: number; to: number; processed: { account: Address; action: "reattest" | "suspend" | "skip"; tx?: string }[] };

/**
 * Info: (20260929 - Luphia)
 * 身分恢復之後的證明處理（規格 §16.2）：
 * - 恢復請求時已重新即時拍證件＋6 動作活體，且後台確認是同一人 → 以該案件重新簽發 v2 證明（nonce 遞增）
 * - 找不到有效的重新驗證 → 暫停（REASON_RECOVERED），使用者到 /kyc 重新驗證後自動解除
 * 依賴方可同時監聽 RecoveryValidator.RecoveryExecuted 與 IdentityRegistry 的事件。
 * 可重複呼叫（每個事件只處理一次），由恢復頁面在執行恢復後觸發，也可由排程定期呼叫 POST /api/identity/sync。
 */
export function syncRecoveries(): Promise<SyncResult> {
  if (running) return running;
  if (Date.now() - lastRun < 5_000) return Promise.resolve({ from: 0, to: 0, processed: [] });
  running = run().finally(() => {
    running = null;
    lastRun = Date.now();
  });
  return running;
}

async function run(): Promise<SyncResult> {
  if (!DEPLOYMENT.identityRegistry) return { from: 0, to: 0, processed: [] };
  await assertSameChain();
  const s = await read();
  // Info: (20261214 - Luphia) 進度屬於其他部署（鏈重置後同 chainId、同地址）時從 startBlock 重新掃描；已處理的事件會因鏈上狀態而跳過
  let sync = s.identitySync?.deployment === deploymentTag() ? s.identitySync : undefined;
  // Info: (20260929 - Luphia) 伺服器事件索引（P0-d）：只處理索引已同步到的區塊
  const head = await syncIndex({ force: true }).catch(() => indexedHead() ?? (sync?.lastBlock ?? DEPLOYMENT.startBlock - 1));
  // Info: (20261214 - Luphia) 進度超過索引高度（鏈被重置、舊部署沒有 genesisHash）也作廢
  if (sync && sync.lastBlock > head) sync = undefined;
  const from = (sync?.lastBlock ?? DEPLOYMENT.startBlock - 1) + 1;
  const processed: SyncResult["processed"] = [];
  let done = from - 1;
  const recs = [DEPLOYMENT.recovery, ...(DEPLOYMENT.recovery2 ? [DEPLOYMENT.recovery2] : [])];
  const logs = (await Promise.all(recs.map((c) => queryEvents({ names: ["RecoveryExecuted"], contract: c, afterBlock: from - 1, limit: 10_000 }))))
    .flat()
    .filter((l) => l.b <= head)
    .sort((a, b) => a.b - b.b || a.li - b.li);
  for (const l of logs) {
    const account = getAddress(String(l.a.account));
    const block = l.b;
    const r = await handleRecovery(account, block);
    processed.push({ account, ...r });
    await update((st) => {
      st.identitySync = {
        deployment: deploymentTag(),
        lastBlock: block - 1, // Info: (20260929 - Luphia) 同一區塊內的其他事件下次還會被掃到；已處理的會因狀態而跳過
        log: [...(st.identitySync?.log ?? []), { account, block, ...r, at: Date.now() }].slice(-200),
      };
    });
  }
  done = Math.max(done, head);
  await update((st) => {
    st.identitySync = { lastBlock: done, deployment: deploymentTag(), log: st.identitySync?.log ?? [] };
  });
  return { from, to: done, processed };
}

async function handleRecovery(account: Address, block: number): Promise<{ action: "reattest" | "suspend" | "skip"; tx?: string }> {
  const st = await identityState(account);
  if (!st || st.status === IdentityStatus.NONE || st.status === IdentityStatus.REVOKED) return { action: "skip" };
  // Info: (20260929 - Luphia) 同一次恢復已處理過：證明是在恢復之後才簽發的
  const blk = await publicClient.getBlock({ blockNumber: BigInt(block) });
  if (st.issuedAt >= Number(blk.timestamp) || st.status === IdentityStatus.SUSPENDED) return { action: "skip" };

  const rec = Object.entries((await read()).kyc).find(([k]) => k.toLowerCase() === account.toLowerCase())?.[1];
  const recent = rec?.cases
    ?.filter((c) => c.purpose === "recover" && c.status === "approved" && c.checks.sameSubject?.ok)
    .filter((c) => Number(blk.timestamp) * 1000 - c.createdAt < REVERIFY_WINDOW_MS && c.createdAt <= Number(blk.timestamp) * 1000)
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  if (recent) {
    const r = await attestIdentity(account, {
      subjectType: st.subjectType as 0 | 1,
      level: 2,
      claimsRoot: claimsRootOf(recent),
      expiry: Math.floor(Date.now() / 1000) + 365 * 86400,
      jurisdiction: "TW",
    }, { expectedNonce: st.nonce });
    return { action: "reattest", tx: r.v2Tx };
  }
  const tx = await changeIdentityStatus(account, "suspend", IdentityReason.RECOVERED);
  return { action: "suspend", tx: tx ?? undefined };
}
