"use client";

import { useConfirm } from "@/components/admin-ui";
import { CardSkeleton } from "@/components/skeleton";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { approve } from "@/lib/approve";
import { useWallet } from "@/components/wallet-provider";
import { connectionFields, type ConsentTarget } from "@/lib/agent-consent";
import { AgentTitle, SCOPE_TEXT, type PublicAgent } from "@/components/agent-ui";
import { AppShell } from "@/components/app-shell";
import { CheckIcon } from "@/components/icons";
import { Button, Notice, Panel, Switch, cx, errMsg, inputCls, useToast } from "@/components/ui";

type Connection = { scopes: string[]; shareHandle: boolean; emailImportant: boolean; expiresAt: number | null; status: "active" | "revoked" | "expired"; blocked: boolean };
type Info = { agent: PublicAgent; target: ConsentTarget | null; available: string[]; connection: Connection | null; hasEmail: boolean; hasHandle: boolean };

const DAYS: { v: number | null; label: string }[] = [
  { v: 30, label: "30 天" },
  { v: 90, label: "90 天" },
  { v: 365, label: "1 年" },
  { v: null, label: "不設期限" },
];

/** Info: (20261209 - Luphia) AI Agent 連結頁：用戶從 Agent 的連結或 QR code 開啟，逐項勾選權限後連結 */
export default function AgentConnectPage() {
  return (
    <AppShell title="連結智能代理" hideNav>
      <Suspense fallback={<CardSkeleton count={1} lines={4} />}>
        <ConnectBody />
      </Suspense>
    </AppShell>
  );
}

