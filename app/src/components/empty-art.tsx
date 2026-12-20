import type { ReactNode } from "react";

/**
 * Info: (20261211 - Luphia)
 * 空狀態的靜態插圖（原創；不使用動畫）。
 * 統一構圖：淡紫圓形背景＋中央的主題物件＋左下角的小鯨魚，顏色全部取自 CSS 變數，淺色與深色模式自動切換。
 */
export type EmptyArtKind =
  | "chat"
  | "invite"
  | "contacts"
  | "agent"
  | "notice"
  | "file"
  | "ticket"
  | "search"
  | "list"
  | "done"
  | "error";

const C = {
  bg: "var(--brand-bg)",
  surface: "var(--surface)",
  line: "var(--line)",
  ink3: "var(--ink-3)",
  brand: "var(--brand)",
  brand2: "var(--brand-2)",
  brand3: "var(--brand-3)",
  ok: "var(--ok)",
  danger: "var(--danger)",
};

/** Info: (20261211 - Luphia) 物件的外框樣式 */
const card = { fill: C.surface, stroke: C.ink3, strokeWidth: 2, strokeLinejoin: "round" as const };
const stroke = { fill: "none", stroke: C.ink3, strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

function Whale() {
  return (
    <g>
      {/* Info: (20261211 - Luphia) 噴水 */}
      <path d="M47 77 V71 M47 71 C45 67.5 41.5 67.5 40 70 M47 71 C49 67.5 52.5 67.5 54 70" fill="none" stroke={C.brand} strokeWidth="1.6" strokeLinecap="round" />
      {/* Info: (20261211 - Luphia) 尾鰭 */}
      <path d="M6 84 Q11 91 18 93 Q11 95 6 103 Q13 102 21 97 L21 90 Q13 85 6 84 Z" fill={C.brand} />
      {/* Info: (20261211 - Luphia) 身體 */}
      <path d="M17 93 C18 85 28 79 41 79 C53 79 61 85 61 93 C61 100 54 105 42 105 C31 105 22 100 17 93 Z" fill={C.brand} />
      <path d="M27 100 C35 104 49 104 57 98" fill="none" stroke={C.brand3} strokeWidth="2" strokeLinecap="round" />
      {/* Info: (20261211 - Luphia) 胸鰭 */}
      <path d="M36 101 Q37 108 44 109 Q42 104 41 101 Z" fill={C.brand} />
      <circle cx="51" cy="90" r="2.3" fill={C.surface} />
      <circle cx="51.6" cy="90.4" r="1.15" fill="var(--ink)" />
      <ellipse cx="46" cy="95.5" rx="2.6" ry="1.5" fill={C.brand2} opacity=".55" />
    </g>
  );
}

function Badge({ x, y, color, children }: { x: number; y: number; color: string; children: ReactNode }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <circle r="9" fill={color} />
      <g stroke={C.surface} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none">
        {children}
      </g>
    </g>
  );
}

