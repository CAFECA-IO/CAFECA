import type { Hex } from "viem";

/**
 * Info: (20261207 - Luphia)
 * 區塊鏈轉接層（計畫 A-1、M-1）：上鏈只經過這個介面，換鏈時只需新增一個實作。
 * 只有 server/anchor 與稽核、存證模組可以使用；身分模組禁止引用（見 eslint.config.mjs）。
 */
export type AnchorSubmission = { seqType: string; seqId: number; root: Hex; prevHeaderHash: Hex; meta: Hex };

export interface ChainAdapter {
  /** Info: (20261207 - Luphia) 鏈的識別（寫進 anchor 紀錄與收據） */
  readonly chainId: number;
  readonly name: string;
  /** Info: (20261207 - Luphia) 交易在區塊鏈瀏覽器的網址 */
  txUrl(hash: Hex): string;
  /** Info: (20261207 - Luphia) 是否已設定好可以上鏈（合約已部署、有上鏈金鑰） */
  configured(): boolean;
  /** Info: (20261207 - Luphia) 健康檢查：RPC 可連、chainId 相符 */
  health(): Promise<{ ok: boolean; block?: number; error?: string }>;
  /** Info: (20261207 - Luphia) 合約目前的序列進度 */
  head(seqType: string): Promise<{ seqId: number; headerHash: Hex }>;
  /** Info: (20261207 - Luphia) 送出上鏈交易（不等待確認） */
  submit(s: AnchorSubmission): Promise<Hex>;
  /** Info: (20261214 - Luphia) 目前使用的存證合約地址（沒有時為 undefined） */
  contract(): string | undefined;
  /**
   * Info: (20261214 - Luphia)
   * 新合約從既有歷史接續（只能在序列尚未開始時；換鏈或鏈重置後）。等待確認後回傳交易雜湊。
   * headerHash：既有歷史第 seqId 筆的 headerHash；historyRoot：第 1～seqId 筆 headerHash 的 Merkle root。
   */
  checkpoint(c: { seqType: string; seqId: number; headerHash: Hex; historyRoot: Hex; meta: Hex }): Promise<Hex>;
  /** Info: (20261207 - Luphia) 查交易結果 */
  receipt(hash: Hex): Promise<{ status: "pending" | "success" | "reverted"; block?: number }>;
}
