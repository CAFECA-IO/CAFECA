"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BellIcon } from "./agent-ui";
import { useInbox } from "./inbox-provider";
import { cx } from "./ui";

/** Info: (20261210 - Luphia) 通知鈴鐺：只用於 CAFECA 的系統通知，開啟「通知」頁並顯示未讀數（標題列與聊天室上方共用）；智能代理的訊息在聊天 */
export function NoticeBell({ className, boxed }: { className?: string; /** Info: (20261210 - Luphia) 聊天室置頂列的外框樣式（與通話、檔案按鈕一致） */ boxed?: boolean }) {
  const { notices } = useInbox();
  const path = usePathname();
  return (
    <Link
      href="/notices"
      aria-label={notices ? `通知（${notices} 則未讀）` : "通知"}
      title="通知"
      className={cx("relative grid shrink-0 place-items-center hover:bg-surface-2", boxed ? "size-10 rounded-xl border border-line bg-surface" : "size-8 rounded-lg", path === "/notices" ? "text-brand" : boxed ? "text-ink" : "text-ink-2", className)}
      data-testid="notices-bell"
    >
      <BellIcon className="size-5" />
      {notices > 0 && (
        <span className={cx("absolute grid h-4 min-w-4 place-items-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-none text-white", boxed ? "-right-1.5 -top-1.5" : "-right-0.5 -top-0.5")}>
          {notices > 99 ? "99+" : notices}
        </span>
      )}
    </Link>
  );
}
