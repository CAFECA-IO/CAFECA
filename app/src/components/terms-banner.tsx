import Link from "next/link";

const fmt = (t: number) => new Date(t).toLocaleDateString("zh-TW", { timeZone: "Asia/Taipei", year: "numeric", month: "long", day: "numeric" });

/** Info: (20261211 - Luphia) 條款頁上方：新版將於某日生效（看目前版時）／這是尚未生效的新版（看新版時） */
export function TermsVersionBanner({ kind, upcoming, viewing }: { kind: "terms" | "privacy"; upcoming: { version: string; effectiveAt: number; summary: string[] }; viewing: "current" | "upcoming" }) {
  const base = kind === "terms" ? "/terms" : "/privacy";
  return (
    <div className="rounded-2xl border border-brand/30 bg-brand-bg p-4 text-sm" data-testid="terms-upcoming">
      {viewing === "current" ? (
        <>
          <p className="font-semibold">新版（{upcoming.version}）將於 {fmt(upcoming.effectiveAt)} 生效</p>
          {upcoming.summary.length > 0 && (
            <ul className="mt-2 list-disc space-y-1 pl-5 text-ink-2">
              {upcoming.summary.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          )}
          <Link href={`${base}?v=${upcoming.version}`} className="mt-2 inline-block text-brand underline">
            閱讀新版{kind === "terms" ? "服務條款" : "隱私權告知"}
          </Link>
        </>
      ) : (
        <>
          <p className="font-semibold">這是將於 {fmt(upcoming.effectiveAt)} 生效的新版（{upcoming.version}），目前仍適用現行版本。</p>
          <Link href={base} className="mt-1 inline-block text-brand underline">
            查看現行版本
          </Link>
        </>
      )}
    </div>
  );
}
