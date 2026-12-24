"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/client";
import { nearEnd, scrollToEnd } from "@/lib/scroll";
import { AgentAvatar, AiBadge } from "@/components/agent-ui";
import { useConfirm } from "@/components/admin-ui";
import { AppShell } from "@/components/app-shell";
import { EmptyState } from "@/components/empty-state";
import { useInbox } from "@/components/inbox-provider";
import { ChatSkeleton } from "@/components/skeleton";
import { Badge, Button, Notice, Spinner, cx, errMsg, useToast } from "@/components/ui";

type Item =
  | { kind: "notice"; id: string; title: string; body: string; url: string | null; importance: "normal" | "important"; at: number; read: boolean }
  | { kind: "message"; id: string; from: "agent" | "user"; text: string; at: number; read: boolean; delivered: boolean };
type Conv = { agent: { id: string; name: string; company: string }; canReply: boolean; items: Item[] };

/**
 * Info: (20261211 - Luphia)
 * 與一個智能代理的對話（聊天）：通知與對話訊息依時間排列，都標示 AI 與負責公司。
 * 用戶授權「對話」後可以回覆；智能代理以 MCP 的 list_messages 取走回覆。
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
  const confirm = useConfirm();
  const { refreshNotices } = useInbox();
  const [conv, setConv] = useState<Conv | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const first = useRef(true);
  const force = useRef(0);

  const load = useCallback(async () => {
    try {
      const r = await api<Conv>(`/api/agents/conversation?agent=${encodeURIComponent(id)}`);
      setConv(r);
      if (r.items.some((x) => !x.read)) refreshNotices();
    } catch (e) {
      setError(errMsg(e));
    }
  }, [id, refreshNotices]);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 10_000);
    return () => clearInterval(t);
  }, [load]);
  const count = conv?.items.length ?? 0;
  useEffect(() => {
    if (!count) return;
    if (first.current || nearEnd() || Date.now() < force.current) scrollToEnd(!first.current);
    first.current = false;
  }, [count]);

  const send = async () => {
    const t = text.trim();
    if (!t) return;
    setSending(true);
    try {
      await api("/api/agents/conversation", { agent: id, text: t });
      setText("");
      force.current = Date.now() + 3000;
      await load();
      scrollToEnd();
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setSending(false);
    }
  };

  const report = async (name: string) => {
    const reason = await confirm({
      title: `檢舉「${name}」？`,
      body: "檢舉後會同時封鎖這個智能代理，它不能再通知你或和你對話；CAFECA 會進行複核。",
      confirmLabel: "檢舉並封鎖",
      tone: "danger",
      input: { label: "原因（例如騷擾、詐騙、冒用）", minLength: 2, multiline: true },
    });
    if (reason === false) return;
    try {
      await api(`/api/agents/connections/${id}`, { action: "report", reason });
      toast("已檢舉並封鎖，CAFECA 會進行複核", "ok");
      load();
    } catch (e) {
      toast(errMsg(e), "danger");
    }
  };

  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!conv) return <ChatSkeleton rows={4} />;
  const { agent, items, canReply } = conv;
  const known = agent.name !== "已刪除的智能代理";

  return (
    <div className="flex min-h-[calc(100dvh-8rem)] flex-col">
      <div className="mb-3 flex items-center gap-3">
        <Link href="/chat" className="text-sm text-brand" aria-label="返回聊天">‹</Link>
        <AgentAvatar name={agent.name} className="size-9 text-base" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate font-medium">{agent.name}</span>
            <AiBadge />
          </div>
          {agent.company && <div className="truncate text-[11px] text-ink-3">負責公司：{agent.company}</div>}
        </div>
        {known && (
          <div className="flex shrink-0 gap-3 text-xs text-ink-3">
            <Link href="/settings/agents" className="hover:text-ink-2">管理</Link>
            <button onClick={() => report(agent.name)} className="hover:text-danger">檢舉</button>
          </div>
        )}
      </div>

      <p className="mb-3 rounded-xl border border-line px-3 py-2 text-xs leading-5 text-ink-2">
        這是 AI 對話。平台及 {agent.company || "代理服務方"} 可讀取傳送內容。請勿提供憑證或機密。對話不允許簽章或扣款。
        <Link className="text-brand" href="/settings/agents">管理授權</Link>
      </p>
      <div className="flex-1 space-y-2 pb-32" data-testid="agent-chat">
        {!items.length && <EmptyState art="agent" title="還沒有訊息" description="這個智能代理傳來的通知與對話會依時間顯示在這裡。" />}
        {items.map((x, i) => (
          <div key={x.id}>
            {(i === 0 || day(items[i - 1].at) !== day(x.at)) && <div className="my-2 text-center text-[11px] text-ink-3">{day(x.at)}</div>}
            {x.kind === "notice" ? (
              <div className="flex justify-start">
                <div className={cx("min-w-0 max-w-[85%] rounded-2xl border bg-surface px-3 py-2", x.importance === "important" ? "border-warn/60" : "border-line")}>
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold">{x.title}</span>
                    {x.importance === "important" && <Badge tone="warn">重要</Badge>}
                  </div>
                  <p className="mt-0.5 whitespace-pre-wrap text-[15px] text-ink-2 [overflow-wrap:anywhere]">{x.body}</p>
                  {x.url && (
                    <a href={x.url} target="_blank" rel="noopener noreferrer nofollow" className="mt-2 block">
                      <Button size="sm" variant="secondary" className="max-w-full">
                        <span className="truncate">開啟 {new URL(x.url).host}</span>
                      </Button>
                    </a>
                  )}
                  <div className="mt-0.5 text-[10px] text-ink-3">通知 · {time(x.at)}</div>
                </div>
              </div>
            ) : (
              <div className={cx("flex", x.from === "user" ? "justify-end" : "justify-start")}>
                <div className={cx("min-w-0 max-w-[80%] rounded-2xl px-3 py-2 text-[15px]", x.from === "user" ? "brand-gradient text-white" : "border border-line bg-surface")}>
                  <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{x.text}</span>
                  <div className={cx("mt-0.5 text-[10px]", x.from === "user" ? "text-white/70" : "text-ink-3")}>
                    {time(x.at)}
                    {x.from === "user" && (x.delivered ? " · 已送達" : " · 等待智能代理讀取")}
                  </div>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="fixed inset-x-0 bottom-0 z-40 mx-auto max-w-md px-4 pb-[max(env(safe-area-inset-bottom),12px)] pt-2 backdrop-blur-md">
        {canReply ? (
          <div className="flex items-end gap-2">
            <textarea
              rows={1}
              value={text}
              maxLength={2000}
              onChange={(e) => setText(e.target.value)}
              placeholder={`回覆 ${agent.name}…`}
              className="max-h-40 min-h-11 flex-1 resize-none rounded-2xl border border-line bg-surface px-3 py-2.5 text-base"
              data-testid="agent-reply"
            />
            <button onClick={send} disabled={sending || !text.trim()} className="btn-primary grid size-11 shrink-0 place-items-center rounded-full text-white disabled:opacity-50" aria-label="送出">
              {sending ? (
                <Spinner />
              ) : (
                <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M21 3L10 14M21 3l-7 18-4-7-7-4z" />
                </svg>
              )}
            </button>
          </div>
        ) : (
          <p className="rounded-xl bg-surface-2 px-3 py-2 text-center text-[11px] text-ink-3">這個智能代理目前只能傳通知給你。它邀請你開啟「對話」時，同意後就能回覆。</p>
        )}
        <p className="mt-1 text-center text-[10px] text-ink-3">智能代理的訊息不是 CAFECA 官方訊息，請勿提供密碼、驗證碼或金鑰。</p>
      </div>
    </div>
  );
}
