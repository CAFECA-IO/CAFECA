import type { ReactNode } from "react";
import { EmptyArt, type EmptyArtKind } from "./empty-art";
import { Button, cx } from "./ui";

/**
 * Info: (20261211 - Luphia)
 * 沒有資料時的空狀態：靜態 SVG 插圖＋標題＋一句說明＋可選的動作。
 * compact：放在 Panel 或側欄內的精簡版（較小的插圖）。
 */
export function EmptyState({
  art,
  title,
  description,
  action,
  compact,
  className,
  testId,
}: {
  art: EmptyArtKind;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
  testId?: string;
}) {
  return (
    <div className={cx("flex flex-col items-center text-center", compact ? "py-4" : "py-10", className)} data-testid={testId ?? "empty-state"}>
      <EmptyArt kind={art} className={compact ? "h-20 w-auto" : "h-32 w-auto"} />
      <p className={cx("font-medium text-ink-2", compact ? "mt-2 text-sm" : "mt-3 text-[15px]")}>{title}</p>
      {description && <div className={cx("max-w-xs text-ink-3", compact ? "mt-0.5 text-xs" : "mt-1 text-sm")}>{description}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** Info: (20261211 - Luphia) 讀取失敗：與「沒有資料」區分，提供重試 */
export function ErrorState({ description, onRetry, compact, className }: { description?: ReactNode; onRetry?: () => void; compact?: boolean; className?: string }) {
  return (
    <EmptyState
      art="error"
      title="無法載入"
      description={description ?? "請檢查網路連線後再試一次。"}
      action={onRetry && <Button size="sm" variant="secondary" onClick={onRetry}>重試</Button>}
      compact={compact}
      className={className}
      testId="error-state"
    />
  );
}
