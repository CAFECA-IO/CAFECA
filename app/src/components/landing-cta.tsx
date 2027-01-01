"use client";

import Link from "next/link";
import { useWallet } from "./wallet-provider";
import { cx } from "./ui";
import { CafecaMark } from "./cafeca-logo";
import { LoginIcon } from "./login-icon";
import type { RegistrationMode } from "@/server/activation/private";

/** Info: (20261207 - Luphia) 首頁的主要按鈕：已在此裝置登入過就直接進身分證 */
export function LandingCta({ className, size = "lg", registration }: {
  className?: string; size?: "md" | "lg"; registration: RegistrationMode;
}) {
  const { wallet, hydrated } = useWallet();
  const signedIn = hydrated && !!wallet;
  const label = registration === "public-pilot" ? "登入或註冊" : registration === "open" ? "登入或建立身分" : "登入";
  return (
    <div className={cx("flex flex-wrap gap-3", className)}>
      <Link
        href={signedIn ? "/id" : "/start"}
        className={cx(
          "bg-[#77338a] hover:bg-[#652d72] inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl font-semibold text-white shadow-sm transition active:scale-[0.98]",
          size === "lg" ? "h-12 px-6 text-base" : "h-10 px-2 text-xs min-[360px]:px-4 min-[360px]:text-sm",
        )}
      >
        {signedIn ? <><CafecaMark className="size-5 shrink-0" />開啟我的身分證</> : <><LoginIcon />{label}</>}
      </Link>
      {size === "lg" && (
        <a
          href="#keys"
          className="inline-flex h-12 items-center justify-center rounded-xl border border-line bg-surface px-6 text-base font-medium text-ink hover:bg-surface-2"
        >
          <CafecaMark className="mr-2 size-5 text-brand" />了解安全設計
        </a>
      )}
    </div>
  );
}
