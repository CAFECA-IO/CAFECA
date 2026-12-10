"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { AgentAvatar, AiBadge } from "@/components/agent-ui";
import { AppShell } from "@/components/app-shell";
import { useInbox } from "@/components/inbox-provider";
import { Badge, Button, Spinner, cx, errMsg, useToast } from "@/components/ui";

type Notice = {
  id: string;
  title: string;
  body: string;
  url: string | null;
  importance: "normal" | "important";
  createdAt: number;
  read: boolean;
  agent: { id: string; name: string; company: string } | null;
};

const when = (t: number, now: number) => {
  const d = now - t;
  if (d < 60_000) return "剛剛";
  if (d < 3_600_000) return `${Math.floor(d / 60_000)} 分鐘前`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)} 小時前`;
  return new Date(t).toLocaleDateString("zh-TW");
};

/** 通知：AI Agent 送來的通知，標示 AI 與負責公司 */
export default function NoticesPage() {
  return (
    <AppShell title="通知">
      <Body />
    </AppShell>
  );
}

function Body() {
  const toast = useToast();
  const { refreshNotices } = useInbox();
  const [list, setList] = useState<Notice[] | null>(null);
  const [now] = useState(() => Date.now());
  const router = useRouter();
  /** 從聊天室或其他頁點鈴鐺進來：顯示返回，回到原本的畫面（聊天室依網址重新開啟） */
  const [canBack] = useState(() => typeof window !== "undefined" && window.history.length > 1);
  const backBtn = canBack && (
    <button onClick={() => router.back()} className="flex items-center gap-1 text-sm text-brand" data-testid="notices-back">
      <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M15 5l-7 7 7 7" />
      </svg>
      返回
    </button>
  );

  const load = useCallback(async () => {
    const r = await api<{ notices: Notice[] }>("/api/agents/notices?limit=100").catch(() => ({ notices: [] as Notice[] }));
    setList(r.notices);
    // 打開頁面即視為已讀
    if (r.notices.some((n) => !n.read)) {
      await api("/api/agents/notices", { ids: "all" }).catch(() => undefined);
      refreshNotices();
    }
  }, [refreshNotices]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const report = async (n: Notice) => {
    if (!n.agent) return;
    const reason = window.prompt(`檢舉「${n.agent.name}」的原因（例如騷擾、詐騙、冒用）：`);
    if (reason === null) return;
    try {
      await api(`/api/agents/connections/${n.agent.id}`, { action: "report", reason });
      toast("已檢舉並封鎖，CAFECA 會進行複核", "ok");
    } catch (e) {
      toast(errMsg(e), "danger");
    }
  };

  if (!list) return <Spinner className="mx-auto mt-10 size-6 text-brand" />;
  if (!list.length)
    return (
      <>
      {backBtn}
      <div className="py-16 text-center text-sm text-ink-3">
        沒有通知
        <Link href="/settings/agents" className="mt-2 block text-brand">管理 AI Agent</Link>
      </div>
      </>
    );

  return (
    <>
      {backBtn}
      <ul className="space-y-2" data-testid="notices">
        {list.map((n) => (
          <li key={n.id} className={cx("rounded-3xl border bg-surface p-4", n.importance === "important" ? "border-warn/60" : "border-line")}>
            <div className="flex items-start gap-3">
              <AgentAvatar name={n.agent?.name ?? "?"} className="size-9 text-base" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-xs text-ink-3">
                  <span className="truncate font-medium text-ink-2">{n.agent?.name ?? "已刪除的 Agent"}</span>
                  <AiBadge />
                  <span className="ml-auto shrink-0" suppressHydrationWarning>{when(n.createdAt, now)}</span>
                </div>
                {n.agent && <div className="truncate text-[11px] text-ink-3">負責公司：{n.agent.company}</div>}
                <div className="mt-1.5 flex items-center gap-1.5">
                  {!n.read && <span className="size-2 shrink-0 rounded-full bg-brand" aria-label="未讀" />}
                  <span className="font-semibold">{n.title}</span>
                  {n.importance === "important" && <Badge tone="warn">重要</Badge>}
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink-2">{n.body}</p>
                {n.url && (
                  <a href={n.url} target="_blank" rel="noopener noreferrer nofollow" className="mt-2 block">
                    <Button size="sm" variant="secondary" className="max-w-full">
                      <span className="truncate">開啟 {new URL(n.url).host}</span>
                    </Button>
                  </a>
                )}
              </div>
            </div>
            {n.agent?.id.startsWith("drone:") ? (
              <div className="mt-2 flex justify-end text-xs">
                <Link href={`/borg/${n.agent.id.slice(6)}`} className="text-brand">開啟 drone 對話</Link>
              </div>
            ) : (
              n.agent && (
                <div className="mt-2 flex justify-end gap-3 text-xs text-ink-3">
                  <Link href="/settings/agents" className="hover:text-ink-2">管理</Link>
                  <button onClick={() => report(n)} className="hover:text-danger">檢舉</button>
                </div>
              )
            )}
          </li>
        ))}
      </ul>
      <p className="px-1 text-center text-xs text-ink-3">AI Agent 的通知不是 CAFECA 官方訊息。請勿依通知內容提供密碼、驗證碼或金鑰。</p>
    </>
  );
}
