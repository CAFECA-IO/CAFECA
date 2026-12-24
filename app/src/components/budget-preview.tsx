"use client";

import { useState } from "react";

// Info: (20261224 - Luphia) 固定的合成案例，刻度為 0.01 BOLT。此元件不連錢包、合約或計量服務。
export function BudgetPreview() {
  const [units, setUnits] = useState(15);
  const [stopped, setStopped] = useState(false);
  const recent = 60, pending = 20, limit = 100, single = 25;
  const remaining = Math.min(300 - 140 - pending, limit - recent - pending, single);
  const accepted = !stopped && units <= remaining;
  const fmt = (n: number) => (n / 100).toFixed(2);
  const reason = stopped ? "預算已停止，不能安排新工作。" : units > single ? "超過單次 0.25 BOLT 的上限。" :
    units > remaining ? "加上未結款會超過 24 小時上限。" : "符合範例額度。實際開工還需核對報價、用途與資料權限。";
  return <div className="space-y-5 rounded-[22px] border border-line bg-surface p-5 text-sm shadow-sm sm:p-7">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-base font-bold">文章摘要 · 7 天預算</h3>
      <span className="rounded-full bg-brand-bg px-3 py-1 text-xs font-semibold text-brand">純試算，無金流</span>
    </div>
    <div className="space-y-2 text-ink-2">
      <div className="flex justify-between gap-2"><span>全期核准</span><span>3.00 BOLT</span></div>
      <div className="flex justify-between gap-2"><span>連續 24 小時上限</span><span>1.00 BOLT</span></div>
      <div className="flex justify-between gap-2"><span>近 24 小時已付 / 未結款</span><span>0.60 / 0.20</span></div>
      <div className="flex h-2.5 overflow-hidden rounded-full bg-line" aria-hidden>
        <span className="w-3/5 bg-brand" /><span className="w-1/5 bg-[#e19147]" />
        {accepted && <span style={{ width: units + "%" }} className="bg-[#1e9275]" />}
      </div>
    </div>
    <label className="block">
      <span className="flex justify-between gap-2 font-semibold"><span>申請 {units} 個單位</span><span>{fmt(units)} BOLT</span></span>
      <input type="range" name="summary-units" min={1} max={30} value={units} disabled={stopped}
        className="mt-2 h-6 w-full accent-brand" onChange={e => setUnits(Number(e.target.value))} />
      <span className="text-xs text-ink-2">每單位 0.01 BOLT · 單次最高 0.25 BOLT</span>
    </label>
    <div role="status" className="border-t border-line pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>{accepted ? "可保留 " + fmt(units) + " BOLT" : "不開工"}</strong>
        <button type="button" onClick={() => { if (stopped) setUnits(15); setStopped(!stopped); }} className="rounded-lg border border-line px-3 py-2 text-xs font-semibold hover:bg-surface-2">
          {stopped ? "重設試算" : "模擬停止"}
        </button>
      </div>
      <p className="mt-2 min-h-10 text-xs leading-5 text-ink-2">{reason}</p>
    </div>
  </div>;
}
