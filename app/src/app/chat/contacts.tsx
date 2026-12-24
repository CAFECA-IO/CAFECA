"use client";

import Link from "next/link";
import { useState } from "react";
import type { Address } from "viem";
import { api } from "@/lib/client";
import { approve } from "@/lib/approve";
import { inviteFields, type ConsentTarget } from "@/lib/agent-consent";
import { useWallet } from "@/components/wallet-provider";
import { AgentAvatar, AiBadge } from "@/components/agent-ui";
import { useConfirm } from "@/components/admin-ui";
import { PhoneIcon } from "@/components/call-view";
import { useInbox } from "@/components/inbox-provider";
import { Button, Panel, cx, errMsg, short, useToast } from "@/components/ui";

/** Info: (20261211 - Luphia) 聊天邀請與聯絡人（服務條款 2027-01 第五條第 4 項；開發計劃 C2） */
export type Person = { address: Address; handle: string | null; linked: boolean };
export type AgentRef = { id: string; name: string; company: string; target?: ConsentTarget };
export type Overview = {
  incoming: ({ id: string; kind: "user" | "agent"; note: string | null; createdAt: number; expiresAt: number } & ({ user: Person } | { agent: AgentRef }))[];
  outgoing: { id: string; user: Person; note: string | null; createdAt: number; expiresAt: number }[];
  contacts: { users: Person[]; agents: AgentRef[] };
  blocked: Person[];
  limits: { noteMax: number; days: number };
};

