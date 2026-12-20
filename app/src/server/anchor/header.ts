import { encodeAbiParameters, keccak256, toBytes, type Hex } from "viem";

/**
 * Info: (20261207 - Luphia)
 * 與 CafecaAnchor.headerHashOf 相同的 header 雜湊（不含 chainId：換鏈時同一份歷史雜湊相同）。
 * 平台先在鏈下算好整條 header 鏈並保存（唯一真實來源），上鏈只是見證。
 */
export const HEADER_TAG = keccak256(toBytes("CAFECA_ANCHOR_HEADER_V1"));
export const ZERO32 = `0x${"0".repeat(64)}` as Hex;

export function seqTypeId(seqType: string): Hex {
  return keccak256(toBytes(seqType));
}

export function headerHashOf(seqType: string, seqId: number, root: Hex, prevHeaderHash: Hex, meta: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint64" }, { type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }],
      [HEADER_TAG, seqTypeId(seqType), BigInt(seqId), root, prevHeaderHash, keccak256(meta)],
    ),
  );
}

/**
 * Info: (20261214 - Luphia)
 * 歷史 Merkle root（CafecaAnchor.checkpoint 的 historyRoot）：葉子是第 1～n 筆的 headerHash（依 seqId 排序），
 * 兩兩排序後 keccak256（與 OpenZeppelin MerkleProof 相同），奇數個時最後一個與自己配對。
 * headerHash 本身已包含 seqId 與前一筆的雜湊，所以葉子順序不影響可驗證性。
 */
export function historyRootOf(headers: Hex[]): Hex {
  if (!headers.length) return ZERO32;
  let level = headers.map((h) => h.toLowerCase() as Hex);
  while (level.length > 1) {
    const next: Hex[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const [a, b] = [level[i], level[i + 1] ?? level[i]];
      next.push(keccak256((a < b ? `${a}${b.slice(2)}` : `${b}${a.slice(2)}`) as Hex));
    }
    level = next;
  }
  return level[0];
}

export type HeaderLike = { seqId: number; root: string; meta?: string; headerHash: string };

/**
 * Info: (20261214 - Luphia)
 * 驗證一段 header 鏈：第 1～n 筆連續、每筆的 headerHash 都能由 (root, 前一筆 headerHash, meta) 重算。
 * 同一個 seqId 有多筆時（同一份歷史上過多條鏈）取 headerHash 相同的任一筆。
 */
export function verifyHistory(seqType: string, items: HeaderLike[]): { ok: true; last: number; headers: Hex[] } | { ok: false; problem: string } {
  const bySeq = new Map<number, HeaderLike>();
  for (const x of items) if (!bySeq.has(x.seqId)) bySeq.set(x.seqId, x);
  const n = bySeq.size ? Math.max(...bySeq.keys()) : 0;
  const headers: Hex[] = [];
  let prev = ZERO32;
  for (let i = 1; i <= n; i++) {
    const x = bySeq.get(i);
    if (!x) return { ok: false, problem: `${seqType}：缺少第 ${i} 筆紀錄（共 ${n} 筆）` };
    const h = headerHashOf(seqType, i, x.root as Hex, prev, (x.meta ?? "0x") as Hex);
    if (h.toLowerCase() !== x.headerHash.toLowerCase()) return { ok: false, problem: `${seqType}：第 ${i} 筆的 headerHash 無法重算（紀錄可能被改動）` };
    headers.push(h);
    prev = h;
  }
  return { ok: true, last: n, headers };
}
