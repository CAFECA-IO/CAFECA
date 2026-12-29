import { CafecaMark } from "./cafeca-logo";
import { presentationHref } from "@/lib/presentation-href";

export function VerifyWithoutAccount() {
  return (
    <a href={presentationHref("verify")} referrerPolicy="no-referrer"
      className="inline-flex min-h-11 items-center justify-center gap-2 text-sm font-semibold text-brand hover:underline">
      <CafecaMark className="size-5" />免登入查驗他人
    </a>
  );
}

// Info: (20261229 - Luphia) 完整導覽至獨立的靜態工具，避免帶入網站狀態、帳號或 Next.js 路由參數。
export function ProofActions({ compact = false }: { compact?: boolean }) {
  const classes = "inline-flex min-h-12 items-center justify-center gap-2 rounded-xl font-semibold transition hover:brightness-95 " +
    (compact ? "flex-1 px-2 text-sm" : "px-5 sm:px-7");
  return (
    <div className="flex flex-wrap gap-3">
      <a href={presentationHref("show")} referrerPolicy="no-referrer" className={classes + " bg-[#77338a] text-white"}>
        <CafecaMark className="size-5" />出示證明
      </a>
      <a href={presentationHref("verify")} referrerPolicy="no-referrer" className={classes + " border border-brand/30 bg-surface text-brand"}>
        <CafecaMark className="size-5" />查驗他人
      </a>
    </div>
  );
}
