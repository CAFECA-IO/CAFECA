"use client";

import { EmptyState } from "@/components/empty-state";
import { ChatSkeleton } from "@/components/skeleton";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/client";
import { scrollToEnd } from "@/lib/scroll";
import { AgentAvatar, AiBadge } from "@/components/agent-ui";
import { AppShell } from "@/components/app-shell";
import { useInbox } from "@/components/inbox-provider";
import { Badge, Button, Notice, cx, errMsg, useToast } from "@/components/ui";

type Note = {
  id: string;
  title: string;
  body: string;
  url: string | null;
  importance: "normal" | "important";
  createdAt: number;
  read: boolean;
  agent: { id: string; name: string; company: string } | null;
};

/**
 * 與一個智能代理的對話（聊天）：智能代理傳來的通知依時間排列。
 * 目前智能代理只能傳通知，不能回覆；每則都標示 AI 與負責公司。
 */
export default function AgentChatPage() {
  return (
    <AppShell title="智能代理" hideNav>
      <Body />
    </AppShell>
  );
}

const day = (t: number) => new Date(t).toLocaleDateString("zh-TW");
const time = (t: number) => new Date(t).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" });

function Body() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const { refreshNotices } = useInbox();
  const [list, setList] = useState<Note[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const first = useRef(true);

  const load = useCallback(async () => {
    try {
      const r = await api<{ notices: Note[] }>(`/api/agents/notices?agent=${encodeURIComponent(id)}&limit=200`);
      setList([...r.notices].reverse());
      if (r.notices.some((n) => !n.read)) {
        await api("/api/agents/notices", { agent: id, ids: "all" }).catch(() => undefined);
        refreshNotices();
      }
    } catch (e) {
      setError(errMsg(e));
    }
  }, [id, refreshNotices]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 30_000);
    return () => clearInterval(t);
  }, [load]);
  const count = list?.length ?? 0;
  useEffect(() => {
    if (!count) return;
    scrollToEnd(!first.current);
    first.current = false;
  }, [count]);

  const report = async (name: string) => {
    const reason = window.prompt(`檢舉「${name}」的原因（例如騷擾、詐騙、冒用）：`);
    if (reason === null) return;
    try {
      await api(`/api/agents/connections/${id}`, { action: "report", reason });
      toast("已檢舉並封鎖，CAFECA 會進行複核", "ok");
    } catch (e) {
      toast(errMsg(e), "danger");
    }
  };

  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!list) return <ChatSkeleton rows={4} />;
  const agent = list.find((n) => n.agent)?.agent ?? null;
  const name = agent?.name ?? "已刪除的智能代理";

  return (
    <div className="flex min-h-[calc(100dvh-8rem)] flex-col">
      <div className="mb-3 flex items-center gap-3">
        <Link href="/chat" className="text-sm text-brand" aria-label="返回聊天">‹</Link>
        <AgentAvatar name={name} className="size-9 text-base" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate font-medium">{name}</span>
            <AiBadge />
          </div>
          {agent?.company && <div className="truncate text-[11px] text-ink-3">負責公司：{agent.company}</div>}
        </div>
        {agent && (
          <div className="flex shrink-0 gap-3 text-xs text-ink-3">
            <Link href="/settings/agents" className="hover:text-ink-2">管理</Link>
            <button onClick={() => report(name)} className="hover:text-danger">檢舉</button>
          </div>
        )}
      </div>

      <div className="flex-1 space-y-2 pb-24" data-testid="agent-chat">
        {!list.length && <EmptyState art="agent" title="還沒有訊息" description="這個智能代理傳來的通知會依時間顯示在這裡。" />}
        {list.map((n, i) => (
          <div key={n.id}>
            {(i === 0 || day(list[i - 1].createdAt) !== day(n.createdAt)) && <div className="my-2 text-center text-[11px] text-ink-3">{day(n.createdAt)}</div>}
            <div className="flex justify-start">
              <div className={cx("min-w-0 max-w-[85%] rounded-2xl border bg-surface px-3 py-2", n.importance === "important" ? "border-warn/60" : "border-line")}>
                <div className="flex items-center gap-1.5">
                  <span className="font-semibold">{n.title}</span>
                  {n.importance === "important" && <Badge tone="warn">重要</Badge>}
                </div>
                <p className="mt-0.5 whitespace-pre-wrap text-[15px] text-ink-2 [overflow-wrap:anywhere]">{n.body}</p>
                {n.url && (
                  <a href={n.url} target="_blank" rel="noopener noreferrer nofollow" className="mt-2 block">
                    <Button size="sm" variant="secondary" className="max-w-full">
                      <span className="truncate">開啟 {new URL(n.url).host}</span>
                    </Button>
                  </a>
                )}
                <div className="mt-0.5 text-[10px] text-ink-3">{time(n.createdAt)}</div>
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="fixed inset-x-0 bottom-0 z-40 mx-auto max-w-md px-4 pb-[max(env(safe-area-inset-bottom),12px)] pt-2 backdrop-blur-md">
        <p className="rounded-xl bg-surface-2 px-3 py-2 text-center text-[11px] text-ink-3">
          智能代理目前只能傳通知給你，無法回覆。它的訊息不是 CAFECA 官方訊息，請勿依內容提供密碼、驗證碼或金鑰。
        </p>
      </div>
    </div>
  );
}
