import type { Hex } from "viem";

/**
 * 區塊鏈轉接層（計畫 A-1、M-1）：上鏈只經過這個介面，換鏈時只需新增一個實作。
 * 只有 server/anchor 與稽核、存證模組可以使用；身分模組禁止引用（見 eslint.config.mjs）。
 */
export type AnchorSubmission = { seqType: string; seqId: number; root: Hex; prevHeaderHash: Hex; meta: Hex };

export interface ChainAdapter {
  /** 鏈的識別（寫進 anchor 紀錄與收據） */
  readonly chainId: number;
  readonly name: string;
  /** 交易在區塊鏈瀏覽器的網址 */
  txUrl(hash: Hex): string;
  /** 是否已設定好可以上鏈（合約已部署、有上鏈金鑰） */
  configured(): boolean;
  /** 健康檢查：RPC 可連、chainId 相符 */
  health(): Promise<{ ok: boolean; block?: number; error?: string }>;
  /** 合約目前的序列進度 */
  head(seqType: string): Promise<{ seqId: number; headerHash: Hex }>;
  /** 送出上鏈交易（不等待確認） */
  submit(s: AnchorSubmission): Promise<Hex>;
  /** 查交易結果 */
  receipt(hash: Hex): Promise<{ status: "pending" | "success" | "reverted"; block?: number }>;
}
