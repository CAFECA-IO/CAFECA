"use client";

import { EmptyState } from "@/components/empty-state";
import { ChatSkeleton } from "@/components/skeleton";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/client";
import { nearEnd, scrollToEnd } from "@/lib/scroll";
import { useInbox } from "@/components/inbox-provider";
import { AiBadge } from "@/components/agent-ui";
import { AppShell } from "@/components/app-shell";
import { Notice, Spinner, cx, errMsg, short, useToast } from "@/components/ui";

type Msg = { id: string; from: "owner" | "drone" | "system"; text: string; at: number; alert: boolean; delivered: boolean };
type Data = { messagingPaused?: boolean; drone: string; status: string; lastSeenAt: number | null; messages: Msg[] };

/** Info: (20261210 - Luphia) 與自己的 Borg drone 對話：訊息存在 CAFECA，drone 定期來取並回覆 */
export default function DroneChatPage() {
  return (
    <AppShell title="區塊鏈智能代理對話" hideNav>
      <Body />
    </AppShell>
  );
}

const time = (t: number) => new Date(t).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" });

function Body() {
  const { drone } = useParams<{ drone: string }>();
  const toast = useToast();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<Data>(`/api/borg/drones/${drone}/messages`));
    } catch (e) {
      setError(errMsg(e));
    }
  }, [drone]);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 5000);
    return () => clearInterval(t);
  }, [load]);
  // Info: (20261210 - Luphia) 第一次載入捲到最底；之後在底部附近時跟著新訊息捲動
  const count = data?.messages.length ?? 0;
  const first = useRef(true);
  useEffect(() => {
    if (!count) return;
    if (first.current || nearEnd()) scrollToEnd(!first.current);
    first.current = false;
  }, [count]);
  // Info: (20261210 - Luphia) 進來即已讀：更新「聊天」徽章
  const { refreshNotices } = useInbox();
  const loaded = !!data;
  useEffect(() => {
    if (loaded) refreshNotices();
  }, [loaded, count, refreshNotices]);

  const send = async () => {
    const t = text.trim();
    if (!t) return;
    setSending(true);
    try {
      await api(`/api/borg/drones/${drone}/messages`, { text: t });
      setText("");
      await load();
      // Info: (20261210 - Luphia) 自己送出後一律捲到最底部
      scrollToEnd();
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setSending(false);
    }
  };

  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <ChatSkeleton rows={4} />;

  return (
    <div className="flex min-h-[calc(100dvh-8rem)] flex-col">
      <div className="mb-3 flex items-center gap-2">
        <Link href="/chat" className="text-sm text-brand" aria-label="返回聊天">‹</Link>
        <span className="font-mono text-sm">{short(data.drone, 6)}</span>
        <AiBadge />
        <span className="ml-auto text-xs text-ink-3">{data.lastSeenAt ? `${time(data.lastSeenAt)} 來取過訊息` : "區塊鏈智能代理尚未上線"}</span>
      </div>
      <div className="flex-1 space-y-2 pb-28">
        {!data.messages.length && <EmptyState art="agent" title="還沒有訊息" description="傳一則訊息給你的區塊鏈智能代理，它下次來取時就會收到。" />}
        {data.messages.map((m) =>
          m.from === "system" || (m.from === "drone" && m.alert) ? (
            <div key={m.id} className="flex justify-center">
              <span className={cx("max-w-[85%] whitespace-pre-wrap rounded-xl px-3 py-1.5 text-center text-xs", m.alert ? "bg-danger-bg text-danger" : "bg-surface-2 text-ink-2")}>{m.text}</span>
            </div>
          ) : (
            <div key={m.id} className={cx("flex", m.from === "owner" ? "justify-end" : "justify-start")}>
              <div className={cx("max-w-[80%] rounded-2xl px-3 py-2 text-[15px]", m.from === "owner" ? "brand-gradient text-white" : "border border-line bg-surface")}>
                <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.text}</span>
                <div className={cx("mt-0.5 text-[10px]", m.from === "owner" ? "text-white/70" : "text-ink-3")}>
                  {time(m.at)}
                  {m.from === "owner" && (m.delivered ? " · 區塊鏈智能代理已收到" : " · 等待區塊鏈智能代理來取")}
                </div>
              </div>
            </div>
          ),
        )}
      </div>
      <div className="fixed inset-x-0 bottom-0 z-40 mx-auto max-w-md px-4 pb-[max(env(safe-area-inset-bottom),12px)] pt-2 backdrop-blur-md">
        {data.messagingPaused ? <Notice>通訊已暫停。可在代理設定中恢復，期間保留對話紀錄。</Notice> : data.status === "unlinked" ? (
          <Notice>這個區塊鏈智能代理已停止對話。</Notice>
        ) : (
          <div className="flex items-end gap-2">
            <textarea
              rows={1}
              value={text}
              maxLength={4000}
              onChange={(e) => setText(e.target.value)}
              placeholder="傳訊息給區塊鏈智能代理…"
              className="max-h-40 min-h-11 flex-1 resize-none rounded-2xl border border-line bg-surface px-3 py-2.5 text-base"
              data-testid="drone-input"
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
        )}
        <p className="mt-1 text-center text-[10px] text-ink-3">你傳給區塊鏈智能代理的內容依你的主人指令處理，可能送到公開的推論節點。</p>
      </div>
    </div>
  );
}
