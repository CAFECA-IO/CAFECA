import "server-only";
import { toHex, type Hex } from "viem";
import { deploymentTag } from "@/lib/config";
import { read, update, type AnchorJob, type AnchorRecord } from "../store";
import { activeAdapter } from "./evm-adapter";
import { historyRootOf, verifyHistory } from "./header";

/**
 * Info: (20261214 - Luphia)
 * 新的 CafecaAnchor 接續既有歷史（換鏈或鏈重置後）。
 *
 * header 鏈在鏈下決定、與鏈無關（header.ts）：重置前已上鏈的第 1～n 筆仍是有效歷史，
 * 新合約卻從第 0 筆開始，第 n+1 筆會因 SeqIdMismatch 一直失敗。
 * 這裡在新合約上呼叫 checkpoint(seqType, n, 第 n 筆 headerHash, 第 1～n 筆的 Merkle root)，之後照常從第 n+1 筆上鏈。
 * checkpoint 只能在序列尚未開始時使用（合約強制），所以重複呼叫不會改寫已開始的序列。
 *
 * worker 遇到「鏈上第 0 筆、待送第 n+1 筆」時自動執行（processOutbox）；
 * 也可由後台（/admin/chain）或 npm run chain:recover 先預覽再執行。
 */

export type CheckpointPlan = {
  seqType: string;
  /** Info: (20261214 - Luphia) 本機（鏈下）已上鏈紀錄的最後一筆 */
  localLast: number;
  /** Info: (20261214 - Luphia) 合約目前的進度 */
  chainHead: number;
  /** Info: (20261214 - Luphia) 等待上鏈的工作數 */
  pending: number;
  action: "none" | "checkpoint" | "blocked";
  headerHash?: Hex;
  historyRoot?: Hex;
  problem?: string;
};

type Src = { anchorOutbox?: AnchorJob[]; anchorRecords?: AnchorRecord[] };

/** Info: (20261214 - Luphia) 序列的已上鏈歷史（與 outbox.lastHeader 相同的範圍：同 seqType、同 chainId） */
function historyOf(s: Src, seqType: string, chainId: number) {
  return (s.anchorRecords ?? []).filter((r) => r.seqType === seqType && r.chainId === chainId);
}

export function seqTypesOf(s: Src): string[] {
  return [...new Set([...(s.anchorRecords ?? []).map((r) => r.seqType), ...(s.anchorOutbox ?? []).map((j) => j.seqType)])].sort();
}

/** Info: (20261214 - Luphia) 不碰鏈的部分：驗證本機歷史並算出 checkpoint 參數（給測試與預覽） */
export function localCheckpoint(s: Src, seqType: string, chainId: number) {
  const v = verifyHistory(seqType, historyOf(s, seqType, chainId));
  const pending = (s.anchorOutbox ?? []).filter((j) => j.seqType === seqType).sort((a, b) => a.seqId - b.seqId);
  if (!v.ok) return { ok: false as const, problem: v.problem, pending: pending.length };
  const headerHash = v.last ? v.headers[v.last - 1] : undefined;
  // Info: (20261214 - Luphia) 待送的第一筆必須正好接在歷史之後
  const first = pending[0];
  if (first && (first.seqId !== v.last + 1 || (v.last > 0 && first.prevHeaderHash.toLowerCase() !== headerHash!.toLowerCase())))
    return { ok: false as const, problem: `${seqType}：待送的第 ${first.seqId} 筆沒有接在本機歷史第 ${v.last} 筆之後`, pending: pending.length };
  return { ok: true as const, last: v.last, headerHash, historyRoot: v.last ? historyRootOf(v.headers) : undefined, headers: v.headers, pending: pending.length };
}

export async function planCheckpoints(): Promise<CheckpointPlan[]> {
  const adapter = activeAdapter();
  const s = await read();
  const out: CheckpointPlan[] = [];
  for (const seqType of seqTypesOf(s)) {
    const l = localCheckpoint(s, seqType, adapter.chainId);
    const head = adapter.configured() ? await adapter.head(seqType) : { seqId: -1, headerHash: "0x" as Hex };
    const base = { seqType, chainHead: head.seqId, pending: l.pending };
    if (!l.ok) {
      out.push({ ...base, localLast: 0, action: "blocked", problem: l.problem });
      continue;
    }
    const p = { ...base, localLast: l.last, headerHash: l.headerHash, historyRoot: l.historyRoot };
    if (head.seqId < 0) out.push({ ...p, action: "blocked", problem: "尚未部署 CafecaAnchor 或缺少上鏈金鑰" });
    else if (l.last === 0) out.push({ ...p, action: "none" });
    else if (head.seqId === 0) out.push({ ...p, action: "checkpoint" });
    else if (head.seqId <= l.last && head.headerHash.toLowerCase() !== l.headers[head.seqId - 1].toLowerCase())
      out.push({ ...p, action: "blocked", problem: `合約第 ${head.seqId} 筆的 header 與本機歷史不符，需人工確認` });
    else out.push({ ...p, action: "none" });
  }
  return out;
}

/** Info: (20261214 - Luphia) 對需要的序列送出 checkpoint；回傳每個序列的結果。only：只處理指定的序列 */
export async function runCheckpoints(who: string, only?: string): Promise<(CheckpointPlan & { txHash?: string; error?: string })[]> {
  const adapter = activeAdapter();
  const health = await adapter.health();
  if (!health.ok) throw new Error(`區塊鏈不可用：${health.error ?? "未知"}`);
  const out: (CheckpointPlan & { txHash?: string; error?: string })[] = [];
  for (const p of await planCheckpoints()) {
    if (only && p.seqType !== only) continue;
    if (p.action !== "checkpoint") {
      out.push(p);
      continue;
    }
    try {
      const meta = toHex(JSON.stringify({ v: 1, reason: "continue-history", seqType: p.seqType, records: p.localLast, by: who }));
      const txHash = await adapter.checkpoint({ seqType: p.seqType, seqId: p.localLast, headerHash: p.headerHash!, historyRoot: p.historyRoot!, meta });
      await update((s) => {
        (s.anchorCheckpoints ??= []).push({
          seqType: p.seqType,
          seqId: p.localLast,
          headerHash: p.headerHash!,
          historyRoot: p.historyRoot!,
          chainId: adapter.chainId,
          contract: adapter.contract() ?? "",
          deployment: deploymentTag(),
          txHash,
          at: Date.now(),
        });
      });
      console.log(`[anchor] ${p.seqType} 已在新合約接續第 ${p.localLast} 筆（${txHash}）`);
      out.push({ ...p, txHash });
    } catch (e) {
      out.push({ ...p, error: e instanceof Error ? e.message.split("\n")[0] : String(e) });
    }
  }
  return out;
}
