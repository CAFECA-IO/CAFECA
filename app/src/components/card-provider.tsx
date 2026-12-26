"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { cardSign, getCard } from "@/lib/card-sim";
import { reviewPages, type ReviewPage } from "@/lib/card-review";
import { ctxdOf, type CardConfirm } from "@/lib/client";
import { CardBack, Contactless } from "./cafeca-card";
import { AlertIcon } from "./icons";
import { Button } from "./ui";

type Pending = Parameters<CardConfirm>[0] & {
  id: number;
  pages: ReviewPage[];
  resolve: (v: Awaited<ReturnType<CardConfirm>>) => void;
  reject: (e: Error) => void;
};

const Ctx = createContext<CardConfirm>(async () => {
  throw new Error("CardProvider missing");
});

export function useCardConfirm() {
  return useContext(Ctx);
}

export function CardProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const request = useRef<Pending | null>(null);
  const sequence = useRef(0);
  const confirm = useCallback<CardConfirm>(
    ({ summaries, challenge, title }) =>
      new Promise((resolve, reject) => {
        if (request.current) return reject(new Error("請先完成目前的卡片操作"));
        // Info: (20261226 - Luphia) 畫面與 ctxd 共用同一份請求快照，避免等候期間被呼叫端改寫。
        const snapshot = summaries.map((s) => ({ ...s }));
        const pages = reviewPages(snapshot);
        if (!pages.length) return reject(new Error("沒有可供卡片核對的操作"));
        const p = { id: ++sequence.current, summaries: snapshot, pages, challenge, title, resolve, reject };
        request.current = p;
        setPending(p);
      }),
    [],
  );

  useEffect(() => () => {
    request.current?.reject(new Error("已離開卡片確認畫面"));
    request.current = null;
  }, []);

  return (
    <Ctx.Provider value={confirm}>
      {children}
      {pending && (
        <CardDialog key={pending.id} pending={pending} close={() => {
          if (request.current !== pending) return;
          request.current = null;
          setPending(null);
        }} />
      )}
    </Ctx.Provider>
  );
}

function CardDialog({ pending, close }: { pending: Pending; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [phase, setPhase] = useState<"tap" | "reading" | "confirm" | "signing">("tap");
  const [index, setIndex] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const signing = useRef(false);
  const page = pending.pages[index];
  const last = index === pending.pages.length - 1;
  const ready = phase === "confirm" && last;

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  const cancel = () => {
    if (signing.current) return;
    close();
    pending.reject(new Error("已在卡片上取消"));
  };

  const tap = async () => {
    if (phase !== "tap") return;
    setErr(null);
    setPhase("reading");
    try {
      const card = await getCard();
      if (!card) throw new Error("找不到模擬卡，請使用綁定時的瀏覽器或到「卡片」頁申請。");
      setPhase("confirm");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "無法讀取模擬卡");
      setPhase("tap");
    }
  };

  const fingerprint = async () => {
    if (!ready || signing.current) return;
    signing.current = true;
    setErr(null);
    setPhase("signing");
    try {
      const result = await cardSign(pending.challenge, ctxdOf(pending.summaries));
      close();
      pending.resolve(result);
    } catch (e) {
      signing.current = false;
      setErr(e instanceof Error ? e.message : "簽署失敗");
      setPhase("confirm");
    }
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby="card-title"
      aria-describedby="card-notice"
      onCancel={(event) => { event.preventDefault(); cancel(); }}
      className="m-auto max-h-[96dvh] w-[94vw] max-w-sm overflow-y-auto overscroll-contain rounded-3xl bg-surface p-3 text-ink shadow-2xl backdrop:bg-black/60"
    >
      <h3 id="card-title" className="text-center text-base font-semibold">{pending.title ?? "請核對卡片操作"}</h3>
      <p id="card-notice" className="mb-3 mt-1 text-center text-sm text-ink-2">
        模擬卡按鍵會簽署 {pending.summaries.length} 筆，不讀取指紋。
      </p>
      <CardBack
        className="mx-auto max-w-[clamp(218px,60dvh-116px,252px)]"
        onCancel={phase === "signing" ? undefined : cancel}
        onConfirm={ready ? fingerprint : undefined}
      >
        {phase === "tap" || phase === "reading" ? (
          <div className="grid h-full place-content-center justify-items-center gap-2">
            <Contactless className="size-10" />
            <strong className="text-base">{phase === "reading" ? "讀取模擬卡…" : "等待感應"}</strong>
          </div>
        ) : phase === "signing" ? (
          <strong className="grid h-full place-content-center text-base">卡片簽署中…</strong>
        ) : (
          <div key={index} className="flex h-full min-h-0 flex-col gap-1 overflow-auto">
            <div className="flex flex-wrap justify-between border-b pb-1 text-[clamp(11px,5cqw,12px)] font-semibold">
              <span>第 {page.operation}／{pending.summaries.length} 筆</span>
              <span>{page.network}</span>
            </div>
            <strong className="flex items-center gap-1 text-base">
              {page.warn && <AlertIcon className="size-4 shrink-0" />}{page.title}
            </strong>
            <span className="text-xs">{page.field}</span>
            <span className="font-mono text-[clamp(12px,5.2cqw,14px)] leading-[1.28]">{page.value}</span>
          </div>
        )}
      </CardBack>
      {err && <p role="alert" className="mt-3 text-sm text-danger">{err}</p>}
      {(phase === "tap" || phase === "reading") && (
        <Button className="mt-4 w-full" onClick={tap} busy={phase === "reading"}>
          <Contactless className="size-5" /> 將卡片靠近手機（模擬）
        </Button>
      )}
      {phase === "confirm" && (
        <div className="mt-3">
          {pending.pages.length > 1 && (
            <div className="flex items-center justify-between gap-1">
              <Button variant="secondary" disabled={index === 0} onClick={() => setIndex(index - 1)}>上一頁</Button>
              <span aria-live="polite" className="text-sm tabular-nums">{index + 1} / {pending.pages.length}</span>
              <Button variant="secondary" disabled={last} onClick={() => setIndex(index + 1)}>下一頁</Button>
            </div>
          )}
          <p className="mt-2 text-center text-sm text-ink-2">{last ? "核對無誤後，按右側指紋鍵簽署。" : "請逐頁核對，最後一頁才可簽署。"}</p>
        </div>
      )}
    </dialog>
  );
}
