"use client";

import { useId, type ReactNode } from "react";
import { CafecaMark } from "./cafeca-logo";
import { XIcon } from "./icons";
import styles from "./cafeca-card.module.css";

export function Contactless({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" aria-hidden>
      <path d="M4 9.2a5.5 5.5 0 0 1 0 5.6M7.8 7.2a9.5 9.5 0 0 1 0 9.6M11.6 5.2a13.5 13.5 0 0 1 0 13.6M15.4 3.2a17.5 17.5 0 0 1 0 17.6" />
    </svg>
  );
}

export type CardFinish = "graphite" | "pearl";

/** Info: (20261226 - Luphia) 品牌顏色集中在卡面下方的細線。標誌的金屬光澤與沿邊紋理使用各張卡獨立的漸層。 */
export function CardFront({ className = "", finish = "graphite" }: { className?: string; finish?: CardFinish }) {
  const id = useId();
  return (
    <span className={[styles.face, styles.front, className].join(" ")} data-finish={finish} role="img" aria-label="CAFECA 直式會員卡正面">
      <svg className={styles.lines} viewBox="0 0 270 428" fill="none" aria-hidden>
        <defs>
          <linearGradient id={id + "foil"} x1="0" y1="1" x2="1" y2="0">
            <stop stopColor="var(--foil)" />
            <stop offset=".32" stopColor="var(--shine)" />
            <stop offset=".54" stopColor="var(--foil)" />
            <stop offset=".78" stopColor="var(--sheen)" />
            <stop offset="1" stopColor="var(--foil)" />
          </linearGradient>
          <linearGradient id={id + "arc"} x1="0" y1="0" x2="1" y2="0">
            <stop stopColor="#8374d6" />
            <stop offset=".29" stopColor="#c279f5" />
            <stop offset=".57" stopColor="#f385be" />
            <stop offset=".82" stopColor="#ffa373" />
            <stop offset="1" stopColor="#ffd39e" />
          </linearGradient>
        </defs>
        <g stroke={"url(#" + id + "arc)"}>
          {Array.from({ length: 31 }, (_, i) => (
            <path key={i} strokeWidth={i === 0 ? 1.4 : .76} opacity={1 - i * .029}
              d={["M-10", 236 + 5.1 * i, "C90", 370 - 1.85 * i, 215 + 1.6 * i, 265 + 5.1 * i, 290, 100 + 7.7 * i].join(" ")} />
          ))}
        </g>
      </svg>
      <span className={styles.wordmark}>CAFECA</span>
      <Contactless className={styles.nfc} />
      <CafecaMark className={styles.emblem} fill={"url(#" + id + "foil)"} />
      <span className={styles.member}>MEMBER</span>
      <span className={styles.register} aria-hidden />
    </span>
  );
}

type CardBackProps = {
  children: ReactNode;
  className?: string;
  finish?: CardFinish;
  onCancel?: () => void;
  onConfirm?: () => void;
};

/** Info: (20261226 - Luphia) 卡背依實體位置固定左側取消、右側指紋確認。語系和卡面材質均不改變鍵位。 */
export function CardBack({ children, className = "", finish = "graphite", onCancel, onConfirm }: CardBackProps) {
  return (
    <div className={[styles.face, styles.back, className].join(" ")} data-finish={finish} role="group" aria-label="CAFECA 卡背面">
      <div className={styles.engraving}><CafecaMark /> CAFECA</div>
      <span className={styles.light} data-lit={!!onConfirm} aria-hidden />
      <div className={styles.paper} role="status" aria-atomic="true">{children}</div>
      <div className={styles.controls} dir="ltr">
        <button type="button" className={styles.cancel} disabled={!onCancel} onClick={onCancel}>
          <span><XIcon /></span>
          取消
        </button>
        <button type="button" className={styles.confirm} disabled={!onConfirm} onClick={onConfirm} aria-label="按指紋確認">
          <span aria-hidden>
            <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
              <path d="M7 6.4a13.9 13.9 0 0 1 18 0M4 15.7a12 12 0 0 1 24 .1v3" />
              <path d="M3.8 19.4c0 1-.3 2-.7 2.7m3.2 3.1c1.2-2.7 1.3-5.7 1.3-9.3a8.4 8.4 0 0 1 16.8 0c0 3.9 0 6.6-.9 10.1" />
              <path d="M9.6 27.6c.6-1.5 1.1-3 1.3-4.8m.4-3.6v-3.3a4.7 4.7 0 1 1 9.4 0c0 5.4-.3 9.3-1.6 13M16 15.9c0 5.8-.6 9.4-2.1 13.1" />
            </svg>
          </span>
          指紋確認
        </button>
      </div>
    </div>
  );
}
