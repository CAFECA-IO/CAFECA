"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { TrashIcon } from "@/components/icons";
import { cx } from "@/components/ui";

const ACTION_W = 84;

/**
 * Info: (20261211 - Luphia)
 * 可向左滑出動作按鈕的列表項目（手機）。桌面以滑鼠移入時顯示的按鈕操作。
 * - 只有水平滑動才接手（touch-action: pan-y），上下捲動不受影響
 * - 同一時間只開一列：open／onOpenChange 由外層控制
 * - 打開時點項目本身或其他地方只會收回，不會觸發點到的東西
 */
export function SwipeRow({
  children,
  onClick,
  onAction,
  actionLabel = "刪除",
  open,
  onOpenChange,
  testId,
}: {
  children: ReactNode;
  onClick: () => void;
  onAction: () => void;
  actionLabel?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  testId?: string;
}) {
  const [dx, setDx] = useState<number | null>(null);
  const start = useRef<{ x: number; y: number; base: number; axis: "x" | "y" | null } | null>(null);
  const moved = useRef(false);
  /** Info: (20261211 - Luphia) 拖曳中的位移（ref：touchend 可能和 touchmove 在同一批事件，不能讀 state） */
  const drag = useRef<number | null>(null);
  const offset = dx ?? (open ? -ACTION_W : 0);

  // Info: (20261211 - Luphia) 打開後點其他地方收回
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current || ref.current.contains(e.target as Node)) return;
      onOpenChange(false);
      // Info: (20261211 - Luphia) 這一下只收回，不觸發被點到的東西（例如另一個聊天室）
      const swallow = (c: MouseEvent) => {
        c.preventDefault();
        c.stopPropagation();
      };
      document.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => document.removeEventListener("click", swallow, { capture: true }), 600);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open, onOpenChange]);

  return (
    <div ref={ref} className="group relative overflow-hidden" data-testid={testId}>
      <button
        className="absolute inset-y-0 right-0 flex items-center justify-center gap-1 bg-danger text-sm font-medium text-white"
        style={{ width: ACTION_W }}
        tabIndex={open ? 0 : -1}
        aria-hidden={!open}
        onClick={() => {
          onOpenChange(false);
          onAction();
        }}
        data-testid="room-delete"
      >
        <TrashIcon className="size-4" />
        {actionLabel}
      </button>
      <div
        className={cx("relative bg-surface", dx === null && "transition-transform duration-200 ease-out")}
        style={{ transform: `translateX(${offset}px)`, touchAction: "pan-y" }}
        onTouchStart={(e) => {
          const t = e.touches[0];
          start.current = { x: t.clientX, y: t.clientY, base: open ? -ACTION_W : 0, axis: null };
          moved.current = false;
        }}
        onTouchMove={(e) => {
          const s = start.current;
          if (!s) return;
          const t = e.touches[0];
          const mx = t.clientX - s.x;
          const my = t.clientY - s.y;
          if (!s.axis) {
            if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
            s.axis = Math.abs(mx) > Math.abs(my) ? "x" : "y";
          }
          if (s.axis !== "x") return;
          moved.current = true;
          drag.current = Math.max(-ACTION_W * 1.3, Math.min(0, s.base + mx));
          setDx(drag.current);
        }}
        onTouchEnd={() => {
          const s = start.current;
          start.current = null;
          if (drag.current !== null) {
            onOpenChange(drag.current < -ACTION_W / 2);
            drag.current = null;
            setDx(null);
          }
          if (s?.axis === "x") moved.current = true;
        }}
        onTouchCancel={() => {
          start.current = null;
          drag.current = null;
          setDx(null);
        }}
      >
        <div className="flex items-center">
          <button
            className="flex w-full min-w-0 items-center gap-3 py-3 text-left"
            onClick={() => {
              if (moved.current) {
                moved.current = false;
                return;
              }
              if (open) onOpenChange(false);
              else onClick();
            }}
          >
            {children}
          </button>
          {/* Info: (20261211 - Luphia) 桌面：滑鼠移入時顯示刪除 */}
          <button
            className="ml-1 hidden size-9 shrink-0 place-items-center rounded-lg text-ink-3 hover:bg-danger-bg hover:text-danger focus-visible:grid [@media(hover:hover)]:group-hover:grid"
            onClick={onAction}
            aria-label={actionLabel}
            title={actionLabel}
          >
            <TrashIcon className="size-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
