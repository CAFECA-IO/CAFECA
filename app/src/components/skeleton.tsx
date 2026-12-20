import type { ReactNode } from "react";
import { cx } from "./ui";

/**
 * Info: (20261211 - Luphia)
 * 載入中的 skeleton（形狀與載入後的版面一致，避免畫面跳動）。
 * - 光澤動畫由左到右；使用者偏好減少動態時改為靜態（globals.css 的 .skeleton）
 * - 等待超過 150 毫秒才淡入，載入很快時不會閃一下（.skeleton-wrap）
 * - 外層 role="status"，讀屏念「載入中」
 */
export function Skeleton({ className }: { className?: string }) {
  // Info: (20261211 - Luphia) 沒有指定圓角時用 rounded-md（避免兩個 rounded-* 同時存在時以 CSS 順序決定）
  return <span aria-hidden className={cx("skeleton block", !/\brounded-/.test(className ?? "") && "rounded-md", className)} />;
}

function Wrap({ label = "載入中", className, children }: { label?: string; className?: string; children: ReactNode }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className={cx("skeleton-wrap", className)} data-testid="skeleton">
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}

/** Info: (20261211 - Luphia) 幾行文字；最後一行較短 */
export function SkeletonText({ lines = 2, className }: { lines?: number; className?: string }) {
  return (
    <span className={cx("block space-y-2", className)}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={cx("h-3", i === lines - 1 && lines > 1 ? "w-2/3" : "w-full")} />
      ))}
    </span>
  );
}

/** Info: (20261211 - Luphia) 清單：頭像＋兩行文字（聊天、邀請、聯絡人、智能代理、通知）。framed：外加 Panel 的外框 */
export function ListSkeleton({ rows = 4, avatar = true, framed = false, label, className }: { rows?: number; avatar?: boolean; framed?: boolean; label?: string; className?: string }) {
  return (
    <Wrap label={label} className={cx(framed && "rounded-2xl border border-line bg-surface px-4 py-1", className)}>
      <ul className="divide-y divide-line">
        {Array.from({ length: rows }, (_, i) => (
          <li key={i} className="flex items-center gap-3 py-3">
            {avatar && <Skeleton className="size-10 shrink-0 rounded-full" />}
            <span className="min-w-0 flex-1 space-y-2">
              <Skeleton className={cx("h-3.5", ["w-1/3", "w-1/2", "w-2/5", "w-1/4"][i % 4])} />
              <Skeleton className={cx("h-3", ["w-3/4", "w-2/3", "w-5/6", "w-1/2"][i % 4])} />
            </span>
          </li>
        ))}
      </ul>
    </Wrap>
  );
}

/** Info: (20261211 - Luphia) 對話：左右交錯的訊息泡泡 */
export function ChatSkeleton({ rows = 6, label = "載入對話中", className }: { rows?: number; label?: string; className?: string }) {
  const widths = ["w-2/3", "w-1/2", "w-3/5", "w-2/5", "w-3/4", "w-1/3"];
  return (
    <Wrap label={label} className={cx("space-y-3", className)}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={cx("flex", i % 3 === 1 ? "justify-end" : "justify-start")}>
          <Skeleton className={cx("h-10 rounded-2xl", widths[i % widths.length])} />
        </div>
      ))}
    </Wrap>
  );
}

/** Info: (20261211 - Luphia) 卡片：標題＋幾行內容（設定、實名驗證、身分證、票券） */
export function CardSkeleton({ count = 2, lines = 3, label, className }: { count?: number; lines?: number; label?: string; className?: string }) {
  return (
    <Wrap label={label} className={cx("space-y-3", className)}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="rounded-2xl border border-line bg-surface p-4">
          <Skeleton className="mb-4 h-4 w-1/3" />
          <SkeletonText lines={lines} />
        </div>
      ))}
    </Wrap>
  );
}

/** Info: (20261211 - Luphia) 表格與案件清單（管理後台） */
export function TableSkeleton({ rows = 6, cols = 4, label, className }: { rows?: number; cols?: number; label?: string; className?: string }) {
  return (
    <Wrap label={label} className={cx("overflow-hidden rounded-2xl border border-line bg-surface", className)}>
      <div className="flex gap-4 border-b border-line bg-surface-2 px-4 py-3">
        {Array.from({ length: cols }, (_, c) => (
          <Skeleton key={c} className="h-3 flex-1" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="flex gap-4 border-b border-line px-4 py-3.5 last:border-0">
          {Array.from({ length: cols }, (_, c) => (
            <Skeleton key={c} className={cx("h-3.5 flex-1", (r + c) % 3 === 0 && "max-w-[60%]")} />
          ))}
        </div>
      ))}
    </Wrap>
  );
}

/** Info: (20261211 - Luphia) 表單與設定頁：標籤＋輸入框 */
export function FormSkeleton({ fields = 4, label, className }: { fields?: number; label?: string; className?: string }) {
  return (
    <Wrap label={label} className={cx("space-y-4 rounded-2xl border border-line bg-surface p-4", className)}>
      <Skeleton className="h-4 w-1/4" />
      {Array.from({ length: fields }, (_, i) => (
        <div key={i} className="space-y-1.5">
          <Skeleton className="h-3 w-1/5" />
          <Skeleton className="h-10 w-full rounded-xl" />
        </div>
      ))}
    </Wrap>
  );
}

/** Info: (20261211 - Luphia) 整頁（App 外框尚未就緒時）：標題列＋兩張卡片，與 AppShell 的版面一致 */
export function PageSkeleton({ label = "載入中" }: { label?: string }) {
  return (
    <div className="min-h-dvh">
      <div className="mx-auto max-w-md px-4 pt-[calc(env(safe-area-inset-top)+0.75rem)]">
        <Wrap label={label} className="space-y-4">
          <div className="flex items-center gap-3 py-2">
            <Skeleton className="size-8 rounded-xl" />
            <Skeleton className="h-4 w-28" />
            <Skeleton className="ml-auto size-8 rounded-lg" />
          </div>
          {[0, 1].map((i) => (
            <div key={i} className="rounded-2xl border border-line bg-surface p-4">
              <Skeleton className="mb-4 h-4 w-1/3" />
              <SkeletonText lines={i ? 2 : 3} />
            </div>
          ))}
        </Wrap>
      </div>
    </div>
  );
}
