"use client";

import { useRef, useState } from "react";
import { CardBack, CardFront, Contactless, type CardFinish } from "./cafeca-card";
import { CheckIcon, XIcon } from "./icons";
import styles from "./card-preview.module.css";

const samples = {
  出示: { action: "只出示一項", title: "年滿 18 歲", detail: "活動入場 · 限本次", effect: "姓名、生日不會交付" },
  登入: { action: "個人登入", title: "松林書店", detail: "books.example", effect: "僅供登入，不提供姓名" },
  簽署: { action: "代表青禾公司簽署", title: "採購合約 v3", detail: "核對碼　4F71 9C2E", effect: "簽署文件，不會付款" },
  付款: { action: "AI 助理請款", title: "2.50 BOLT", detail: "收款方　青葉翻譯", effect: "單次付款，不授權續扣" },
};

type Scene = "待機" | keyof typeof samples;
type Result = "confirmed" | "cancelled" | null;

export function ExampleScreen({ scene, result }: { scene: Scene; result: Result }) {
  if (scene === "待機") {
    return (
      <div className={styles.center}>
        <Contactless />
        <strong>等待感應</strong>
        <span>靠近手機讀取請求</span>
      </div>
    );
  }
  if (result) {
    return (
      <div className={styles.center}>
        {result === "confirmed" ? <CheckIcon /> : <XIcon />}
        <strong>{result === "confirmed" ? "已模擬確認" : "已取消"}</strong>
        <span>未簽署或傳送資料</span>
      </div>
    );
  }
  const sample = samples[scene];
  return (
    <div className={styles.sample}>
      <div className={styles.heading}>
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" aria-hidden>
          <rect x="4" y="8.5" width="12" height="9" rx="2" />
          <path d="M6.5 8.5V6a3.5 3.5 0 0 1 7 0v2.5M10 12v2.5" />
        </svg>
        待確認<span>模擬</span>
      </div>
      <div className={styles.intent}>
        <span>{sample.action}</span>
        <strong>{sample.title}</strong>
        <span>{sample.detail}</span>
      </div>
      <div className={styles.effect}>{sample.effect}</div>
    </div>
  );
}

/** Info: (20261226 - Luphia) 體驗只用固定範例及元件狀態，不讀卡、不呼叫錢包或簽章流程。 */
export function CardPreview({ startOnBack = false }: { startOnBack?: boolean }) {
  const [back, setBack] = useState(startOnBack);
  const [finish, setFinish] = useState<CardFinish>("graphite");
  const [scene, setScene] = useState<Scene>("登入");
  const [result, setResult] = useState<Result>(null);
  const active = back && scene !== "待機" && !result;

  function preview(next: Scene) {
    setScene(next);
    setResult(null);
    setBack(true);
  }

  return (
    <section aria-label="直式卡片體驗" className={styles.preview}>
      <div className={styles.stage}>
        <div className="flip">
          <div className={back ? "flip-inner flipped" : "flip-inner"}>
            <div className="flip-face" inert={back} aria-hidden={back}><CardFront finish={finish} /></div>
            <div className="flip-face flip-back" inert={!back} aria-hidden={!back}>
              <CardBack
                finish={finish}
                onConfirm={active ? () => setResult("confirmed") : undefined}
                onCancel={active ? () => setResult("cancelled") : undefined}
              >
                <ExampleScreen scene={scene} result={result} />
              </CardBack>
            </div>
          </div>
        </div>
        <div className={styles.tools}>
          <button type="button" className={styles.flip} aria-pressed={back} onClick={() => setBack(!back)}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M7 6V3h10v3M7 17v4h10v-4M4.5 9C3 9.7 2 10.8 2 12c0 2.2 4.5 4 10 4s10-1.8 10-4c0-1.2-1-2.3-2.5-3M8 12l-3 3 3 3" />
            </svg>
            {back ? "翻回正面" : "翻到背面"}
          </button>
          <div role="group" aria-label="卡片材質" className={styles.swatches}>
            <button type="button" aria-label="石墨黑" aria-pressed={finish === "graphite"} onClick={() => setFinish("graphite")} />
            <button type="button" aria-label="珍珠白" aria-pressed={finish === "pearl"} onClick={() => setFinish("pearl")} />
          </div>
        </div>
      </div>
      <div className={styles.scenes} role="group" aria-label="模擬情境">
        {(["待機", "登入", "簽署", "付款"] as const).map((s) => (
          <button type="button" key={s} aria-pressed={back && scene === s} onClick={() => preview(s)}>{s}</button>
        ))}
      </div>
      {back && result ? (
        <button type="button" className={styles.again} onClick={() => preview(scene)}>再試一次</button>
      ) : (
        <p className={styles.note}>體驗使用範例資料，不讀取指紋、不簽署。</p>
      )}
    </section>
  );
}

/** Info: (20261226 - Luphia) 開戶頁只掛載範例卡。關閉即丟棄試按結果，不觸發登入或申請。 */
export function CardPreviewTrigger({ disabled, onDark = false }: { disabled: boolean; onDark?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={onDark ? "w-24 shrink-0 cursor-pointer rounded-xl text-center lg:w-full lg:max-w-[270px]" :
          "mx-auto mb-4 w-full max-w-[clamp(110px,18dvh,164px)] cursor-pointer rounded-xl text-center"}
        aria-haspopup="dialog"
        aria-label="翻到卡背體驗 CAFECA 卡"
        disabled={disabled}
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
      >
        <CardFront className="-rotate-3" />
        <span className={onDark ? "mt-4 block text-sm font-semibold text-white underline underline-offset-4 lg:mx-auto lg:mt-7 lg:w-fit lg:rounded-xl lg:border lg:border-white/45 lg:px-6 lg:py-3 lg:no-underline" :
          "mt-4 block text-sm font-medium text-brand"}>翻到卡背體驗</span>
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="demo-title"
        className="m-auto max-h-[96dvh] w-[94vw] max-w-sm overflow-y-auto overscroll-contain rounded-3xl bg-surface px-4 py-2 text-ink shadow-2xl backdrop:bg-black/60"
        onClose={() => setOpen(false)}
      >
        <div className="mb-2 flex items-center justify-between">
          <h2 id="demo-title" className="font-semibold">CAFECA 卡片體驗</h2>
          <button
            className="grid size-11 cursor-pointer place-items-center rounded-full text-ink-2 hover:bg-surface-2"
            type="button"
            onClick={() => dialog.current?.close()}
            aria-label="關閉卡片體驗"
          >
            <XIcon className="size-5" />
          </button>
        </div>
        {open && <CardPreview startOnBack />}
      </dialog>
    </>
  );
}
