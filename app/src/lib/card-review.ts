import { formatUnits, maxUint256, zeroAddress, zeroHash } from "viem";
import { NETWORK, OP_KIND_LABEL } from "./config";
import type { TxSummary } from "./userop";

export type ReviewPage = {
  operation: number;
  title: string;
  network: string;
  warn: boolean;
  field: string;
  value: string;
};

const partyLabels: Record<number, string> = {
  0: "合約", 1: "收款地址", 2: "被授權地址", 3: "帳戶", 4: "帳戶", 5: "帳戶",
  11: "操作者", 12: "通道", 13: "通道", 14: "收款地址", 19: "備援金鑰",
};
const extraLabels: Record<number, string> = {
  0: "呼叫識別碼", 3: "新裝置金鑰", 4: "卡片金鑰", 5: "移除的金鑰", 6: "排程摘要",
  7: "排程摘要", 8: "排程識別碼", 15: "模組變更摘要", 18: "新裝置金鑰",
};

function quantity(s: TxSummary, amount: bigint) {
  if (s.kind === 2 && amount === maxUint256) return "無上限";
  if (s.token === zeroAddress && s.chainId === BigInt(NETWORK.chainId)) {
    return formatUnits(amount, NETWORK.native.decimals) + " " + NETWORK.native.symbol;
  }
  return amount.toString() + " 最小單位";
}

/** Info: (20261226 - Luphia) 對應合約 TxSummary，每頁顯示一個完整欄位。排程的 amount 是動作代碼，代幣的小數位數不可猜測。 */
export function reviewPages(summaries: readonly TxSummary[]): ReviewPage[] {
  return summaries.flatMap((s, index) => {
    const { kind, chainId, token, amount, counterparty, extra } = s;
    const pages: ReviewPage[] = [];
    const add = (field: string, value: string) => pages.push({
      operation: index + 1,
      title: OP_KIND_LABEL[kind] ?? "未知操作 " + kind,
      network: chainId === BigInt(NETWORK.chainId) ? NETWORK.name + " · " + chainId : "鏈 " + chainId,
      warn: kind === 0 || kind === 2 || kind === 15 || !OP_KIND_LABEL[kind],
      field, value,
    });

    if (kind === 6) add("動作代碼", amount.toString());
    else if (kind === 9 || kind === 10) {
      add("單筆上限", quantity(s, amount));
      add("每日上限", quantity(s, BigInt(extra)));
    } else if (kind === 11 || (kind === 12 && extra === zeroHash)) add("每日上限", quantity(s, amount));
    else if (amount !== 0n || [1, 2, 14].includes(kind)) add(kind === 2 ? "授權數量" : "數量", quantity(s, amount));

    if (token !== zeroAddress) add("代幣合約", token);
    add(partyLabels[kind] ?? "相關地址", counterparty);
    if (kind === 14) add("AI 請求編號", BigInt(extra).toString());
    else if (kind !== 9 && kind !== 10 && (extra !== zeroHash || extraLabels[kind])) {
      add(extraLabels[kind] ?? "附加資料", extra);
    }
    return pages;
  });
}
