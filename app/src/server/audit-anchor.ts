import "server-only";
import { decodeAbiParameters, encodeAbiParameters, type Hex } from "viem";
import { DEPLOYMENT } from "@/lib/config";
import { auditAnchorAbi } from "@/lib/contracts/abis";
import { readAuditEntries, verifyAudit, writeAudit } from "./audit";
import { operatorTx, publicClient } from "./chain";
import { read, update } from "./store";
import { anchorStatus, enqueueAnchor, processOutbox } from "./anchor/outbox";

/**
 * Info: (20261207 - Luphia)
 * 新流程（計畫 A-2）：部署了 CafecaAnchor 時，稽核紀錄改為排入上鏈佇列（seqType "audit"），
 * root＝第 count 筆的 hash、meta＝abi.encode(count)。鏈不可用時只會延後上鏈，不會失敗。
 * 沒有 CafecaAnchor 時沿用舊的 AuditAnchor 直接上鏈。
 */
const AUDIT_SEQ = "audit";

async function enqueueAuditAnchor(who: string, count: number, head: string) {
  const s = await read();
  const latest = [...(s.anchorOutbox ?? []), ...(s.anchorRecords ?? [])]
    .filter((x) => x.seqType === AUDIT_SEQ)
    .reduce<{ seqId: number; meta?: string } | null>((m, x) => (!m || x.seqId > m.seqId ? x : m), null);
  const lastCount = latest?.meta ? Number(decodeAbiParameters([{ type: "uint64" }], latest.meta as Hex)[0]) : 0;
  if (count <= lastCount) return { skipped: "沒有新的紀錄" };
  const job = await enqueueAnchor(AUDIT_SEQ, `0x${head}` as Hex, encodeAbiParameters([{ type: "uint64" }], [BigInt(count)]));
  await writeAudit({ who, action: "audit.anchor.queued", count, head, seqId: job.seqId, headerHash: job.headerHash });
  void processOutbox();
  return { queued: true, seqId: job.seqId, count, headerHash: job.headerHash };
}

/**
 * Info: (20260930 - Luphia)
 * 稽核紀錄每日上鏈（規格 §16.6 P3-A6）：把 (筆數, 最新 hash) 寫進 AuditAnchor。
 * hash 鏈本身只能證明「沒有被改一筆」；有了鏈上錨點，連整份重寫（重新計算所有 hash）也驗得出來：
 * 第 count 筆的 hash 必須等於當天上鏈的 head。
 */

export async function anchorAudit(who: string) {
  const addr = DEPLOYMENT.auditAnchor;
  if (!DEPLOYMENT.cafecaAnchor && !addr) return { skipped: "尚未部署 CafecaAnchor" };
  const v = await verifyAudit();
  if (!v.ok) {
    await writeAudit({ who, action: "audit.anchor.refused", brokenAt: v.brokenAt, reason: v.reason });
    return { refused: `稽核紀錄 hash 鏈斷裂（第 ${v.brokenAt} 筆），不上鏈` };
  }
  if (DEPLOYMENT.cafecaAnchor) return enqueueAuditAnchor(who, v.count, v.head);
  if (!addr) return { skipped: "尚未部署 AuditAnchor" };
  const last = Number(await publicClient.readContract({ address: addr, abi: auditAnchorAbi, functionName: "lastCount" }));
  if (v.count <= last) return { skipped: "沒有新的紀錄" };
  const rc = await operatorTx({ address: addr, abi: auditAnchorAbi, functionName: "anchor", args: [`0x${v.head}` as Hex, BigInt(v.count)] } as never);
  const a = { count: v.count, head: v.head, tx: rc.transactionHash, block: Number(rc.blockNumber), at: Date.now() };
  await update((s) => {
    s.auditAnchors ??= [];
    s.auditAnchors.push(a);
  });
  await writeAudit({ who, action: "audit.anchor", count: a.count, head: a.head, tx: a.tx });
  return a;
}

/** Info: (20260930 - Luphia) 以鏈上的 Anchored 事件核對目前的稽核紀錄（最近 30 次） */
export async function verifyAnchors() {
  if (DEPLOYMENT.cafecaAnchor) return verifyQueuedAnchors();
  const addr = DEPLOYMENT.auditAnchor;
  if (!addr) return { deployed: false as const, anchors: [], ok: true };
  const entries = await readAuditEntries();
  const list = ((await read()).auditAnchors ?? []).slice(-30);
  const anchors = [];
  let ok = true;
  for (const a of list) {
    let onchain: { head: string; count: number } | null = null;
    try {
      const r = await publicClient.getTransactionReceipt({ hash: a.tx as Hex });
      const log = r.logs.find((l) => l.address.toLowerCase() === addr.toLowerCase());
      if (log) onchain = { head: log.topics[1]!.slice(2), count: Number(BigInt(log.data.slice(0, 66))) };
    } catch {
      onchain = null;
    }
    const local = entries[a.count - 1]?.hash ?? null;
    const match = !!onchain && onchain.count === a.count && onchain.head === local;
    if (!match) ok = false;
    anchors.push({ ...a, onchain: !!onchain, match });
  }
  const lastCount = Number(await publicClient.readContract({ address: addr, abi: auditAnchorAbi, functionName: "lastCount" }).catch(() => 0n));
  return { deployed: true as const, address: addr, lastCount, anchors: anchors.reverse(), ok };
}


/**
 * Info: (20261207 - Luphia)
 * CafecaAnchor 流程的核對：以鏈下保存的 header 紀錄比對目前的稽核紀錄（不需要連線區塊鏈），
 * 並回報上鏈佇列狀態。鏈不可用時 status.health 為 delayed／warn／critical，但 ok 仍只代表「紀錄未被改寫」。
 */
async function verifyQueuedAnchors() {
  const entries = await readAuditEntries();
  const s = await read();
  const status = await anchorStatus();
  const records = (s.anchorRecords ?? []).filter((r) => r.seqType === AUDIT_SEQ).slice(-30);
  let ok = true;
  const anchors = records.map((r) => {
    const count = r.meta ? Number(decodeAbiParameters([{ type: "uint64" }], r.meta as Hex)[0]) : 0;
    const local = entries[count - 1]?.hash ?? null;
    const match = !!local && `0x${local}`.toLowerCase() === r.root.toLowerCase();
    if (!match) ok = false;
    return { count, head: r.root.slice(2), tx: r.txHash, block: r.block, at: r.anchoredAt, onchain: true, match };
  });
  const lastCount = anchors.length ? anchors[anchors.length - 1].count : 0;
  return { deployed: true as const, address: DEPLOYMENT.cafecaAnchor, lastCount, anchors: anchors.reverse(), ok, status };
}
