import "server-only";
import { randomUUID } from "crypto";
import type { Hex } from "viem";
import { deploymentTag } from "@/lib/config";
import { read, update, type AnchorJob, type AnchorRecord } from "../store";
import { runCheckpoints } from "./checkpoint";
import { activeAdapter } from "./evm-adapter";
import { headerHashOf, ZERO32 } from "./header";

/**
 * Info: (20261207 - Luphia)
 * 上鏈排隊（計畫 A-2～A-5）：
 * - 先在鏈下決定 seqId 與 header 鏈並保存，再交給 worker 依序送出；
 * - 鏈不可用時工作留在佇列、以指數退避重試，服務本身不受影響（只顯示「上鏈延遲」）；
 * - 鏈恢復後依 seqId 順序補送。
 */

const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 60 * 60_000;
const PENDING_RESEND_MS = 2 * 60_000;
export const DELAY_WARN_MS = 6 * 3600_000;
export const DELAY_CRITICAL_MS = 24 * 3600_000;

function lastHeader(s: { anchorOutbox?: AnchorJob[]; anchorRecords?: AnchorRecord[] }, seqType: string, chainId: number) {
  const q = (s.anchorOutbox ?? []).filter((j) => j.seqType === seqType);
  if (q.length) {
    const j = q.reduce((a, b) => (b.seqId > a.seqId ? b : a));
    return { seqId: j.seqId, headerHash: j.headerHash as Hex };
  }
  const r = (s.anchorRecords ?? []).filter((x) => x.seqType === seqType && x.chainId === chainId);
  if (r.length) {
    const x = r.reduce((a, b) => (b.seqId > a.seqId ? b : a));
    return { seqId: x.seqId, headerHash: x.headerHash as Hex };
  }
  return { seqId: 0, headerHash: ZERO32 };
}

/** Info: (20261207 - Luphia) 排入一筆上鏈工作；回傳鏈下算好的 header（可立即寫進收據） */
export async function enqueueAnchor(seqType: string, root: Hex, meta: Hex = "0x"): Promise<AnchorJob> {
  const chainId = activeAdapter().chainId;
  return update((s) => {
    const prev = lastHeader(s, seqType, chainId);
    const seqId = prev.seqId + 1;
    const job: AnchorJob = {
      id: randomUUID(),
      seqType,
      seqId,
      root,
      meta,
      prevHeaderHash: prev.headerHash,
      headerHash: headerHashOf(seqType, seqId, root, prev.headerHash, meta),
      createdAt: Date.now(),
      attempts: 0,
      nextAttemptAt: 0,
    };
    (s.anchorOutbox ??= []).push(job);
    return job;
  });
}

async function patchJob(id: string, fn: (j: AnchorJob) => void) {
  await update((s) => {
    const j = s.anchorOutbox?.find((x) => x.id === id);
    if (j) fn(j);
  });
}

async function fail(j: AnchorJob, error: string) {
  await patchJob(j.id, (x) => {
    x.attempts += 1;
    x.failedDeployment = deploymentTag();
    x.lastError = error.slice(0, 300);
    x.nextAttemptAt = Date.now() + Math.min(RETRY_BASE_MS * 2 ** Math.min(x.attempts, 10), RETRY_MAX_MS);
    delete x.pendingTx;
  });
}

async function complete(j: AnchorJob, txHash: string, block: number, chainId: number) {
  const contract = activeAdapter().contract();
  await update((s) => {
    s.anchorOutbox = (s.anchorOutbox ?? []).filter((x) => x.id !== j.id);
    (s.anchorRecords ??= []).push({
      seqType: j.seqType,
      seqId: j.seqId,
      root: j.root,
      meta: j.meta,
      headerHash: j.headerHash,
      chainId,
      ...(contract ? { contract } : {}),
      deployment: deploymentTag(),
      txHash,
      block,
      anchoredAt: Date.now(),
    });
  });
}

let running: Promise<unknown> | null = null;

