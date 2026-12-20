/** Info: (20260927 - Luphia) Passkey 圖示（人像＋鑰匙，對應 FIDO Alliance 的 passkey 標誌語意） */
export function PasskeyIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="9" cy="7.5" r="3.5" />
      <path d="M2.5 20v-1a5.5 5.5 0 0 1 5.5-5.5h2.5" />
      <circle cx="17.5" cy="11.5" r="2.5" />
      <path d="M17.5 14v6.5l1.5-1.2-1-1.3 1-1.2-1.5-1" />
    </svg>
  );
}

/** Info: (20260927 - Luphia) QR code 掃描圖示 */
export function ScanIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M4 12h16" />
    </svg>
  );
}

/** Info: (20260927 - Luphia) 身分證圖示（底部導覽中央按鈕） */
export function IdCardIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
      <circle cx="8.5" cy="11" r="2.2" />
      <path d="M5.3 16.2c.6-1.5 1.8-2.3 3.2-2.3s2.6.8 3.2 2.3M14.5 10h4M14.5 13h3" />
    </svg>
  );
}

/** Info: (20261209 - Luphia) 線條圖示共用外框（取代畫面上的 emoji 與符號） */
function Line({ className, d, strokeWidth = 1.9 }: { className?: string; d: string; strokeWidth?: number }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  );
}

/** Info: (20261209 - Luphia) 打勾（成功、通過） */
export function CheckIcon({ className }: { className?: string }) {
  return <Line className={className} d="M5 12.5l4.5 4.5L19 7.5" strokeWidth={2.2} />;
}

/** Info: (20261209 - Luphia) 叉號（失敗、關閉） */
export function XIcon({ className }: { className?: string }) {
  return <Line className={className} d="M6 6l12 12M18 6L6 18" strokeWidth={2.2} />;
}

/** Info: (20261209 - Luphia) 警示三角形 */
export function AlertIcon({ className }: { className?: string }) {
  return <Line className={className} d="M12 4l9 16H3zM12 10v4.5M12 17.5v.01" />;
}

/** Info: (20261209 - Luphia) 地圖定位點 */
export function PinIcon({ className }: { className?: string }) {
  return <Line className={className} d="M12 21s-6-5.5-6-11a6 6 0 0112 0c0 5.5-6 11-6 11zM12 12.2a2.2 2.2 0 100-4.4 2.2 2.2 0 000 4.4z" />;
}

/** Info: (20261209 - Luphia) 迴紋針（檔案） */
export function ClipIcon({ className }: { className?: string }) {
  return <Line className={className} d="M20 11.5l-7.8 7.8a5 5 0 01-7.1-7.1l8.5-8.5a3.3 3.3 0 014.7 4.7l-8.5 8.5a1.7 1.7 0 01-2.4-2.4l7.8-7.8" />;
}

/** Info: (20261209 - Luphia) 筆（簽署） */
export function PenIcon({ className }: { className?: string }) {
  return <Line className={className} d="M4 20h4L19 9a2.8 2.8 0 00-4-4L4 16zM13.5 6.5l4 4" />;
}

/** Info: (20261209 - Luphia) 電話 */
export function PhoneIcon({ className }: { className?: string }) {
  return <Line className={className} d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2" />;
}

/** Info: (20261211 - Luphia) 垃圾桶（刪除） */
export function TrashIcon({ className }: { className?: string }) {
  return <Line className={className} d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 002 2h8a2 2 0 002-2l1-12M9 7V4h6v3" />;
}
