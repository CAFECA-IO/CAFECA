"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertIcon, CheckIcon, XIcon } from "./icons";
import type { EmptyArtKind } from "./empty-art";
import { EmptyState } from "./empty-state";
import { CardSkeleton, FormSkeleton, ListSkeleton, TableSkeleton } from "./skeleton";
import { Button, Panel, cx, errMsg, inputCls } from "./ui";

/**
 * Info: (20261210 - Luphia)
 * 管理後台共用元件（設計規範見 docs/admin-design.md）。
 * 每一頁都用 AdminPage 作外框；區塊用 AdminSection 或 Panel；操作結果與錯誤用 useToast；
 * 會改變資料、影響使用者或無法復原的操作一律先經 useConfirm 的確認對話框，不使用 window.confirm／prompt。
 */

// Info: (20261210 - Luphia) ───────────────────────── 頁面外框 ─────────────────────────

const WIDTH = {
  /** Info: (20261210 - Luphia) 表單、設定 */
  narrow: "max-w-3xl",
  /** Info: (20261210 - Luphia) 一般頁面 */
  default: "max-w-5xl",
  /** Info: (20261210 - Luphia) 清單＋詳情、寬表格 */
  wide: "max-w-7xl",
} as const;

export function AdminPage({
  title,
  description,
  meta,
  actions,
  width = "default",
  compact = false,
  children,
}: {
  title: string;
  /** Info: (20261210 - Luphia) 一句話說明這頁做什麼，或依據的條款 */
  description?: ReactNode;
  /** Info: (20261210 - Luphia) 右上角的次要資訊，例如「複核人：…」 */
  meta?: ReactNode;
  /** Info: (20261210 - Luphia) 右上角的操作：篩選、重新整理、新增 */
  actions?: ReactNode;
  width?: keyof typeof WIDTH;
  /** Info: (20261228 - Luphia) 單一任務頁讓標題與短操作同行，說明獨佔次行。 */
  compact?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cx("mx-auto", WIDTH[width], compact ? "space-y-4 px-4 py-4 sm:space-y-5 sm:px-5 sm:py-8" : "space-y-5 px-5 py-8")}>
      <header className={compact ? "grid grid-cols-[1fr_auto] items-center gap-x-3" : "flex flex-wrap items-start justify-between gap-3"}>
        <div className={compact ? "contents" : "min-w-0"}>
          <h1 className={cx("font-bold", compact ? "text-xl sm:text-2xl" : "text-2xl")}>{title}</h1>
          {description && <p className={cx("max-w-3xl text-ink-2", compact ? "col-span-2 row-start-2 text-xs leading-5 sm:text-sm" : "mt-1 text-sm")}>{description}</p>}
        </div>
        {(meta || actions) && (
          <div className={cx("flex flex-wrap items-center gap-2 text-sm", compact && "col-start-2 row-start-1")}>
            {meta && <span className="whitespace-nowrap text-ink-3">{meta}</span>}
            {actions}
          </div>
        )}
      </header>
      {children}
    </div>
  );
}

