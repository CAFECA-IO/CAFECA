"use client";

import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { CheckIcon } from "@/components/icons";
import { Notice } from "@/components/ui";
import { quoteLifetime, transferRequest, type Funding } from "@/lib/activation-funding";
import { balanceText, bolt, date } from "./workflow";

type Transfer = Extract<Funding, { state: "transfer" }>;
const reasons: Record<Transfer["reason"], string> = {
  "no-route": "這條鏈沒有可向部署錢包發放獎勵的授權。",
  ended: "出塊獎勵在領取期限內未能補足費用。",
  inactive: "指定的驗證席已停止出塊，已結算的獎勵不足。",
  gas: "代付帳戶不足以支付領獎手續費。",
};

function PaymentCode({ quote, expires }: { quote: Transfer; expires: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [result, setResult] = useState<"ready" | "expired" | "invalid">();
  useEffect(() => {
    const now = Date.now();
    const uri = transferRequest(quote, now);
    let live = true;
    const end = Math.min(expires, quote.checkedAt + quoteLifetime);
    const hide = () => { live = false; setResult("expired"); };
    const leave = () => { if (document.hidden) hide(); };
    const timer = setTimeout(hide, Math.max(0, end - now));
    document.addEventListener("visibilitychange", leave);
    window.addEventListener("pagehide", hide);
    if (uri && canvas.current && !document.hidden && end > now) {
      const target = canvas.current;
      QRCode.toCanvas(target, uri, { scale: 8, margin: 4, errorCorrectionLevel: "M" })
        .then(() => {
          target.style.removeProperty("width");
          target.style.removeProperty("height");
          if (live && Date.now() < end) setResult("ready");
        })
        .catch(() => { if (live) setResult("invalid"); });
    }
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", leave);
      window.removeEventListener("pagehide", hide);
    };
  }, [quote, expires]);
  return <>
    <div hidden={result !== "ready"} data-testid="payment-request">
      <div className="grid min-w-0 items-center justify-items-center gap-3 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-6">
        <canvas ref={canvas} role="img" aria-label="補足部署費用的 BORG 轉帳 QR Code"
          className="aspect-square w-full max-w-48 rounded-xl border border-line bg-white [image-rendering:pixelated]" />
        <div className="min-w-0 space-y-2 text-center text-sm sm:text-left">
          <p className="font-medium">CAFECA 專用試辦鏈 · {quote.chainId}</p>
          <p className="break-all text-2xl font-semibold tabular-nums text-ink">{bolt(quote.shortfallWei)} BOLT</p>
          <p className="text-xs text-ink-2">部署錢包收款地址</p>
          <p className="break-all font-mono text-xs leading-5">{quote.address}</p>
        </div>
      </div>
    </div>
    {result !== "ready" && <p role="status" className="text-sm text-ink-2">{result === "invalid" ?
      "暫時無法顯示付款碼，請先不要轉帳。" : "正在重新核對餘額，請先不要轉帳。"}</p>}
  </>;
}

export function Available({ funds }: { funds: Extract<Funding, { state: "ready" }> }) {
  return <div className="flex items-center justify-between gap-3 rounded-2xl bg-surface-2 p-4" data-testid="funded">
    <div className="min-w-0">
      <p className="text-sm text-ink-2">CAFECA 部署錢包</p>
      <p className="mt-1 break-words text-lg font-semibold tabular-nums" title={bolt(funds.balanceWei) + " BOLT"}>
        {balanceText(funds.balanceWei)} BOLT
      </p>
    </div>
    <p className="flex shrink-0 items-center gap-1.5 text-sm font-medium text-ok"><CheckIcon className="size-4" />餘額充足</p>
  </div>;
}

export function FundingStep({ funds: f, expires }: { funds: Exclude<Funding, { state: "ready" }>; expires: number }) {
  const heading = (title: string) => <h2 className="text-xl font-semibold sm:text-2xl" data-testid="current-task">{title}</h2>;
  if (f.state === "blocked") return <div className="grid gap-4">
    {heading("正在核對部署錢包")}
    <Notice>餘額或領款紀錄還不能確認。請先不要轉帳，CAFECA 會自動重新檢查。</Notice>
  </div>;
  if (f.state === "transfer") return <div className="grid min-w-0 gap-4" data-testid="top-up">
    <div>
      {heading("請管理員掃碼補足差額")}
      <p className="mt-2 text-sm leading-6 text-ink-2">{reasons[f.reason]}請用已連上本站專用鏈的管理錢包掃碼，核對地址和金額後只轉一次。</p>
    </div>
    <PaymentCode key={f.checkedAt} quote={f} expires={expires} />
    <p className="text-sm leading-6 text-ink-2">已轉帳請等待入帳，勿重複付款。餘額足夠後會自動進入部署核對。</p>
  </div>;

  const ready = f.state === "claiming";
  const paid = BigInt(f.balanceWei) + BigInt(f.claimableWei);
  const total = BigInt(f.targetWei);
  const percentage = Math.min(100, Number(paid * 100n / total));
  return <div className="grid gap-4" data-testid="earning">
    <div>
      {heading(ready ? "正在領取出塊獎勵" : "正在累積出塊獎勵")}
      <p className="mt-2 text-sm leading-6 text-ink-2">{ready ?
        "CAFECA 正在核對獎勵是否入帳。請等待，無需轉帳。" :
        "CAFECA 會用專用鏈的出塊獎勵支付部署費用。你可以關閉此頁，稍後再回來。"}</p>
    </div>
    <div className="rounded-2xl bg-surface-2 p-4">
      <p className="text-sm text-ink-2">部署所需上限</p>
      <p className="mt-1 text-xl font-semibold tabular-nums">{bolt(f.targetWei)} BOLT</p>
      <div className="my-4 h-2 overflow-hidden rounded-full bg-line" role="progressbar" aria-label="餘額加上可領獎勵"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={percentage}>
        <div className="h-full rounded-full bg-brand" style={{ width: percentage + "%" }} />
      </div>
      <div className="flex flex-wrap justify-between gap-2 text-sm tabular-nums">
        <span>已入帳 {bolt(f.balanceWei)} BOLT</span><span>可領取 {bolt(f.claimableWei)} BOLT</span>
      </div>
    </div>
    <p className="text-xs leading-5 text-ink-2">已核對第 {f.height} 塊 · 自動領取至 {date(f.until)}。獎勵由 BORG 按期結算。</p>
  </div>;
}
