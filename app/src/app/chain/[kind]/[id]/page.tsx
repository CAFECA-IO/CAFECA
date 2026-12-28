import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { formatEther, getAddress, isAddress, type Hex } from "viem";
import { dedicated, NETWORK } from "@/lib/config";
import { nodeStatus, projectNodeEnabled } from "@/server/borg-node";
import { publicClient } from "@/server/chain";

export const metadata: Metadata = {
  title: "專用鏈查詢 · CAFECA", robots: { index: false, follow: false }, referrer: "no-referrer",
};

// Info: (20261228 - Luphia) 僅由站內唯讀節點提供摘要，避免把專用鏈上的帳戶或交易識別碼送往其他網路的瀏覽器。
async function details(kind: string, id: Hex): Promise<Record<string, string>> {
  const state = await nodeStatus();
  if (state.status !== "ready" || !state.finalized) return { 狀態: "節點核對中，請稍後重新整理。" };
  const blockNumber = BigInt(state.finalized);
  if (kind === "address") {
    const address = getAddress(id);
    const [balance, code] = await Promise.all([
      publicClient.getBalance({ address, blockNumber }), publicClient.getCode({ address, blockNumber }),
    ]);
    return { 地址: address, 類型: code && code !== "0x" ? "合約" : "無合約程式碼",
      餘額: formatEther(balance) + " BOLT", 查詢區塊: String(blockNumber) };
  }
  const receipt = await publicClient.getTransactionReceipt({ hash: id });
  if (receipt.blockNumber > blockNumber) return { 交易雜湊: id, 狀態: "待區塊確認" };
  return { 交易雜湊: receipt.transactionHash, 結果: receipt.status === "success" ? "成功" : "失敗",
    區塊高度: String(receipt.blockNumber), 區塊雜湊: receipt.blockHash, 發送地址: receipt.from,
    目標地址: receipt.to ?? receipt.contractAddress ?? "建立合約", 使用的燃料: String(receipt.gasUsed) };
}

export default async function ChainPage({ params }: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await params;
  if (!dedicated || !projectNodeEnabled() || !(kind === "address" ? isAddress(id) :
    kind === "tx" && /^0x[\da-f]{64}$/i.test(id))) notFound();
  const rows = await details(kind, id as Hex).catch(() => ({ 狀態: "尚未取得這筆鏈上資料。請核對識別碼，或稍後再查。" }));
  return (
    <main className="mx-auto max-w-2xl px-6 py-16 text-ink">
      <Link className="text-sm font-semibold text-brand" href="/">CAFECA</Link>
      <h1 className="mt-6 text-2xl font-semibold">{kind === "address" ? "地址資訊" : "交易紀錄"}</h1>
      <p className="mt-2 text-sm text-ink-2">{NETWORK.name} · {NETWORK.chainId} · 試辦鏈 BOLT 僅供測試</p>
      <dl className="mt-8 divide-y divide-current/10">
        {Object.entries(rows).map(([label, value]) => (
          <div key={label} className="py-4">
            <dt className="text-sm text-ink-2">{label}</dt>
            <dd className="mt-1 break-all font-mono text-sm">{value}</dd>
          </div>
        ))}
      </dl>
    </main>
  );
}