const OBJECTS: Record<EmptyArtKind, ReactNode> = {
  chat: (
    <g>
      <path d="M58 30 h46 a8 8 0 0 1 8 8 v22 a8 8 0 0 1 -8 8 h-30 l-10 9 v-9 h-6 a8 8 0 0 1 -8 -8 v-22 a8 8 0 0 1 8 -8 z" {...card} />
      {[70, 81, 92].map((x) => (
        <circle key={x} cx={x} cy="49" r="3" fill={C.brand} />
      ))}
      <path d="M100 58 h16 a6 6 0 0 1 6 6 v12 a6 6 0 0 1 -6 6 h-2 v6 l-7 -6 h-7 a6 6 0 0 1 -6 -6" {...card} />
    </g>
  ),
  invite: (
    <g>
      <rect x="56" y="38" width="62" height="42" rx="6" {...card} />
      <path d="M58 41 L87 63 L116 41" {...stroke} />
      <Badge x={116} y={38} color={C.brand2}>
        <path d="M-4 0 h8 M0 -4 v8" />
      </Badge>
    </g>
  ),
  contacts: (
    <g>
      <rect x="54" y="30" width="44" height="54" rx="8" {...card} />
      <circle cx="76" cy="48" r="8" {...stroke} />
      <path d="M63 74 C65 66 70 62 76 62 C82 62 87 66 89 74" {...stroke} />
      <rect x="86" y="40" width="36" height="44" rx="8" {...card} />
      <circle cx="104" cy="55" r="6" {...stroke} />
      <path d="M94 76 C96 70 99 67 104 67 C109 67 112 70 114 76" {...stroke} />
    </g>
  ),
  agent: (
    <g>
      <rect x="58" y="30" width="54" height="50" rx="12" {...card} />
      <path d="M85 40 l3.6 9.4 9.4 3.6 -9.4 3.6 -3.6 9.4 -3.6 -9.4 -9.4 -3.6 9.4 -3.6 z" fill={C.brand} />
      <path d="M104 30 l1.6 4 4 1.6 -4 1.6 -1.6 4 -1.6 -4 -4 -1.6 4 -1.6 z" fill={C.brand3} />
    </g>
  ),
  notice: (
    <g>
      <path d="M85 30 C74 30 67 38 67 49 V62 L61 70 H109 L103 62 V49 C103 38 96 30 85 30 Z" {...card} />
      <path d="M79 75 C80 80 90 80 91 75" {...stroke} />
      <circle cx="102" cy="35" r="6" fill={C.brand2} />
    </g>
  ),
  file: (
    <g>
      <path d="M56 36 a6 6 0 0 1 6 -6 h14 l6 7 h28 a6 6 0 0 1 6 6 v34 a6 6 0 0 1 -6 6 h-48 a6 6 0 0 1 -6 -6 z" {...card} />
      <path d="M56 46 H116" {...stroke} />
      <path d="M76 62 h20" stroke={C.brand} strokeWidth="2.5" strokeLinecap="round" />
    </g>
  ),
  ticket: (
    <g>
      <path d="M54 38 h66 v10 a6 6 0 0 0 0 12 v10 h-66 v-10 a6 6 0 0 0 0 -12 z" {...card} />
      <path d="M98 40 v28" stroke={C.ink3} strokeWidth="2" strokeDasharray="3 4" strokeLinecap="round" />
      <path d="M64 50 h22 M64 58 h14" stroke={C.brand} strokeWidth="2.5" strokeLinecap="round" />
    </g>
  ),
  search: (
    <g>
      <circle cx="80" cy="52" r="20" {...card} />
      <path d="M95 67 L110 82" stroke={C.ink3} strokeWidth="5" strokeLinecap="round" />
      <path d="M72 52 h16" stroke={C.brand} strokeWidth="2.5" strokeLinecap="round" />
    </g>
  ),
  list: (
    <g>
      <rect x="62" y="30" width="48" height="56" rx="7" {...card} />
      <rect x="76" y="25" width="20" height="9" rx="3" fill={C.surface} stroke={C.ink3} strokeWidth="2" />
      {[46, 58, 70].map((y) => (
        <g key={y}>
          <circle cx="72" cy={y} r="2.4" fill={C.brand} />
          <path d={`M79 ${y} h22`} stroke={C.line} strokeWidth="3" strokeLinecap="round" />
        </g>
      ))}
    </g>
  ),
  done: (
    <g>
      <circle cx="86" cy="54" r="24" {...card} />
      <path d="M75 54 l8 8 l14 -15" fill="none" stroke={C.ok} strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
    </g>
  ),
  error: (
    <g>
      <path d="M68 72 a14 14 0 0 1 -1 -28 a18 18 0 0 1 34 -4 a14 14 0 0 1 4 32 z" {...card} />
      <path d="M86 46 v12" stroke={C.danger} strokeWidth="3.5" strokeLinecap="round" />
      <circle cx="86" cy="65" r="2.2" fill={C.danger} />
    </g>
  ),
};

export function EmptyArt({ kind, className }: { kind: EmptyArtKind; className?: string }) {
  return (
    <svg viewBox="0 0 160 120" className={className} aria-hidden="true" focusable="false">
      <circle cx="84" cy="56" r="46" fill={C.bg} />
      <ellipse cx="84" cy="110" rx="44" ry="4" fill={C.line} opacity=".7" />
      {OBJECTS[kind]}
      <Whale />
    </svg>
  );
}
