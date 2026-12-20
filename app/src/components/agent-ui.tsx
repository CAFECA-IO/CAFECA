"use client";

import type { ReactNode } from "react";
import { cx } from "./ui";

/** Info: (20261209 - Luphia) AI 標記：Agent 在用戶面前一律帶這個標記，與人的代稱區隔 */
export function AiBadge({ className }: { className?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-1 rounded-md bg-brand-bg px-1.5 py-0.5 text-[11px] font-semibold leading-none text-brand", className)} data-testid="ai-badge">
      <SparkIcon className="size-3" />
      AI
    </span>
  );
}

/** Info: (20261209 - Luphia) 星芒（AI） */
export function SparkIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M12 2.5l1.9 5.6a3 3 0 001.9 1.9l5.7 2-5.7 2a3 3 0 00-1.9 1.9L12 21.5l-1.9-5.6a3 3 0 00-1.9-1.9L2.5 12l5.7-2a3 3 0 001.9-1.9z" />
    </svg>
  );
}

/** Info: (20261209 - Luphia) 鈴鐺（通知） */
export function BellIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M18 16v-5a6 6 0 00-12 0v5l-1.5 2h15zM10 20.5a2 2 0 004 0" />
    </svg>
  );
}

/** Info: (20261209 - Luphia) Agent 的頭像：名稱首字＋AI 星芒，不使用 Agent 自訂圖片（避免冒用品牌） */
export function AgentAvatar({ name, className }: { name: string; className?: string }) {
  return (
    <span className={cx("relative grid size-11 shrink-0 place-items-center rounded-2xl border border-line bg-surface-2 text-lg font-semibold text-ink", className)} aria-hidden>
      {[...name][0]?.toUpperCase()}
      <span className="absolute -bottom-1 -right-1 grid size-5 place-items-center rounded-full bg-brand text-white">
        <SparkIcon className="size-3" />
      </span>
    </span>
  );
}

export type PublicAgent = {
  id: string;
  name: string;
  purpose: string;
  homepage: string | null;
  scopes: string[];
  company: { entity: string; name: string; ubn: string | null; verified: boolean };
  status: string;
  active: boolean;
};

/** Info: (20261209 - Luphia) Agent 名稱列：頭像、名稱、AI 標記、負責公司 */
export function AgentTitle({ agent, right }: { agent: Pick<PublicAgent, "name" | "company">; right?: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <AgentAvatar name={agent.name} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate font-semibold">{agent.name}</span>
          <AiBadge />
        </div>
        <div className="truncate text-xs text-ink-3">
          負責公司：{agent.company.name}
          {agent.company.ubn && <span className="ml-1 font-mono">（統編 {agent.company.ubn}）</span>}
        </div>
      </div>
      {right}
    </div>
  );
}

export const SCOPE_TEXT: Record<string, { name: string; desc: string }> = {
  notify: { name: "傳送通知", desc: "在 CAFECA 收件匣傳送通知給你" },
  chat: { name: "對話", desc: "與你在 CAFECA 聊天室對話與傳送檔案" },
  info: { name: "索取資料", desc: "請你填寫資料或提供實名資訊（每次仍需你同意）" },
  sign: { name: "請求簽章", desc: "請你簽署訊息（每次仍需你以 Passkey 確認）" },
};
