"use client";

import { useState } from "react";
import { CafecaMark } from "./cafeca-logo";

const examples = [
  { label: "當面出示", actor: "只出示一項", for: "年滿 18 歲", card: "當面查驗", title: "活動入場", detail: "接收方身分未核實 · 對方聲明不留存", amount: "限本次",
    note: "會提供年齡條件、簽發者及驗章資料。姓名、生日與帳戶地址不會交付。" },
  { label: "個人簽署", actor: "以本人身分", for: "林予安", card: "個人文件", title: "設計服務委託書", detail: "第 2 版 · 1 份附件", amount: "NT$ 8,000",
    note: "我簽署後，等待相對人確認。這份簽章不會付款。" },
  { label: "企業覆核", actor: "代表企業", for: "海嶼設計", card: "代表權已核對", title: "辦公設備採購合約", detail: "第 3 版 · 2 份附件", amount: "NT$ 24,000",
    note: "受任人已簽署。代表人覆核後，才會送交相對人。" },
  { label: "私人文字", actor: "以本人身分", for: "林予安", card: "裝置已登記", title: "與青禾核對安全碼", detail: "僅限雙方的通訊裝置", amount: "1 對 1",
    note: "雙方透過另一個管道比對安全碼，相符後開啟加密文字對話。" },
];

export function IdentityPreview() {
  const [idx, select] = useState(0);
  const item = examples[idx];
  return <div className="relative mx-auto w-full max-w-[440px]" aria-label="授權流程示意">
    <div className="pointer-events-none absolute -inset-x-6 top-12 h-72 rounded-[50%] bg-brand/15 blur-3xl" />
    <div className="relative mx-auto w-[96%] -rotate-3 overflow-hidden rounded-[24px] bg-[linear-gradient(125deg,#442465_0%,#843b98_44%,#c53e89_74%,#ed894f_105%)] p-6 pb-16 text-white shadow-[0_20px_50px_-18px_#64287680] sm:p-8 sm:pb-20">
      <CafecaMark className="pointer-events-none absolute -right-8 -bottom-10 size-[92%] translate-x-[20%] text-white/15" />
      <div className="relative flex items-center justify-between text-xs">
        <span className="flex items-center gap-2 font-bold tracking-[0.23em]"><CafecaMark className="size-6" />CAFECA</span>
        <span className="tracking-[0.12em]">數位身分證</span>
      </div>
      <div className="relative mt-8 flex items-end justify-between gap-2 sm:mt-10">
        <div><div className="mb-1 text-xs text-white/85">{item.actor}</div><p className="text-2xl font-bold tracking-wider sm:text-3xl">{item.for}</p></div>
        <span className="rounded-lg border border-white/40 px-2.5 py-1.5 text-xs">{item.card}</span>
      </div>
    </div>
    <div aria-live="polite" className="relative -mt-10 ml-auto w-[92%] rounded-2xl border border-line bg-surface p-5 shadow-[0_12px_40px_-16px_#20142850] sm:-mt-12 sm:p-6">
      <div className="mb-3 flex justify-between gap-2 text-xs text-ink-2"><span>本次確認</span><span>示範資料</span></div>
      <div className="flex flex-wrap items-center justify-between gap-2 font-semibold"><span>{item.title}</span><span className="tabular-nums text-brand">{item.amount}</span></div>
      <p className="mt-1 text-xs text-ink-2">{item.detail}</p>
      <p className="mt-4 min-h-14 border-t border-line pt-3 text-sm leading-6 text-ink-2">{item.note}</p>
    </div>
    <div className="relative mt-7 flex flex-wrap justify-center gap-1.5" role="group" aria-label="切換示範情境">
      {examples.map((ex, i) => <button key={ex.label} type="button" aria-pressed={idx === i} onClick={() => select(i)}
        className="rounded-full border border-transparent px-3 py-2.5 text-sm font-medium text-ink-2 transition hover:bg-surface aria-pressed:border-line aria-pressed:bg-surface aria-pressed:text-brand aria-pressed:shadow-sm">
        {ex.label}
      </button>)}
    </div>
  </div>;
}
