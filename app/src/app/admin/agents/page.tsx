"use client";

import { useCallback, useEffect, useState } from "react";
import { AdminLogin, adminCall, authorizedCall } from "@/components/admin-login";
import { AdminEmpty, AdminLoading, AdminPage, useConfirm, useToast } from "@/components/admin-ui";
import { Badge, Button, Panel, short } from "@/components/ui";

type Agent = {
  id: string;
  name: string;
  purpose: string;
  scopes: string[];
  company: { entity: string; name: string; ubn: string | null; verified: boolean };
  status: "active" | "disabled" | "suspended" | "revoked";
  statusReason: string | null;
  createdAt: number;
  connections: number;
  noticesToday: number;
  notifyPerDay: number;
  reports7d: number;
};

const STATUS: Record<Agent["status"], { label: string; tone: "ok" | "warn" | "danger" | "neutral" }> = {
  active: { label: "使用中", tone: "ok" },
  disabled: { label: "公司停用", tone: "neutral" },
  suspended: { label: "平臺暫停", tone: "danger" },
  revoked: { label: "已刪除", tone: "neutral" },
};

/** Info: (20261209 - Luphia) AI Agent 管理（admin）：檢舉複核、暫停與恢復。所有操作寫入稽核紀錄 */
export default function AdminAgentsPage() {
  const [list, setList] = useState<Agent[] | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const confirm = useConfirm();

  const load = useCallback(async () => {
    try {
      setList((await adminCall<{ agents: Agent[] }>("/api/admin/agents")).agents);
      setNeedLogin(false);
    } catch (e) {
      if ((e as { status?: number }).status === 401) setNeedLogin(true);
      else toast.error(e);
    }
  }, [toast]);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  if (needLogin) return <AdminLogin title="智能代理管理" onDone={load} />;

  const setStatus = async (a: Agent, status: "active" | "suspended") => {
    const suspend = status === "suspended";
    const reason = await confirm({
      title: suspend ? `暫停智能代理「${a.name}」？` : `恢復智能代理「${a.name}」？`,
      body: suspend
        ? `${a.connections} 位已連結的用戶會立即停止收到這個智能代理的通知，${a.company.name}的存取權杖也會失效，直到恢復為止。`
        : "恢復後這個智能代理可以再次使用 MCP 工具與通知已連結的用戶。請確認檢舉已複核。",
      confirmLabel: suspend ? "暫停" : "恢復",
      tone: suspend ? "danger" : "default",
      input: { label: "原因（寫入稽核紀錄）", minLength: 2, multiline: true },
    });
    if (reason === false) return;
    setBusy(a.id);
    try {
      await authorizedCall("/api/admin/agents", "agents", { id: a.id, status, reason });
      toast.ok(suspend ? `已暫停「${a.name}」` : `已恢復「${a.name}」`);
      await load();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <AdminPage
      title="智能代理管理"
      description="由已驗證公司登記的智能代理。7 天內 3 位不同用戶檢舉時自動暫停，請複核後恢復或維持暫停。"
      actions={<Button size="sm" variant="secondary" onClick={load}>重新整理</Button>}
    >
      {!list ? (
        <AdminLoading variant="cards" />
      ) : !list.length ? (
        <Panel><AdminEmpty art="agent">尚無智能代理</AdminEmpty></Panel>
      ) : (
        list.map((a) => (
          <Panel
            key={a.id}
            title={a.name}
            action={
              <span className="flex gap-1.5">
                {a.reports7d > 0 && <Badge tone="warn">7 天內 {a.reports7d} 人檢舉</Badge>}
                <Badge tone={STATUS[a.status].tone}>{STATUS[a.status].label}</Badge>
              </span>
            }
          >
            <div className="text-xs text-ink-3">
              {a.company.name}
              {a.company.ubn && `（統編 ${a.company.ubn}）`} · <span className="font-mono">{short(a.company.entity, 6)}</span> · <span className="font-mono">{a.id}</span>
            </div>
            <p className="mt-2 text-sm text-ink-2">{a.purpose}</p>
            <div className="mt-2 text-xs text-ink-3">
              權限 {a.scopes.join("、")} · {a.connections} 位用戶連結 · 今日通知 {a.noticesToday} / {a.notifyPerDay} · 登記於 {new Date(a.createdAt).toLocaleDateString("zh-TW")}
            </div>
            {a.statusReason && <div className="mt-1 text-xs text-ink-3">狀態原因：{a.statusReason}</div>}
            {(a.status === "active" || a.status === "suspended") && (
              <div className="mt-3 flex justify-end">
                {a.status === "active" ? (
                  <Button size="sm" variant="danger" busy={busy === a.id} disabled={!!busy} onClick={() => setStatus(a, "suspended")}>暫停</Button>
                ) : (
                  <Button size="sm" busy={busy === a.id} disabled={!!busy} onClick={() => setStatus(a, "active")}>恢復</Button>
                )}
              </div>
            )}
          </Panel>
        ))
      )}
    </AdminPage>
  );
}
