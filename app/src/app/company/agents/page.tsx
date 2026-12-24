"use client";

import { useConfirm } from "@/components/admin-ui";
import { CardSkeleton } from "@/components/skeleton";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { useWallet } from "@/components/wallet-provider";
import { managementFields } from "@/lib/agent-consent";
import { approve } from "@/lib/approve";
import { api } from "@/lib/client";
import { AgentTitle, SCOPE_TEXT, type PublicAgent } from "@/components/agent-ui";
import { AppShell } from "@/components/app-shell";
import { Badge, Button, Field, Notice, Panel, cx, errMsg, inputCls, useToast } from "@/components/ui";

type Agent = PublicAgent & {
  clientId: string;
  version: string;
  redirectUris: string[];
  statusReason: string | null;
  createdAt: number;
  secretRotatedAt: number;
  connections: number;
  noticesToday: number;
  notifyPerDay: number;
};

/** Info: (20261209 - Luphia) 公司帳戶 → AI Agent：登記 Agent、取得 MCP 憑證、停用或刪除 */
export default function CompanyAgentsPage() {
  return (
    <AppShell title="公司的智能代理">
      <Suspense fallback={<CardSkeleton count={2} />}>
        <Body />
      </Suspense>
    </AppShell>
  );
}

function Body() {
  const entity = useSearchParams().get("entity") ?? "";
  const { wallet } = useWallet();
  const toast = useToast();
  const confirm = useConfirm();
  const [data, setData] = useState<{ usable: boolean; agents: Agent[]; available: string[]; version: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ agent: string; secret: string } | null>(null);
  const [editing, setEditing] = useState<Agent | "new" | null>(null);
  const [origin] = useState(() => (typeof window === "undefined" ? "" : window.location.origin));

  const load = useCallback(async () => {
    try {
      setData(await api(`/api/company/agents?entity=${entity}`));
    } catch (e) {
      setError(errMsg(e));
    }
  }, [entity]);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <CardSkeleton count={2} />;

  const act = async (a: Agent, what: "rotate" | "toggle" | "delete") => {
    try {
      if (!wallet) throw new Error("請先以自己的 Passkey 登入");
      if (what === "rotate") {
        if ((await confirm({ title: `重新產生「${a.name}」的 client secret？`, body: "舊密鑰、授權碼與權杖都會立即失效。新密鑰只會顯示一次。", confirmLabel: "重新產生", tone: "danger" })) === false) return;
        const proof = await approve(wallet, "agent.manage", managementFields(entity, a.id, "rotate-secret", a.version));
        const r = await api<{ clientSecret: string }>(`/api/company/agents/${a.id}`, { action: "rotate-secret", proof });
        setSecret({ agent: a.name, secret: r.clientSecret });
      } else if (what === "toggle") {
        const status = a.status === "active" ? "disabled" : "active";
        const proof = await approve(wallet, "agent.manage", managementFields(entity, a.id, "update", a.version, { status }));
        await api(`/api/company/agents/${a.id}`, { status, proof }, "PATCH");
        toast(a.status === "active" ? "已停用" : "已啟用", "ok");
      } else {
        if ((await confirm({ title: `刪除「${a.name}」？`, body: "所有用戶的授權會失效，通知與對話紀錄不再顯示，無法復原。", confirmLabel: "刪除智能代理", tone: "danger", requireText: a.name })) === false) return;
        const proof = await approve(wallet, "agent.manage", managementFields(entity, a.id, "delete", a.version));
        await api(`/api/company/agents/${a.id}`, { proof }, "DELETE");
        toast("已刪除", "ok");
      }
      await load();
    } catch (e) {
      toast(errMsg(e), "danger");
    }
  };

  return (
    <>
      <Link href="/company" className="text-sm text-ink-3 hover:text-ink-2">‹ 公司帳戶</Link>
      {!data.usable && <Notice tone="warn">只有經複核且具代理管理權的現任代表可以登記或變更代理。其他公司管理者仍可緊急停用。</Notice>}

      {secret && (
        <Panel title="請立即保存 client secret">
          <p className="text-sm text-ink-2">「{secret.agent}」的 client secret 只會顯示這一次。請存放在伺服器的密鑰管理中，不要放進前端程式或版本控制。</p>
          <Copyable value={secret.secret} testId="client-secret" />
          <Button variant="secondary" className="mt-3 w-full" onClick={() => setSecret(null)}>我已保存</Button>
        </Panel>
      )}

      {editing ? (
        <AgentForm
          entity={entity}
          available={data.available}
          version={editing === "new" ? data.version : editing.version}
          agent={editing === "new" ? null : editing}
          onCancel={() => setEditing(null)}
          onSaved={async (s) => {
            setEditing(null);
            if (s) setSecret(s);
            await load();
          }}
        />
      ) : (
        data.usable && (
          <Button className="w-full" onClick={() => setEditing("new")} testId="agent-new">登記新的智能代理</Button>
        )
      )}

      {data.agents.map((a) => (
        <Panel key={a.id}>
          <AgentTitle
            agent={a}
            right={a.active ? <Badge tone="ok">使用中</Badge> : a.status === "suspended" ? <Badge tone="danger">平臺暫停</Badge> : <Badge>已停用</Badge>}
          />
          {a.status !== "suspended" && a.statusReason && <Notice tone="warn">{a.statusReason}</Notice>}
          {a.status === "suspended" && <Notice tone="danger">{a.statusReason ?? "平臺暫停"}。請聯絡 contact@cafeca.io 申請複核。</Notice>}
          <p className="mt-2 text-sm text-ink-2">{a.purpose}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {a.scopes.map((s) => (
              <Badge key={s} tone={data.available.includes(s) ? "brand" : "neutral"}>
                {SCOPE_TEXT[s]?.name ?? s}
                {!data.available.includes(s) && "（尚未開放）"}
              </Badge>
            ))}
          </div>
          <div className="mt-2 text-xs text-ink-3">
            {a.connections} 位用戶連結 · 今日 {a.noticesToday} / {a.notifyPerDay.toLocaleString()} 則通知
          </div>

          <div className="mt-3 space-y-2 rounded-2xl border border-line p-3 text-xs">
            <Row label="MCP 端點" value={`${origin}/mcp`} />
            <Row label="client_id" value={a.clientId} />
            <Row label="連結頁" value={`${origin}/agent/${a.id}`} />
            <div className="text-ink-3">權杖：POST {origin}/api/oauth/token（grant_type=client_credentials）</div>
          </div>

          <div className="mt-3 grid grid-cols-4 gap-2">
            <Button size="sm" variant="secondary" disabled={!data.usable} onClick={() => setEditing(a)}>編輯</Button>
            <Button size="sm" variant="secondary" disabled={!data.usable} onClick={() => act(a, "rotate")}>換 secret</Button>
            <Button size="sm" variant="secondary" disabled={a.status === "suspended" || (!data.usable && a.status !== "active")} onClick={() => act(a, "toggle")}>
              {a.status === "active" ? "停用" : "啟用"}
            </Button>
            <Button size="sm" variant="danger" disabled={!data.usable} onClick={() => act(a, "delete")}>刪除</Button>
          </div>
        </Panel>
      ))}

      <p className="px-1 text-xs text-ink-3">
        登記與使用都不收費，以配額防止濫用。智能代理不能搜尋用戶，只能聯絡主動從連結頁同意的用戶；公司對智能代理的行為負責，詳見服務條款「智能代理」一節。
        <Link href="/agent-docs" className="ml-1 text-brand">開發文件</Link>
      </p>
    </>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-16 shrink-0 text-ink-3">{label}</span>
      <Copyable value={value} small />
    </div>
  );
}

