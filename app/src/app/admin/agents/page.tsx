"use client";

import { useCallback, useEffect, useState } from "react";
import { AdminLogin, adminCall } from "@/components/admin-login";
import { Badge, Button, Notice, Panel, Spinner, errMsg, inputCls, short } from "@/components/ui";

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
  suspended: { label: "平台暫停", tone: "danger" },
  revoked: { label: "已刪除", tone: "neutral" },
};

/** AI Agent 管理（admin）：檢舉複核、暫停與恢復。所有操作寫入稽核紀錄 */
export default function AdminAgentsPage() {
  const [list, setList] = useState<Agent[] | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reason, setReason] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      setList((await adminCall<{ agents: Agent[] }>("/api/admin/agents")).agents);
      setNeedLogin(false);
      setErr(null);
    } catch (e) {
      if ((e as { status?: number }).status === 401) setNeedLogin(true);
      else setErr(errMsg(e));
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  if (needLogin) return <AdminLogin title="AI Agent 管理" onDone={load} />;

  const setStatus = async (a: Agent, status: "active" | "suspended") => {
    setBusy(a.id);
    try {
      await adminCall("/api/admin/agents", { id: a.id, status, reason: reason[a.id] ?? "" });
      setReason((r) => ({ ...r, [a.id]: "" }));
      await load();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">AI Agent 管理</h1>
      <p className="text-sm text-ink-2">由已驗證公司登記的 AI Agent。7 天內 3 位不同用戶檢舉時自動暫停，請複核後恢復或維持暫停。</p>
      {err && <Notice tone="danger">{err}</Notice>}
      {!list ? (
        <Spinner className="size-6 text-brand" />
      ) : !list.length ? (
        <div className="text-sm text-ink-3">尚無 AI Agent</div>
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
              <div className="mt-3 flex gap-2">
                <input className={inputCls} placeholder="原因（寫入稽核紀錄）" value={reason[a.id] ?? ""} onChange={(e) => setReason((r) => ({ ...r, [a.id]: e.target.value }))} />
                {a.status === "active" ? (
                  <Button variant="danger" busy={busy === a.id} onClick={() => setStatus(a, "suspended")}>暫停</Button>
                ) : (
                  <Button busy={busy === a.id} onClick={() => setStatus(a, "active")}>恢復</Button>
                )}
              </div>
            )}
          </Panel>
        ))
      )}
    </div>
  );
}
