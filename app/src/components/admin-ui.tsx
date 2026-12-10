"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertIcon, CheckIcon, XIcon } from "./icons";
import { Button, Notice, Panel, Spinner, cx, inputCls } from "./ui";

/**
 * 管理後台共用元件（設計規範見 docs/admin-design.md）。
 * 每一頁都用 AdminPage 作外框；區塊用 AdminSection 或 Panel；回饋用 AdminFeedback；
 * 會改變資料、影響使用者或無法復原的操作一律先經 useConfirm 的確認對話框，不使用 window.confirm／prompt。
 */

// ───────────────────────── 頁面外框 ─────────────────────────

const WIDTH = {
  /** 表單、設定 */
  narrow: "max-w-3xl",
  /** 一般頁面 */
  default: "max-w-5xl",
  /** 清單＋詳情、寬表格 */
  wide: "max-w-7xl",
} as const;

export function AdminPage({
  title,
  description,
  meta,
  actions,
  width = "default",
  children,
}: {
  title: string;
  /** 一句話說明這頁做什麼，或依據的條款 */
  description?: ReactNode;
  /** 右上角的次要資訊，例如「複核人：…」 */
  meta?: ReactNode;
  /** 右上角的操作：篩選、重新整理、新增 */
  actions?: ReactNode;
  width?: keyof typeof WIDTH;
  children: ReactNode;
}) {
  return (
    <div className={cx("mx-auto space-y-5 px-5 py-8", WIDTH[width])}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold">{title}</h1>
          {description && <p className="mt-1 max-w-3xl text-sm text-ink-2">{description}</p>}
        </div>
        {(meta || actions) && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {meta && <span className="whitespace-nowrap text-ink-3">{meta}</span>}
            {actions}
          </div>
        )}
      </header>
      {children}
    </div>
  );
}

/** 頁內的區塊標題（同一頁的分組） */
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

/** 錯誤與成功訊息：固定放在標題下方 */
export function AdminFeedback({ err, msg }: { err?: string | null; msg?: ReactNode }) {
  if (!err && !msg) return null;
  return (
    <div className="space-y-2" aria-live="polite">
      {err && <Notice tone="danger">{err}</Notice>}
      {msg && <Notice tone="ok">{msg}</Notice>}
    </div>
  );
}

export function AdminLoading() {
  return (
    <div className="flex justify-center py-10">
      <Spinner className="size-6 text-brand" />
    </div>
  );
}

/** 空狀態：放在 Panel 或區塊內 */
export function AdminEmpty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-ink-3">{children}</p>;
}

/** 檢查項目的狀態圓點 */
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

/** 統計數字。`compact` 用在側欄的小方格 */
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

/** 可複製的公開值（地址、tx hash）。不可用於任何機密值 */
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

// ───────────────────────── 確認對話框 ─────────────────────────

export type ConfirmOptions = {
  title: string;
  /** 會發生什麼事、影響誰、能否復原 */
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** danger：刪除、退件、停用、暫停、更換金鑰等 */
  tone?: "default" | "danger";
  /** 需要輸入這段文字才能確認（無法復原的操作） */
  requireText?: string;
  /** 需要填寫的欄位（例如原因）；確認後回傳填寫的內容 */
  input?: { label: string; placeholder?: string; minLength?: number; multiline?: boolean; initial?: string };
};

type Pending = ConfirmOptions & { resolve: (v: string | false) => void };
const ConfirmCtx = createContext<((o: ConfirmOptions) => Promise<string | false>) | null>(null);

/**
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
    // capture：先於頁面自己的 Escape（例如抽屜）處理，並阻止往下傳
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose(false);
      }
      if (e.key === "Tab" && box.current) {
        // 焦點留在對話框內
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