function Copyable({ value, small, testId }: { value: string; small?: boolean; testId?: string }) {
  const toast = useToast();
  return (
    <button
      className={cx("flex min-w-0 flex-1 items-center gap-2 rounded-lg bg-surface-2 px-2 text-left font-mono", small ? "py-1 text-[11px]" : "mt-2 w-full py-2 text-xs")}
      onClick={() => navigator.clipboard?.writeText(value).then(() => toast("已複製", "ok"))}
      data-testid={testId}
    >
      <span className="min-w-0 flex-1 break-all">{value}</span>
      <span className="shrink-0 font-sans text-ink-3">複製</span>
    </button>
  );
}

function AgentForm({ entity, agent, onCancel, onSaved, version, available }: { entity: string; version: string; available: string[]; agent: Agent | null; onCancel: () => void; onSaved: (s: { agent: string; secret: string } | null) => void }) {
  const { wallet } = useWallet();
  const toast = useToast();
  const [name, setName] = useState(agent?.name ?? "");
  const [purpose, setPurpose] = useState(agent?.purpose ?? "");
  const [homepage, setHomepage] = useState(agent?.homepage ?? "");
  const [redirects, setRedirects] = useState((agent?.redirectUris ?? []).join("\n"));
  const [scopes, setScopes] = useState<string[]>(agent?.scopes.filter(s => available.includes(s)) ?? ["notify"]);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    const body = { name, purpose, homepage, redirectUris: redirects.split(/\s+/).filter(Boolean), scopes };
    try {
      if (!wallet) throw new Error("請先以自己的 Passkey 登入");
      const proof = await approve(wallet, "agent.manage", managementFields(entity, agent?.id ?? "", agent ? "update" : "register", version, body));
      if (agent) {
        await api(`/api/company/agents/${agent.id}`, { ...body, proof }, "PATCH");
        toast("已更新", "ok");
        onSaved(null);
      } else {
        const r = await api<{ agent: Agent; clientSecret: string }>("/api/company/agents", { entity, ...body, proof });
        onSaved({ agent: r.agent.name, secret: r.clientSecret });
      }
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title={agent ? `編輯「${agent.name}」` : "登記新的智能代理"}>
      <div className="space-y-3">
        <Field label="名稱（2–40 字；用戶會看到並標示 AI）">
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} data-testid="agent-name" />
        </Field>
        <Field label="用途（10–300 字；顯示在用戶的授權畫面）">
          <textarea className={cx(inputCls, "h-24 py-2")} value={purpose} onChange={(e) => setPurpose(e.target.value)} maxLength={300} data-testid="agent-purpose" />
        </Field>
        <Field label="網站（選填，https）">
          <input className={inputCls} value={homepage} onChange={(e) => setHomepage(e.target.value)} placeholder="https://" inputMode="url" />
        </Field>
        <div>
          <div className="mb-1.5 text-xs text-ink-3">申請的權限（用戶可逐項勾選）</div>
          <div className="grid grid-cols-2 gap-1.5">
            {available.map((s) => {
              const on = scopes.includes(s);
              return (
                <button
                  key={s}
                  onClick={() => setScopes((cur) => (on ? cur.filter((x) => x !== s) : [...cur, s]))}
                  className={cx("rounded-xl border px-3 py-2 text-left text-sm", on ? "border-brand text-brand" : "border-line text-ink-2")}
                >
                  {SCOPE_TEXT[s].name}
                </button>
              );
            })}
          </div>
        </div>
        {agent && <Notice tone="warn">儲存後舊權杖會失效。更改名稱、用途或網站，所有用戶都必須重新同意連結。</Notice>}
        <Field label="OAuth redirect_uri（選填；授權碼流程用，一行一個）">
          <textarea className={cx(inputCls, "h-20 py-2 font-mono text-xs")} value={redirects} onChange={(e) => setRedirects(e.target.value)} placeholder="https://example.com/oauth/callback" />
        </Field>
        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={onCancel}>取消</Button>
          <Button className="flex-1" onClick={save} busy={busy} disabled={!name.trim() || !purpose.trim() || !scopes.length} testId="agent-save">
            {agent ? "儲存" : "登記"}
          </Button>
        </div>
      </div>
    </Panel>
  );
}
