"use client";

import { useEffect, useState, type ReactNode } from "react";
import QRCode from "qrcode";
import { cx } from "./ui";

/** Info: (20261207 - Luphia) 身分證與票券共用：直式翻面卡片、QR code、卡面欄位 */

/** Info: (20261207 - Luphia) 直式卡片，點擊或按鈕觸發 3D 翻轉到背面 */
export function FlipCard({ front, back, flipped, onFlip, label }: { front: ReactNode; back: ReactNode; flipped: boolean; onFlip: () => void; label: string }) {
  return (
    <div className="flip h-full">
      <div
        role="button"
        tabIndex={0}
        aria-label={`${label}（點擊翻面）`}
        aria-pressed={flipped}
        onClick={onFlip}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onFlip())}
        className={cx("flip-inner cursor-pointer", flipped && "flipped")}
      >
        <div className="flip-face" aria-hidden={flipped}>{front}</div>
        <div className="flip-face flip-back" aria-hidden={!flipped}>{back}</div>
      </div>
    </div>
  );
}

export function useQr(text: string) {
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    QRCode.toDataURL(text, { margin: 1, width: 360, errorCorrectionLevel: "M" }).then(setQr).catch(() => undefined);
  }, [text]);
  return qr;
}

export function Info({ k, v, light }: { k: string; v: ReactNode; light?: boolean }) {
  return (
    <div>
      <dt className={cx("text-[11px]", light ? "text-white/60" : "text-white/50")}>{k}</dt>
      <dd className="font-medium">{v}</dd>
    </div>
  );
}
