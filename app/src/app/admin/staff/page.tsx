"use client";

import { useCallback, useEffect, useState } from "react";
import { AdminLogin, adminCall, authorizedCall } from "@/components/admin-login";
import { AdminLoading, AdminPage, useConfirm, useToast } from "@/components/admin-ui";
import { Badge, Button, Notice, Panel, inputCls } from "@/components/ui";

type S = {
  id: string;
  name: string;
  who: string;
  roles: string[];
  active: boolean;
  createdAt: number;
  lastLoginAt: number | null;
  passkeys: { credentialId: string; label: string; addedAt: number; lastUsedAt: number | null }[];
};
type Res = { me: string; roles: { key: string; label: string }[]; staff: S[] };

/** Info: (20260929 - Luphia) 人員管理：邀請、角色、Passkey、停用（admin） */
export default function StaffPage() {
  const [data, setData] = useState<Res | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [name, setName] = useState("");
  const [roles, setRoles] = useState<string[]>([]);
  const [link, setLink] = useState<{ who: string; code: string; expiresAt: number } | null>(null);
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const confirm = useConfirm();

  const load = useCallback(async () => {
    try {
      setData(await adminCall<Res>("/api/admin/staff"));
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
  if (needLogin) return <AdminLogin title="人員管理" onDone={load} />;

  const act = async (id: string, body: Record<string, unknown>) => {
    setBusy(id);
    try {
      const r = await authorizedCall<{ code?: string; expiresAt: number }>("/api/admin/staff", "staff", body);
      if (r.code) setLink({ who: String(body.name ?? data?.staff.find((s) => s.id === body.staffId)?.name ?? ""), code: r.code, expiresAt: r.expiresAt });
      await load();
      return true;
    } catch (e) {
      toast.error(e);
      return false;
    } finally {
      setBusy(null);
    }
  };

  return (
    <AdminPage
      title="人員管理"
      description="邀請人員並指派角色；每個人以自己的 Passkey 登入，所有操作寫入稽核紀錄。"
      meta={data && <>{data.me}</>}
      width="default"
    >
      {link && (
        <Notice tone="ok">
          <div className="space-y-1">
            <div>請 {link.who} 於 {new Date(link.expiresAt).toLocaleString("zh-TW")} 前開啟 {location.origin}/admin/join。請另以安全管道傳送下列一次性邀請碼。</div>
            <code className="block break-all rounded bg-surface-2 p-2 text-xs" data-testid="staff-invite-code">{link.code}</code>
            <Button size="sm" onClick={() => setLink(null)}>我已保存，隱藏邀請碼</Button>
          </div>
        </Notice>
      )}
      <Panel title="邀請人員">
        <div className="space-y-3">
          <input className={inputCls} placeholder="姓名" required maxLength={40} disabled={!data || !!busy} value={name} onChange={(e) => setName(e.target.value)} data-testid="invite-name" />
          <div className="flex flex-wrap gap-3 text-sm">
            {data?.roles.map((r) => (
              <label key={r.key} className="flex items-center gap-1.5">
                <input type="checkbox" checked={roles.includes(r.key)} onChange={(e) => setRoles(e.target.checked ? [...roles, r.key] : roles.filter((x) => x !== r.key))} data-testid={`invite-role-${r.key}`} />
                {r.label}
              </label>
            ))}
          </div>
          <div className="flex justify-end">
            <Button busy={busy === "invite"} disabled={!data || !name.trim() || !roles.length || !!busy} testId="invite-submit" onClick={async () => { if (await act("invite", { action: "invite", name, roles })) { setName(""); setRoles([]); } }}>產生邀請碼</Button>
          </div>
          <p className="text-xs text-ink-3">職能分離：管理者角色不會自動擁有複核或調閱權限；資料調閱需要至少兩位不同的人員具備「資料調閱核准」。</p>
        </div>
      </Panel>
      <Panel title="人員">
        {!data ? (
          <AdminLoading />
        ) : (
          <ul className="divide-y divide-line" data-testid="staff-list">
            {data.staff.map((s) => (
              <li key={s.id} className="space-y-2 py-3 text-sm" data-testid={`staff-${s.id}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{s.who}</span>
                    <Badge tone={s.active ? "ok" : "neutral"}>{s.active ? "啟用" : "停用"}</Badge>
                  </div>
                  <div className="flex gap-2">
                    {s.who === data.me && <Button size="sm" variant="secondary" busy={busy === s.id + "k"} onClick={() => act(s.id + "k", { action: "invite", staffId: s.id })}>新增備援 Passkey</Button>}
                    <Button size="sm" variant="secondary" busy={busy === s.id} testId={`staff-toggle-${s.id}`} onClick={async () => {
                        if (s.active && (await confirm({ title: `停用 ${s.name}？`, body: "停用後這位人員立即登出，不能再登入管理後台；之後可以恢復。", confirmLabel: "停用", tone: "danger" })) === false) return;
                        await act(s.id, { action: "active", staffId: s.id, active: !s.active });
                      }}>{s.active ? "停用" : "恢復"}</Button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-3">
                  {data.roles.map((r) => (
                    <label key={r.key} className="flex items-center gap-1.5 text-xs">
                      <input
                        type="checkbox"
                        disabled={s.who === data.me}
                        checked={s.roles.includes(r.key)}
                        onChange={(e) => act(s.id, { action: "roles", staffId: s.id, roles: e.target.checked ? [...s.roles, r.key] : s.roles.filter((x) => x !== r.key) })}
                        data-testid={`staff-role-${s.id}-${r.key}`}
                      />
                      {r.label}
                    </label>
                  ))}
                </div>
                <div className="text-xs text-ink-3">
                  建立 {new Date(s.createdAt).toLocaleDateString("zh-TW")} · 最近登入 {s.lastLoginAt ? new Date(s.lastLoginAt).toLocaleString("zh-TW") : "—"} · Passkey：
                  {s.passkeys.map((k) => (
                    <span key={k.credentialId} className="ml-1">
                      {k.label}
                      {s.passkeys.length > 1 && (
                        <button className="ml-1 text-danger underline" onClick={async () => {
                          if ((await confirm({ title: `移除 ${s.name} 的這把 Passkey？`, body: "移除後這把 Passkey 不能再登入管理後台。如果這是最後一把，需要重新發邀請碼。", confirmLabel: "移除", tone: "danger" })) === false) return;
                          await act(s.id, { action: "removeKey", staffId: s.id, credentialId: k.credentialId });
                        }}>移除</button>
                      )}
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </AdminPage>
  );
}
