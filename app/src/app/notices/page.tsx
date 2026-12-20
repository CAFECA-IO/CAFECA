"use client";

import { EmptyState } from "@/components/empty-state";
import { ListSkeleton } from "@/components/skeleton";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { AppShell } from "@/components/app-shell";
import { CafecaTile } from "@/components/cafeca-logo";
import { useInbox } from "@/components/inbox-provider";
import { Badge, Button, cx } from "@/components/ui";

type Notice = {
  id: string;
  title: string;
  body: string;
  url: string | null;
  importance: "normal" | "important";
  createdAt: number;
  read: boolean;
};

const when = (t: number, now: number) => {
  const d = now - t;
  if (d < 60_000) return "剛剛";
  if (d < 3_600_000) return `${Math.floor(d / 60_000)} 分鐘前`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)} 小時前`;
  return new Date(t).toLocaleDateString("zh-TW");
};

/**
 * Info: (20261210 - Luphia)
 * 通知（小鈴鐺）：只有 CAFECA 的系統通知，例如帳號、代稱與實名驗證。
 * 智能代理與區塊鏈智能代理的訊息在「聊天」。
 */
export default function NoticesPage() {
  return (
    <AppShell title="通知">
      <Body />
    </AppShell>
  );
}

function Body() {
  const { refreshNotices } = useInbox();
  const [list, setList] = useState<Notice[] | null>(null);
  const [now] = useState(() => Date.now());
  const router = useRouter();
  /** Info: (20261210 - Luphia) 從聊天室或其他頁點鈴鐺進來：顯示返回，回到原本的畫面（聊天室依網址重新開啟） */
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
    const r = await api<{ notices: Notice[] }>("/api/notices?limit=100").catch(() => ({ notices: [] as Notice[] }));
    setList(r.notices);
    // Info: (20261209 - Luphia) 打開頁面即視為已讀
    if (r.notices.some((n) => !n.read)) {
      await api("/api/notices", { ids: "all" }).catch(() => undefined);
      refreshNotices();
    }
  }, [refreshNotices]);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  if (!list) return <ListSkeleton framed rows={3} label="載入通知中" />;

  return (
    <>
      {backBtn}
      {!list.length ? (
        <EmptyState art="notice" title="沒有通知" description="CAFECA 的系統通知會出現在這裡；智能代理的訊息在「聊天」。" />
      ) : (
        <ul className="space-y-2" data-testid="notices">
          {list.map((n) => (
            <li key={n.id} className={cx("rounded-3xl border bg-surface p-4", n.importance === "important" && !n.read ? "border-warn/60" : "border-line")}>
              <div className="flex items-start gap-3">
                <CafecaTile className="size-9 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-xs text-ink-3">
                    <span className="font-medium text-ink-2">CAFECA</span>
                    <span className="ml-auto shrink-0" suppressHydrationWarning>{when(n.createdAt, now)}</span>
                  </div>
                  <div className="mt-1 flex items-center gap-1.5">
                    {!n.read && <span className="size-2 shrink-0 rounded-full bg-brand" aria-label="未讀" />}
                    <span className="font-semibold">{n.title}</span>
                    {n.importance === "important" && <Badge tone="warn">重要</Badge>}
                  </div>
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink-2">{n.body}</p>
                  {n.url?.startsWith("/") && (
                    <Link href={n.url} className="mt-2 inline-block">
                      <Button size="sm" variant="secondary">查看</Button>
                    </Link>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