const nameOf = (p: { address: string; handle: string | null }) => (p.handle ? `@${p.handle}` : short(p.address));
const ago = (t: number, now: number) => {
  const d = now - t;
  if (d < 3_600_000) return `${Math.max(1, Math.floor(d / 60_000))} 分鐘前`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)} 小時前`;
  return `${Math.floor(d / 86_400_000)} 天前`;
};

function Initial({ p, className }: { p: { address: string; handle: string | null }; className?: string }) {
  return (
    <span className={cx("grid size-10 shrink-0 place-items-center rounded-full bg-brand-bg font-semibold text-brand", className)} aria-hidden>
      {(p.handle?.[0] ?? p.address.slice(2, 3)).toUpperCase()}
    </span>
  );
}

/** Info: (20261211 - Luphia) 「邀請」：待回應（用戶與智能代理）與我送出的邀請；沒有任何邀請時不顯示 */
export function InvitesPanel({ data, reload }: { data: Overview; reload: () => void }) {
  const { wallet } = useWallet();
  const toast = useToast();
  const confirm = useConfirm();
  const { refreshNotices } = useInbox();
  const [busy, setBusy] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  if (!data.incoming.length && !data.outgoing.length) return null;

  const act = async (id: string, action: "accept" | "decline" | "block" | "cancel", done: string) => {
    setBusy(`${id}:${action}`);
    try {
      const row = data.incoming.find(x => x.id === id);
      let proof;
      if (action === "accept" && row && "agent" in row) {
        const t = row.agent.target;
        if (!t || !wallet) throw new Error("請重新登入並確認代理資料");
        const until = t.expiresAt ? "至 " + new Date(t.expiresAt).toLocaleString("zh-TW") : "不設期限";
        if (await confirm({ title: "新增 AI 對話權限？", body: t.company + " 的 " + t.name + " 可讀取你傳給它的文字，" + until +
          "。用途為「" + t.purpose + "」。不包含私人對話、簽署或支出權限。", confirmLabel: "以 Passkey 同意" }) === false) return;
        proof = await approve(wallet, "agent.chat", inviteFields(t, id));
      }
      await api("/api/chat/invites", { action, id, proof });
      toast(done, "ok");
      reload();
      refreshNotices();
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(null);
    }
  };
  const block = async (id: string, name: string, agent: boolean) => {
    const ok = await confirm({
      title: `封鎖 ${name}？`,
      body: agent
        ? "封鎖後這個智能代理不能再通知或邀請你，也不能再請你連結。可以在「設定 → 智能代理」解除。"
        : "封鎖後不會再看到對方的邀請，對方也不能和你聊天或通話。對方不會收到通知；可以在「可以通話的對象」下方的封鎖名單解除。",
      confirmLabel: "封鎖",
      tone: "danger",
    });
    if (ok !== false) await act(id, "block", `已封鎖 ${name}`);
  };

  return (
    <Panel title={<span className="flex items-center gap-2">邀請{data.incoming.length > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-full bg-brand px-1.5 text-[11px] font-semibold text-white">{data.incoming.length}</span>}</span>}>
      <ul className="divide-y divide-line" data-testid="chat-invites">
        {data.incoming.map((x) => {
          const agent = "agent" in x ? x.agent : null;
          const user = "user" in x ? x.user : null;
          const name = agent ? agent.name : nameOf(user!);
          return (
            <li key={x.id} className="py-3" data-testid="invite-incoming">
              <div className="flex items-start gap-3">
                {agent ? <AgentAvatar name={agent.name} className="size-10 text-base" /> : <Initial p={user!} />}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate font-medium">{name}</span>
                    {agent && <AiBadge />}
                    <span className="ml-auto shrink-0 text-[11px] text-ink-3">{ago(x.createdAt, now)}</span>
                  </div>
                  <div className="text-xs text-ink-3">{agent ? `負責公司：${agent.company || "—"} · 想和你開啟對話` : "想和你聊天"}</div>
                  {x.note && <p className="mt-1 whitespace-pre-wrap break-words rounded-xl bg-surface-2 px-3 py-2 text-sm text-ink-2">{x.note}</p>}
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" busy={busy === `${x.id}:accept`} disabled={!!busy} onClick={() => act(x.id, "accept", agent ? `已同意，${name} 可以和你對話` : `已同意，現在可以和 ${name} 聊天`)} testId="invite-accept">
                      同意
                    </Button>
                    <Button size="sm" variant="secondary" busy={busy === `${x.id}:decline`} disabled={!!busy} onClick={() => act(x.id, "decline", "已拒絕，對方不會收到通知")} testId="invite-decline">
                      拒絕
                    </Button>
                    <button className="ml-auto text-xs text-ink-3 hover:text-danger" disabled={!!busy} onClick={() => block(x.id, name, !!agent)}>
                      封鎖
                    </button>
                  </div>
                </div>
              </div>
            </li>
          );
        })}
        {data.outgoing.map((x) => (
          <li key={x.id} className="flex items-center gap-3 py-3" data-testid="invite-outgoing">
            <Initial p={x.user} className="opacity-70" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{nameOf(x.user)}</div>
              <div className="text-xs text-ink-3">等待對方回應 · {new Date(x.expiresAt).toLocaleDateString("zh-TW")} 到期</div>
            </div>
            <Button size="sm" variant="secondary" busy={busy === `${x.id}:cancel`} disabled={!!busy} onClick={() => act(x.id, "cancel", "已取消邀請")}>
              取消
            </Button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** Info: (20261211 - Luphia) 「可以通話的對象」：可收合；用戶可以傳訊息或通話，智能代理可以開啟對話；下方是封鎖名單 */
export function ContactsPanel({ data, reload, onMessage, onCall }: { data: Overview; reload: () => void; onMessage: (p: Person) => void; onCall: (p: Person) => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [showBlocked, setShowBlocked] = useState(false);
  const total = data.contacts.users.length + data.contacts.agents.length;
  if (!total && !data.blocked.length) return null;

  const unblock = async (p: Person) => {
    try {
      await api("/api/chat/invites", { action: "unblock", peer: p.address });
      toast(`已解除封鎖 ${nameOf(p)}`, "ok");
      reload();
    } catch (e) {
      toast(errMsg(e), "danger");
    }
  };

  return (
    <Panel
      title={
        <button className="flex items-center gap-1.5" onClick={() => setOpen((x) => !x)} aria-expanded={open} data-testid="contacts-toggle">
          可以通話的對象
          <span className="text-sm font-normal text-ink-3">（{total}）</span>
          <svg viewBox="0 0 24 24" className={cx("size-4 text-ink-3 transition", open && "rotate-180")} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      }
    >
      {open && (
        <>
          <ul className="divide-y divide-line" data-testid="contacts">
            {data.contacts.users.map((p) => (
              <li key={p.address} className="flex items-center gap-3 py-2.5">
                <Initial p={p} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{nameOf(p)}</div>
                  {!p.linked && <div className="text-xs text-ink-3">對方尚未啟用聊天</div>}
                </div>
                <Button size="sm" variant="secondary" onClick={() => onMessage(p)}>
                  傳訊息
                </Button>
                <button
                  className="grid size-9 shrink-0 place-items-center rounded-xl border border-line text-ink hover:bg-surface-2 disabled:opacity-40"
                  onClick={() => onCall(p)}
                  disabled={!p.linked}
                  aria-label={`和 ${nameOf(p)} 通話`}
                  title="通話"
                >
                  <PhoneIcon className="size-4" />
                </button>
              </li>
            ))}
            {data.contacts.agents.map((a) => (
              <li key={a.id} className="flex items-center gap-3 py-2.5">
                <AgentAvatar name={a.name} className="size-10 text-base" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{a.name}</span>
                    <AiBadge />
                  </div>
                  {a.company && <div className="truncate text-xs text-ink-3">負責公司：{a.company}</div>}
                </div>
                <Link href={`/chat/agent/${a.id}`}>
                  <Button size="sm" variant="secondary">開啟對話</Button>
                </Link>
              </li>
            ))}
          </ul>
          {data.blocked.length > 0 && (
            <div className="mt-2 border-t border-line pt-2">
              <button className="text-xs text-ink-3 hover:text-ink-2" onClick={() => setShowBlocked((x) => !x)} aria-expanded={showBlocked}>
                封鎖名單（{data.blocked.length}）
              </button>
              {showBlocked && (
                <ul className="mt-1 divide-y divide-line">
                  {data.blocked.map((p) => (
                    <li key={p.address} className="flex items-center gap-3 py-2">
                      <span className="min-w-0 flex-1 truncate text-sm text-ink-2">{nameOf(p)}</span>
                      <button className="text-xs text-brand" onClick={() => unblock(p)}>
                        解除封鎖
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </Panel>
  );
}