function ConnectBody() {
  const { wallet } = useWallet();
  const { id } = useParams<{ id: string }>();
  const ref = useSearchParams().get("ref") ?? undefined;
  const toast = useToast();
  const confirm = useConfirm();
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scopes, setScopes] = useState<string[]>([]);
  const [shareHandle, setShareHandle] = useState(false);
  const [emailImportant, setEmailImportant] = useState(false);
  const [days, setDays] = useState<number | null>(90);
  const [busy, setBusy] = useState<"connect" | "block" | null>(null);
  const [done, setDone] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api<Info>(`/api/agents/${encodeURIComponent(id)}`);
      setInfo(r);
      const usable = r.agent.scopes.filter((x) => r.available.includes(x));
      const c = r.connection?.status === "active" ? r.connection : null;
      setScopes(c ? c.scopes.filter(s => usable.includes(s)) : []);
      setShareHandle(c?.shareHandle ?? false);
      setEmailImportant(c?.emailImportant ?? false);
    } catch (e) {
      setError(errMsg(e));
    }
  }, [id]);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!info) return <CardSkeleton count={1} lines={4} />;
  const { agent, connection } = info;
  const connected = connection?.status === "active";

  const connect = async () => {
    setBusy("connect");
    try {
      if (!wallet || !info.target) throw new Error("請先以自己的 Passkey 登入");
      const params = { agentId: agent.id, scopes, shareHandle, emailImportant, days, ref };
      const summary = scopes.map(x => SCOPE_TEXT[x]?.name ?? x).join("、");
      const detail = [shareHandle && "提供代稱", emailImportant && "轉寄重要通知", ref && "提供連結參數 " + ref].filter(Boolean).join("、");
      if (await confirm({ title: "授權「" + agent.name + "」？",
        body: agent.company.name + " 提供「" + agent.purpose + "」。開放" + summary + (detail ? "、" + detail : "") +
          "，" + (days ? "有效 " + days + " 天" : "不設期限") + "。代理可讀取你傳給它的文字。這次不授權簽署或支出。",
        confirmLabel: "以 Passkey 授權" }) === false) return;
      const proof = await approve(wallet, "agent.connect", connectionFields(info.target, params));
      await api("/api/agents/connections", { ...params, proof });
      setDone(true);
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(null);
    }
  };
  const block = async () => {
    if ((await confirm({ title: `封鎖「${agent.name}」？`, body: "封鎖後它無法再通知你，也無法再請你連結。可以在「設定 → 智能代理」解除。", confirmLabel: "封鎖", tone: "danger" })) === false) return;
    setBusy("block");
    try {
      await api(`/api/agents/connections/${agent.id}`, { action: "block" });
      toast("已封鎖", "ok");
      await load();
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(null);
    }
  };

  if (done) {
    return (
      <Panel>
        <div className="flex flex-col items-center gap-3 py-4 text-center" data-testid="agent-connected">
          <span className="grid size-12 place-items-center rounded-full bg-ok-bg text-ok">
            <CheckIcon className="size-6" />
          </span>
          <div className="text-lg font-semibold">已連結「{agent.name}」</div>
          <p className="text-sm text-ink-2">它的通知會出現在 CAFECA 的聊天中，與一般用戶分開列在「智能代理」，並標示 AI 與負責公司。你可以隨時在「設定 → 智能代理」撤銷或封鎖。</p>
          <div className="flex w-full gap-2 pt-2">
            {agent.homepage && (
              <a href={agent.homepage} className="flex-1" rel="noopener noreferrer">
                <Button variant="secondary" className="w-full">回到 {new URL(agent.homepage).host}</Button>
              </a>
            )}
            <Link href="/settings/agents" className="flex-1">
              <Button className="w-full">管理智能代理</Button>
            </Link>
          </div>
        </div>
      </Panel>
    );
  }

  return (
    <>
      <Panel>
        <AgentTitle agent={agent} />
        <p className="mt-3 whitespace-pre-wrap text-sm text-ink-2">{agent.purpose}</p>
        {agent.homepage && (
          <a href={agent.homepage} target="_blank" rel="noopener noreferrer" className="mt-2 block truncate text-xs text-brand">
            {agent.homepage}
          </a>
        )}
      </Panel>

      <Notice>
        這是由「{agent.company.name}」負責的 AI，不是 CAFECA 官方，也不是真人。它不會取得你的金鑰、Email 或實名資料；只能在你勾選的範圍內與你聯絡。
      </Notice>

      {connection?.blocked ? (
        <Notice tone="warn">你已封鎖這個智能代理。要連結請先到「設定 → 智能代理」解除封鎖。</Notice>
      ) : !agent.active ? (
        <Notice tone="warn">這個智能代理目前停用或暫停中，暫時無法連結。</Notice>
      ) : (
        <Panel title={connected ? "你已連結，可以調整授權" : "要授權的項目"}>
          <ul className="space-y-2">
            {agent.scopes.map((s) => {
              const open = info.available.includes(s);
              const on = scopes.includes(s);
              return (
                <li key={s} className={cx("flex items-center gap-3 rounded-2xl border border-line px-3 py-2.5", !open && "opacity-50")}>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{SCOPE_TEXT[s]?.name ?? s}</span>
                    <span className="block text-xs text-ink-3">{open ? SCOPE_TEXT[s]?.desc : "尚未開放"}</span>
                  </span>
                  <Switch checked={on && open} disabled={!open} label={SCOPE_TEXT[s]?.name ?? s} testId={`scope-${s}`} onChange={(v) => setScopes((cur) => (v ? [...cur, s] : cur.filter((x) => x !== s)))} />
                </li>
              );
            })}
          </ul>

          <div className="mt-4 space-y-2">
            <Option
              title="提供我的 @代稱"
              desc={info.hasHandle ? "讓智能代理知道你在 CAFECA 的代稱；不勾選時它只會拿到專屬代號" : "你還沒有設定代稱"}
              checked={shareHandle}
              disabled={!info.hasHandle}
              onChange={setShareHandle}
            />
            <Option
              title="重要通知也寄到 Email"
              desc={info.hasEmail ? "由 CAFECA 轉寄，智能代理拿不到你的 Email" : "你還沒有登記聯絡 Email"}
              checked={emailImportant}
              disabled={!info.hasEmail}
              onChange={setEmailImportant}
            />
          </div>

          <div className="mt-4">
            <div className="mb-1.5 text-xs text-ink-3">授權有效期</div>
            <div className="grid grid-cols-4 gap-1.5">
              {DAYS.map((d) => (
                <button
                  key={String(d.v)}
                  onClick={() => setDays(d.v)}
                  className={cx(inputCls, "h-10 px-0 text-center text-sm", days === d.v && "border-brand text-brand")}
                  data-testid={`days-${d.v ?? "none"}`}
                >
                  {d.label}
                </button>
              ))}
            </div>
          </div>

          <Button className="mt-5 w-full" onClick={connect} busy={busy === "connect"} disabled={!scopes.length} testId="agent-connect">
            {connected ? "更新授權" : `連結「${agent.name}」`}
          </Button>
        </Panel>
      )}

      {!connection?.blocked && (
        <button onClick={block} disabled={!!busy} className="mx-auto block text-sm text-ink-3 hover:text-danger" data-testid="agent-block">
          我不認識這個智能代理，封鎖它
        </button>
      )}
    </>
  );
}

function Option({ title, desc, checked, disabled, onChange }: { title: string; desc: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className={cx("flex items-center gap-3 rounded-2xl border border-line px-3 py-2.5", disabled && "opacity-60")}>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs text-ink-3">{desc}</span>
      </span>
      <Switch checked={checked && !disabled} disabled={disabled} label={title} onChange={onChange} />
    </div>
  );
}
