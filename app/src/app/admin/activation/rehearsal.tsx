"use client";

import { useState } from "react";
import { authorizedCall } from "@/components/admin-login";
import { CheckIcon, PasskeyIcon } from "@/components/icons";
import { Button, Notice, errMsg } from "@/components/ui";
import { bolt, date, type Status } from "./workflow";
import { explain } from "./proof";

// Info: (20261228 - Luphia) 只顯示已驗證的發布計畫，驗證與核准分開操作。切換階段或取消後一律重讀，不重送憑證。
export function Rehearsal({ data, title, hint, busy, setBusy, refresh }: {
  data: Status; title: string; hint: string; busy: boolean; setBusy: (active: boolean) => void; refresh: () => Promise<void>;
}) {
  const [error, setError] = useState("");
  const { rehearsal: check, funding, pilot } = data;
  const limits = pilot.limits;
  if (!check || !limits || funding?.state !== "ready") return null;
  const { complete, id, release, expires } = check;
  const verify = async () => {
    if (busy || complete) return;
    setError("");
    setBusy(true);
    try {
      await authorizedCall("/api/admin/activation/check", "activation", { action: "check-keys", release, id });
    } catch (e) {
      setError(e instanceof Error && e.name === "NotAllowedError" ? "驗證已取消或逾時。可以再試一次。" : explain(errMsg(e)));
    } finally {
      try { await refresh(); } finally { setBusy(false); }
    }
  };
  return <div className="grid min-w-0 gap-4" data-testid="rehearsal">
    <div aria-live="polite">
      <h2 data-testid="current-task" className="flex items-center gap-2 text-xl font-semibold sm:text-2xl">
        {complete && <CheckIcon className="size-6 shrink-0 text-ok" />}{title}
      </h2>
      <p className="mt-2 text-sm leading-6 text-ink-2">{hint}</p>
    </div>
    <div className="min-w-0 rounded-2xl border border-line p-4 text-sm">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">部署計畫預覽</h3>
        <span className="text-xs text-ink-2">交易已暫停 · 本次費用 0 BOLT</span>
      </div>
      <dl className="grid gap-2">
        {limits.orders.map(row => <div key={row.kind} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <dt>{row.kind === "wallet" ? "錢包、實名治理與存證" : "主人合約工廠"}</dt>
          <dd className="tabular-nums text-ink-2">{row.count} 筆 · 最多 {bolt(row.maximum)} BOLT</dd>
        </div>)}
        <div className="flex flex-wrap justify-between gap-x-3 border-t border-line pt-2 font-medium">
          <dt>日後執行上限</dt><dd className="tabular-nums">{bolt(limits.maximum)} 試辦 BOLT</dd>
        </div>
      </dl>
      <details className="mt-3">
        <summary className="cursor-pointer text-brand">核對部署帳戶與計畫摘要</summary>
        <p className="mt-2 break-all font-mono text-xs">{funding.address}</p>
        <p className="my-2 text-xs">已核對區塊 {funding.height}，可用餘額 {bolt(funding.balanceWei)} 試辦 BOLT</p>
        {limits.orders.map((row, i) => <p key={row.kind} className="mt-1 break-all text-xs">
          第 {i + 1} 批 <span className="font-mono">{row.digest}</span>
        </p>)}
      </details>
    </div>
    {complete ? <p className="text-sm text-ink-2" role="status">驗證完成，可以關閉頁面。系統不會自動部署。</p> :
      <div className="grid gap-3 sm:justify-items-start">
        {error && <div role="alert"><Notice tone="danger">{error}</Notice></div>}
        <Button testId={id ? "check-second" : "check-first"} busy={busy} onClick={verify} className="w-full sm:w-auto">
          <PasskeyIcon className="size-5" />{id ? "驗證第二把 Passkey" : "驗證第一把 Passkey"}
        </Button>
        {id && expires && <p className="text-xs text-ink-2">請在 {date(expires)} 前完成，逾時可重新驗證。</p>}
      </div>}
  </div>;
}
