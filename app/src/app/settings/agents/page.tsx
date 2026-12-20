"use client";

import { useConfirm } from "@/components/admin-ui";
import { EmptyState } from "@/components/empty-state";
import { ListSkeleton } from "@/components/skeleton";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { AgentTitle, SCOPE_TEXT, type PublicAgent } from "@/components/agent-ui";
import { AppShell } from "@/components/app-shell";
import { Badge, Button, Notice, Panel, Switch, errMsg, useToast } from "@/components/ui";

type Conn = {
  agentId: string;
  scopes: string[];
  shareHandle: boolean;
  emailImportant: boolean;
  createdAt: number;
  expiresAt: number | null;
  status: "active" | "revoked" | "expired";
  blocked: boolean;
  lastActionAt: number | null;
  agent: PublicAgent | null;
  recent: { id: string; kind: "notify"; title: string; at: number }[];
  noticeCount30d: number;
};

const day = (t: number) => new Date(t).toLocaleDateString("zh-TW");
const time = (t: number) => new Date(t).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** Info: (20261209 - Luphia) 設定 → AI Agent：每個 Agent 的權限與最近動作，可隨時撤銷、封鎖或檢舉 */
export default function AgentSettingsPage() {
  return (
    <AppShell title="智能代理">
      <Body />
    </AppShell>
  );
}

function Body() {
  const toast = useToast();
  const confirm = useConfirm();
  const [list, setList] = useState<Conn[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await api<{ connections: Conn[] }>("/api/agents/connections").catch(() => ({ connections: [] }));
    setList(r.connections);
  }, []);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const act = async (c: Conn, action: string, body: Record<string, unknown> = {}, done?: string) => {
    setBusy(`${c.agentId}:${action}`);
    try {
      await api(`/api/agents/connections/${c.agentId}`, { action, ...body });
      if (done) toast(done, "ok");
      await load();
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(null);
    }
  };

  if (!list) return <ListSkeleton framed rows={3} label="載入智能代理中" />;
  const active = list.filter((c) => c.status === "active");
  const others = list.filter((c) => c.status !== "active");

  return (
    <>
      <Notice>
        智能代理由已驗證的公司登記並負責。它們找不到你：只有你從智能代理的連結頁同意後，才能在你勾選的範圍內聯絡你；每個智能代理拿到的代號都不同，無法互相比對。
      </Notice>

      {!list.length && <EmptyState art="agent" title="還沒有連結任何智能代理" description="在智能代理提供的連結頁同意後，它就會出現在這裡。" />}

      {active.map((c) => (
        <Panel key={c.agentId}>
          {c.agent && <AgentTitle agent={c.agent} right={c.agent.active ? <Badge tone="ok">已連結</Badge> : <Badge tone="warn">已暫停</Badge>} />}
          <div className="mt-3 flex flex-wrap gap-1.5">
            {c.scopes.map((s) => (
              <Badge key={s} tone="brand">{SCOPE_TEXT[s]?.name ?? s}</Badge>
            ))}
            {c.shareHandle && <Badge>提供代稱</Badge>}
          </div>
          <div className="mt-2 text-xs text-ink-3">
            {day(c.createdAt)} 連結 · {c.expiresAt ? `${day(c.expiresAt)} 到期` : "不設期限"} · 近 30 天 {c.noticeCount30d} 則通知
          </div>

          {c.recent.length > 0 && (
            <div className="mt-3">
              <div className="mb-1 text-xs font-medium text-ink-3">最近動作</div>
              <ul className="space-y-1 text-sm">
                {c.recent.map((r) => (
                  <li key={r.id} className="flex gap-2">
                    <span className="shrink-0 text-xs leading-5 text-ink-3">{time(r.at)}</span>
                    <span className="truncate">通知：{r.title}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-3 flex items-center gap-3 rounded-2xl border border-line px-3 py-2">
            <span className="min-w-0 flex-1 text-sm">重要通知也寄到 Email</span>
            <Switch checked={c.emailImportant} label="重要通知也寄到 Email" disabled={!!busy} onChange={(v) => act(c, "email", { emailImportant: v })} />
          </div>

          <div className="mt-3 flex gap-2">
            <Button
              variant="secondary"
              size="sm"
              className="flex-1"
              busy={busy === `${c.agentId}:revoke`}
              testId={`revoke-${c.agentId}`}
              onClick={async () => {
                if ((await confirm({ title: `撤銷「${c.agent?.name}」的授權？`, body: "它將無法再通知你或和你對話；之後要再使用，需重新從它的連結頁同意。", confirmLabel: "撤銷授權", tone: "danger" })) !== false)
                  act(c, "revoke", {}, "已撤銷授權");
              }}
            >
              撤銷授權
            </Button>
            <Button variant="secondary" size="sm" className="flex-1" busy={busy === `${c.agentId}:block`} onClick={async () => {
                if ((await confirm({ title: `封鎖「${c.agent?.name}」？`, body: "封鎖後它無法再通知你、和你對話，也不能再請你連結。之後可以在這裡解除。", confirmLabel: "封鎖", tone: "danger" })) !== false)
                  act(c, "block", {}, "已封鎖");
              }}>
              封鎖
            </Button>
            <Button
              variant="danger"
              size="sm"
              className="flex-1"
              busy={busy === `${c.agentId}:report`}
              onClick={async () => {
                const reason = await confirm({
                  title: `檢舉「${c.agent?.name}」？`,
                  body: "檢舉後會同時封鎖這個智能代理；CAFECA 會進行複核。",
                  confirmLabel: "檢舉並封鎖",
                  tone: "danger",
                  input: { label: "原因（例如騷擾、詐騙、冒用）", minLength: 2, multiline: true },
                });
                if (reason !== false) act(c, "report", { reason }, "已檢舉並封鎖，CAFECA 會進行複核");
              }}
            >
              檢舉
            </Button>
          </div>
        </Panel>
      ))}

      {others.length > 0 && (
        <section>
          <div className="mb-1.5 px-1 text-xs font-medium text-ink-3">已撤銷、過期或封鎖</div>
          <ul className="divide-y divide-line overflow-hidden rounded-3xl border border-line bg-surface">
            {others.map((c) => (
              <li key={c.agentId} className="px-4 py-3">
                {c.agent && (
                  <AgentTitle
                    agent={c.agent}
                    right={
                      c.blocked ? (
                        <Button size="sm" variant="secondary" busy={busy === `${c.agentId}:unblock`} onClick={() => act(c, "unblock", {}, "已解除封鎖")}>
                          解除封鎖
                        </Button>
                      ) : c.agent.active ? (
                        <Link href={`/agent/${c.agentId}`}>
                          <Button size="sm" variant="secondary">重新連結</Button>
                        </Link>
                      ) : (
                        <Badge>{c.status === "expired" ? "已過期" : "已撤銷"}</Badge>
                      )
                    }
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <Link href="/chat" className="block text-center text-sm text-brand">在聊天查看智能代理的通知</Link>
    </>
  );
}