/** Info: (20261207 - Luphia) 處理佇列：每個序列一次只送最前面一筆，確保順序 */
export function processOutbox(): Promise<unknown> {
  if (running) return running;
  running = (async () => {
    const adapter = activeAdapter();
    if (!adapter.configured()) return { skipped: "尚未部署 CafecaAnchor 或缺少上鏈金鑰" };
    const jobs = (await read()).anchorOutbox ?? [];
    const firsts = new Map<string, AnchorJob>();
    for (const j of jobs) {
      const f = firsts.get(j.seqType);
      if (!f || j.seqId < f.seqId) firsts.set(j.seqType, j);
    }
    for (const j of firsts.values()) {
      try {
        if (j.pendingTx) {
          const r = await adapter.receipt(j.pendingTx.hash as Hex);
          if (r.status === "success") {
            await complete(j, j.pendingTx.hash, r.block ?? 0, adapter.chainId);
            continue;
          }
          if (r.status === "pending" && Date.now() - j.pendingTx.sentAt < PENDING_RESEND_MS) continue;
          if (r.status === "reverted") {
            // Info: (20261207 - Luphia) 可能已由先前的交易上鏈：以鏈上進度確認
            const h = await adapter.head(j.seqType);
            if (h.seqId >= j.seqId) {
              await complete(j, j.pendingTx.hash, r.block ?? 0, adapter.chainId);
              continue;
            }
            await fail(j, "上鏈交易失敗");
            continue;
          }
        }
        // Info: (20261214 - Luphia) 退避期間內不重試；但部署已更新（例如鏈重置後重新部署）時立即重試
        if (Date.now() < j.nextAttemptAt && (!j.failedDeployment || j.failedDeployment === deploymentTag())) continue;
        const health = await adapter.health();
        if (!health.ok) {
          await fail(j, `區塊鏈不可用：${health.error ?? "未知"}`);
          continue;
        }
        const h = await adapter.head(j.seqType);
        if (h.seqId >= j.seqId) {
          // Info: (20261207 - Luphia) 鏈上已經有這筆（例如前一次送出後程式重啟）：核對 header 後視為完成
          if (h.seqId === j.seqId && h.headerHash.toLowerCase() !== j.headerHash.toLowerCase()) {
            await fail(j, `鏈上第 ${j.seqId} 筆 header 與鏈下不符，需人工確認`);
            continue;
          }
          await complete(j, j.pendingTx?.hash ?? "", 0, adapter.chainId);
          continue;
        }
        if (h.seqId === 0 && j.seqId > 1 && process.env.ANCHOR_AUTO_CHECKPOINT !== "off") {
          // Info: (20261214 - Luphia) 新合約（換鏈或鏈重置後重新部署）：先以 checkpoint 接續本機已驗證的歷史，下一輪再送這筆
          const [r] = await runCheckpoints("worker", j.seqType);
          if (r?.txHash) continue;
          await fail(j, r?.error ?? r?.problem ?? `新合約尚未接續第 ${j.seqId - 1} 筆之前的歷史，需人工確認`);
          continue;
        }
        if (h.seqId !== j.seqId - 1) {
          await fail(j, `鏈上進度為第 ${h.seqId} 筆，與待送的第 ${j.seqId} 筆不連續，需人工確認`);
          continue;
        }
        const hash = await adapter.submit({ seqType: j.seqType, seqId: j.seqId, root: j.root as Hex, prevHeaderHash: j.prevHeaderHash as Hex, meta: j.meta as Hex });
        await patchJob(j.id, (x) => {
          x.pendingTx = { chainId: adapter.chainId, hash, sentAt: Date.now() };
        });
      } catch (e) {
        await fail(j, e instanceof Error ? e.message.split("\n")[0] : String(e));
      }
    }
    return { processed: firsts.size };
  })().finally(() => {
    running = null;
  });
  return running;
}

export type AnchorHealth = "ok" | "delayed" | "warn" | "critical" | "not-configured";

/** Info: (20261207 - Luphia) 上鏈狀態：鏈不可用只會讓狀態變成「延遲」，不影響帳號與服務（計畫 A-3、A-4） */
export async function anchorStatus() {
  const adapter = activeAdapter();
  const s = await read();
  const q = s.anchorOutbox ?? [];
  const oldest = q.reduce<number | null>((m, j) => (m === null || j.createdAt < m ? j.createdAt : m), null);
  const ageMs = oldest === null ? 0 : Date.now() - oldest;
  const health: AnchorHealth = !adapter.configured()
    ? "not-configured"
    : q.length === 0
      ? "ok"
      : ageMs >= DELAY_CRITICAL_MS
        ? "critical"
        : ageMs >= DELAY_WARN_MS
          ? "warn"
          : ageMs >= 3600_000
            ? "delayed"
            : "ok";
  return {
    chain: { id: adapter.chainId, name: adapter.name },
    health,
    pending: q.length,
    oldestPendingAgeMs: ageMs,
    lastError: q.find((j) => j.lastError)?.lastError ?? null,
    recent: (s.anchorRecords ?? []).slice(-20).reverse().map((r) => ({ ...r, url: r.txHash ? adapter.txUrl(r.txHash as Hex) : null })),
  };
}