/** Info: (20261210 - Luphia) 頁內的區塊標題（同一頁的分組） */
export function AdminSection({ title, description, action, children }: { title: string; description?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-ink-2">{title}</h2>
          {description && <p className="text-xs text-ink-3">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Info: (20261211 - Luphia) 載入中：依版面選 skeleton（list：案件或卡片清單；table：表格；form：設定頁；cards：多張卡片） */
export function AdminLoading({ variant = "list", rows }: { variant?: "list" | "table" | "form" | "cards"; rows?: number }) {
  if (variant === "table") return <TableSkeleton rows={rows ?? 6} />;
  if (variant === "form") return <FormSkeleton fields={rows ?? 4} />;
  if (variant === "cards") return <CardSkeleton count={rows ?? 3} />;
  return <ListSkeleton rows={rows ?? 4} avatar={false} />;
}

/** Info: (20261211 - Luphia) 空狀態：放在 Panel 或區塊內的精簡版（靜態插圖＋文字） */
export function AdminEmpty({ children, art = "list", description }: { children: string; art?: EmptyArtKind; description?: ReactNode }) {
  return <EmptyState compact art={art} title={children} description={description} />;
}

/** Info: (20261210 - Luphia) 檢查項目的狀態圓點 */
export function StatusDot({ ok }: { ok: boolean | null }) {
  return (
    <span
      className={cx(
        "mt-0.5 grid size-6 shrink-0 place-items-center rounded-full",
        ok === true ? "bg-ok-bg text-ok" : ok === false ? "bg-danger-bg text-danger" : "bg-surface-2 text-ink-3",
      )}
      aria-label={ok === true ? "已完成" : ok === false ? "未完成" : "無法檢查"}
    >
      {ok === true ? <CheckIcon className="size-3.5" /> : ok === false ? <XIcon className="size-3.5" /> : <AlertIcon className="size-3.5" />}
    </span>
  );
}

/** Info: (20261210 - Luphia) 統計數字。`compact` 用在側欄的小方格 */
export function AdminStat({ label, value, href, sub, compact }: { label: string; value: number | string; href?: string; sub?: string; compact?: boolean }) {
  const v = typeof value === "number" ? value.toLocaleString("zh-TW") : value;
  const body = compact ? (
    <div className="rounded-xl bg-surface-2 px-3 py-2">
      <div className="text-xs text-ink-3">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{v}</div>
    </div>
  ) : (
    <Panel className={cx("h-full", href && "transition hover:border-brand")}>
      <div className="text-2xl font-bold tabular-nums">{v}</div>
      <div className="text-xs text-ink-3">{label}</div>
      {sub && <div className="mt-0.5 text-xs text-danger">{sub}</div>}
    </Panel>
  );
  return href ? <Link href={href}>{body}</Link> : body;
}

/** Info: (20261210 - Luphia) 可複製的公開值（地址、tx hash）。不可用於任何機密值 */
export function CopyValue({ value, copy }: { value: string; copy?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="mt-1 flex max-w-full items-center gap-2 rounded-lg bg-surface-2 px-2 py-1 text-left font-mono text-xs text-ink-2 hover:text-ink"
      onClick={() =>
        navigator.clipboard?.writeText(copy ?? value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        })
      }
      title="複製"
    >
      <span className="min-w-0 break-all">{value}</span>
      <span className="shrink-0 font-sans text-[11px] text-ink-3">{copied ? "已複製" : "複製"}</span>
    </button>
  );
}

// Info: (20261210 - Luphia) ───────────────────────── 確認對話框 ─────────────────────────

export type ConfirmOptions = {
  title: string;
  /** Info: (20261210 - Luphia) 會發生什麼事、影響誰、能否復原 */
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Info: (20261210 - Luphia) danger：刪除、退件、停用、暫停、更換金鑰等 */
  tone?: "default" | "danger";
  /** Info: (20261210 - Luphia) 需要輸入這段文字才能確認（無法復原的操作） */
  requireText?: string;
  /** Info: (20261210 - Luphia) 需要填寫的欄位（例如原因）；確認後回傳填寫的內容 */
  input?: { label: string; placeholder?: string; minLength?: number; multiline?: boolean; initial?: string };
};

type Pending = ConfirmOptions & { resolve: (v: string | false) => void };
const ConfirmCtx = createContext<((o: ConfirmOptions) => Promise<string | false>) | null>(null);

/**
 * Info: (20261210 - Luphia)
 * 確認對話框：`const confirm = useConfirm(); const ok = await confirm({...})`
 * 取消時回傳 false；確認時回傳 input 的內容（沒有 input 時為空字串，所以請以 `=== false` 判斷取消）。
 */
export function useConfirm() {
  const c = useContext(ConfirmCtx);
  if (!c) throw new Error("useConfirm 需要在 ConfirmProvider 內使用");
  return c;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [p, setP] = useState<Pending | null>(null);
  const confirm = useCallback((o: ConfirmOptions) => new Promise<string | false>((resolve) => setP({ ...o, resolve })), []);
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      {p && (
        <ConfirmDialog
          key={p.title}
          o={p}
          onClose={(v) => {
            p.resolve(v);
            setP(null);
          }}
        />
      )}
    </ConfirmCtx.Provider>
  );
}

function ConfirmDialog({ o, onClose }: { o: Pending; onClose: (v: string | false) => void }) {
  const [typed, setTyped] = useState("");
  const [value, setValue] = useState(o.input?.initial ?? "");
  const box = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement | null>(null);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    if (first.current) first.current.focus();
    else box.current?.focus();
    // Info: (20261210 - Luphia) capture：先於頁面自己的 Escape（例如抽屜）處理，並阻止往下傳
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose(false);
      }
      if (e.key === "Tab" && box.current) {
        // Info: (20261210 - Luphia) 焦點留在對話框內
        const els = box.current.querySelectorAll<HTMLElement>("button, input, textarea");
        const list = [...els].filter((x) => !x.hasAttribute("disabled"));
        if (!list.length) return;
        const i = list.indexOf(document.activeElement as HTMLElement);
        if (e.shiftKey && i <= 0) {
          e.preventDefault();
          list[list.length - 1].focus();
        } else if (!e.shiftKey && i === list.length - 1) {
          e.preventDefault();
          list[0].focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      prev?.focus?.();
    };
  }, [onClose]);

  const textOk = !o.requireText || typed.trim().toLowerCase() === o.requireText.toLowerCase();
  const inputOk = !o.input || value.trim().length >= (o.input.minLength ?? 1);
  const ready = textOk && inputOk;
  const submit = () => ready && onClose(o.input ? value.trim() : "");

  return (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-black/50 p-4" onMouseDown={() => onClose(false)}>
      <div
        ref={box}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        tabIndex={-1}
        className="w-full max-w-md rounded-2xl border border-line bg-surface p-5 shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
        data-testid="confirm-dialog"
      >
        <div className="flex items-start gap-3">
          {o.tone === "danger" && (
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-danger-bg text-danger">
              <AlertIcon className="size-5" />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <h2 id="confirm-title" className="text-base font-semibold">{o.title}</h2>
            {o.body && <div className="mt-1.5 space-y-2 text-sm text-ink-2">{o.body}</div>}
          </div>
        </div>

        <form
          className="mt-4 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {o.input && (
            <label className="block">
              <span className="mb-1 block text-xs text-ink-3">{o.input.label}</span>
              {o.input.multiline ? (
                <textarea
                  ref={(el) => void (first.current ??= el)}
                  className={cx(inputCls, "h-24 py-2 text-sm")}
                  placeholder={o.input.placeholder}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                />
              ) : (
                <input ref={(el) => void (first.current ??= el)} className={cx(inputCls, "h-10 text-sm")} placeholder={o.input.placeholder} value={value} onChange={(e) => setValue(e.target.value)} />
              )}
            </label>
          )}
          {o.requireText && (
            <label className="block">
              <span className="mb-1 block text-xs text-ink-3">
                請輸入 <span className="font-mono font-semibold text-ink">{o.requireText}</span> 確認
              </span>
              <input
                ref={(el) => void (first.current ??= el)}
                className={cx(inputCls, "h-10 font-mono text-sm")}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
                data-testid="confirm-text"
              />
            </label>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="secondary" size="sm" onClick={() => onClose(false)}>
              {o.cancelLabel ?? "取消"}
            </Button>
            <Button type="submit" size="sm" variant={o.tone === "danger" ? "danger" : "primary"} disabled={!ready} testId="confirm-ok">
              {o.confirmLabel ?? "確認"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

// Info: (20261210 - Luphia) ───────────────────────── Toast ─────────────────────────

type ToastTone = "ok" | "danger" | "info";
type ToastItem = { id: number; tone: ToastTone; text: string };
type ToastApi = { ok: (text: string) => void; error: (e: unknown) => void; info: (text: string) => void };
const ToastCtx = createContext<ToastApi | null>(null);

/**
 * Info: (20261210 - Luphia)
 * 操作結果與錯誤訊息：`const toast = useToast(); toast.ok("已儲存"); toast.error(e)`。
 * 成功 4 秒、錯誤 10 秒後自動關閉，滑鼠停留時暫停；一次最多 4 則。
 * 必須留在畫面上的內容（只顯示一次的金鑰、邀請連結、檢查結果）不要用 toast，改用頁面上的 Notice。
 */
export function useToast() {
  const t = useContext(ToastCtx);
  if (!t) throw new Error("useToast 需要在 ToastProvider 內使用");
  return t;
}

let toastSeq = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((tone: ToastTone, text: string) => {
    const id = ++toastSeq;
    setItems((xs) => [...xs.filter((x) => x.text !== text), { id, tone, text }].slice(-4));
  }, []);
  const close = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const [api] = useState<ToastApi>(() => ({
    ok: (text) => push("ok", text),
    info: (text) => push("info", text),
    error: (e) => push("danger", typeof e === "string" ? e : errMsg(e)),
  }));
  return (
    <ToastCtx.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[80] flex flex-col items-center gap-2 px-4 sm:inset-x-auto sm:bottom-auto sm:right-5 sm:top-5 sm:items-end" aria-live="polite">
        {items.map((t) => (
          <Toast key={t.id} t={t} onClose={() => close(t.id)} />
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

function Toast({ t, onClose }: { t: ToastItem; onClose: () => void }) {
  const [hover, setHover] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const long = t.text.length > 160;
  useEffect(() => {
    if (hover || expanded) return;
    const h = setTimeout(onClose, t.tone === "danger" ? 10_000 : 4_000);
    return () => clearTimeout(h);
  }, [hover, expanded, onClose, t.tone]);
  const Icon = t.tone === "ok" ? CheckIcon : AlertIcon;
  return (
    <div
      role={t.tone === "danger" ? "alert" : "status"}
      className="pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-2xl border border-line bg-surface p-3 pr-2 text-sm shadow-xl"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      data-testid={`toast-${t.tone}`}
    >
      <span
        className={cx(
          "mt-px grid size-6 shrink-0 place-items-center rounded-full",
          t.tone === "ok" ? "bg-ok-bg text-ok" : t.tone === "danger" ? "bg-danger-bg text-danger" : "bg-brand-bg text-brand",
        )}
      >
        <Icon className="size-3.5" />
      </span>
      <div className="min-w-0 flex-1 py-0.5">
        <p className={cx("whitespace-pre-wrap break-words text-ink", long && !expanded && "line-clamp-3")}>{t.text}</p>
        {long && (
          <button type="button" className="mt-1 text-xs text-brand" onClick={() => setExpanded((x) => !x)}>
            {expanded ? "收起" : "顯示全部"}
          </button>
        )}
      </div>
      <button type="button" className="grid size-7 shrink-0 place-items-center rounded-lg text-ink-3 hover:bg-surface-2 hover:text-ink" onClick={onClose} aria-label="關閉">
        <XIcon className="size-3.5" />
      </button>
    </div>
  );
}
