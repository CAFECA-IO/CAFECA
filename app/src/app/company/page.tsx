"use client";

import { MandatePanel } from "@/components/mandates";
import { CardSkeleton } from "@/components/skeleton";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { getAddress, isAddress, keccak256, toHex, type Address } from "viem";
import { api } from "@/lib/client";
import { runOp } from "@/lib/actions";
import { ROLE, ROLE_LABEL, createEntityCall, predictEntity, runEntityOp, setMemberCall } from "@/lib/entity";
import { HipkiError, hipkiCards, hipkiSign, type HipkiCard } from "@/lib/hipki";
import { AddressInput } from "@/components/address-input";
import { AppShell } from "@/components/app-shell";
import { useCardConfirm } from "@/components/card-provider";
import { useWallet } from "@/components/wallet-provider";
import { Badge, Button, Field, Notice, Panel, Spinner, TxLink, cx, errMsg, inputCls, short, useToast } from "@/components/ui";

type Application = { id: string; ubn: string; status: "pending" | "review" | "approved" | "rejected"; path: string; at: number; companyName: string | null; reasons: string[]; result: { txHash?: string; error?: string } | null };
type Entity = {
  entity: Address;
  role: number;
  displayName: string | null;
  renewal?: boolean;
  verified: { ubn: string; name: string; approvedAt: number } | null;
  monitor: { status: string; detail?: string } | null;
  application: Application | null;
};
type Member = { member: Address; role: number; handle: string | null };

export default function CompanyPage() {
  return (
    <AppShell title="公司帳戶">
      <CompanyBody />
    </AppShell>
  );
}

function CompanyBody() {
  const { wallet, chain } = useWallet();
  const w = wallet!;
  const confirmOnCard = useCardConfirm();
  const toast = useToast();
  const [data, setData] = useState<{ supported: boolean; entities: Entity[] } | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Address | null>(null);

  const load = useCallback(async () => {
    const r = await api<{ supported: boolean; entities: Entity[] }>("/api/entity").catch(() => ({ supported: false, entities: [] }));
    setData(r);
    setOpen((o) => o ?? r.entities[0]?.entity ?? null);
  }, []);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const create = async () => {
    setBusy(true);
    try {
      const salt = keccak256(toHex(`${name.trim()}:${Date.now()}`));
      const entity = await predictEntity(w.address, salt);
      const res = await runOp(w, createEntityCall(salt), confirmOnCard);
      await api("/api/entity", { entity, displayName: name.trim() });
      toast(<span>公司帳戶已建立 <TxLink hash={res.txHash} /></span>, "ok");
      setName("");
      setOpen(entity);
      await load();
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(false);
    }
  };

  if (!data) return <CardSkeleton count={2} />;
  if (!data.supported) return <Notice>公司帳戶功能尚未在這個網路上啟用（需要部署法人帳戶合約）。</Notice>;

  return (
    <>
      <Panel title="公司帳戶">
        <p className="text-sm text-ink-2">
          公司帳戶是一個獨立的 CAFECA 身分，沒有自己的金鑰，由你與同事以各自的 Passkey 代為簽署，稽核時看得到是誰簽的。以公司名義簽署文件須先取得限定用途的委任，簽後再由代表人覆核。
        </p>
      </Panel>

      {data.entities.map((e) => (
        <EntityCard key={e.entity} e={e} open={open === e.entity} onToggle={() => setOpen(open === e.entity ? null : e.entity)} onChanged={load} />
      ))}

      <Panel title="建立公司帳戶">
        {chain.level < 2 ? (
          <Notice tone="warn">
            建立公司帳戶需要先完成個人實名驗證（L2）。<Link href="/kyc" className="text-brand">前往驗證</Link>
          </Notice>
        ) : (
          <>
            <div className="flex gap-2">
              <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="顯示名稱，例如 咖啡豆小舖" data-testid="entity-name" />
              <Button onClick={create} busy={busy} disabled={!name.trim()} testId="entity-create">建立</Button>
            </div>
            <p className="mt-2 text-xs text-ink-3">你會成為第一位管理者。以統編申請時須提供代表權證據，經獨立複核後才能取得指定權限。</p>
          </>
        )}
      </Panel>
    </>
  );
}

function statusBadge(e: Entity) {
  if (e.verified && e.monitor?.status === "suspended") return <Badge tone="warn">暫停，需重新驗證</Badge>;
  if (e.monitor?.status === "revoked") return <Badge tone="danger">已撤銷</Badge>;
  if (e.monitor?.status === "revoked") return <Badge tone="danger">已撤銷</Badge>;
  if (e.renewal) return <Badge tone="warn">代表權待重新核驗</Badge>;
  if (e.verified) return <Badge tone="ok">已驗證</Badge>;
  if (e.application?.status === "review") return <Badge tone="warn">人工複核中</Badge>;
  if (e.application?.status === "rejected") return <Badge tone="danger">未通過</Badge>;
  return <Badge>未驗證</Badge>;
}

function EntityCard({ e, open, onToggle, onChanged }: { e: Entity; open: boolean; onToggle: () => void; onChanged: () => Promise<void> }) {
  const { wallet } = useWallet();
  const w = wallet!;
  const toast = useToast();
  const admin = e.role === ROLE.ADMIN;
  const [members, setMembers] = useState<Member[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ubn, setUbn] = useState("");
  const [letter, setLetter] = useState<File | null>(null);
  const [newMember, setNewMember] = useState("");
  const [newRole, setNewRole] = useState<number>(ROLE.OPERATOR);

  const refresh = useCallback(async () => {
    const m = await api<{ members: Member[] }>(`/api/entity/members?entity=${e.entity}`).catch(() => null);
    setMembers(m?.members ?? []);
  }, [e.entity]);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (open) refresh();
  }, [open, refresh]);

  const wrap = (id: string, fn: () => Promise<void>) => async () => {
    setBusy(id);
    try {
      await fn();
      await refresh();
      await onChanged();
    } catch (err) {
      toast(errMsg(err), "danger");
    } finally {
      setBusy(null);
    }
  };

  const resolve = async (q: string): Promise<Address> => {
    const v = q.trim();
    if (isAddress(v)) return getAddress(v);
    return (await api<{ address: Address }>(`/api/profile?q=${encodeURIComponent(v)}`)).address;
  };

  const apply = wrap("apply", async () => {
    const fd = new FormData();
    fd.append("entity", e.entity);
    fd.append("ubn", ubn.trim());
    if (letter) fd.append("letter", letter);
    const r = await fetch("/api/entity/apply", { method: "POST", body: fd });
    const j = (await r.json()) as { error?: string; application?: Application };
    if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
    const st = j.application?.status;
    toast(st === "approved" ? "驗證通過，已簽發法人證明" : st === "review" ? "已送出，待人工複核" : `未通過：${j.application?.reasons[0] ?? ""}`, st === "rejected" ? "danger" : "ok");
  });

  const addMember = wrap("member", async () => {
    const m = await resolve(newMember);
    const res = await runEntityOp(w, e.entity, setMemberCall(m, newRole));
    toast(<span>已設定成員 <TxLink hash={res.txHash} /></span>, "ok");
    setNewMember("");
  });

  const changeRole = (m: Address, role: number) =>
    wrap("m" + m, async () => {
      const res = await runEntityOp(w, e.entity, setMemberCall(m, role));
      toast(<span>{role === ROLE.NONE ? "已移除成員" : "已變更角色"} <TxLink hash={res.txHash} /></span>, "ok");
    })();

  // Info: (20260929 - Luphia) 工商憑證綁定（P1.5）：桌機上的 HiPKI 跨平台網頁元件＋讀卡機
  const [cards, setCards] = useState<HipkiCard[] | null | undefined>(undefined);
  const [pin, setPin] = useState("");
  const [tbs, setTbs] = useState<string | null>(null);
  const detect = async () => setCards(await hipkiCards());
  const bindByCert = wrap("cert", async () => {
    const ch = await api<{ id: string; tbs: string }>("/api/entity/moeaca", { entity: e.entity });
    setTbs(ch.tbs);
    let sig;
    try {
      sig = await hipkiSign({ tbs: ch.tbs, pin });
    } catch (err) {
      throw new Error(err instanceof HipkiError ? err.message : errMsg(err));
    }
    const r = await api<{ application?: Application }>("/api/entity/moeaca", { id: ch.id, signature: sig.signature, certb64: sig.certb64 });
    setPin("");
    const st = r.application?.status;
    toast(st === "review" ? "憑證已驗證，等待代表權複核" : r.application?.reasons[0] ?? "未通過", st === "review" ? "ok" : "danger");
  });

  const canApply = admin && (!e.verified || e.renewal) && !["review", "pending"].includes(e.application?.status ?? "");

  return (
    <Panel
      title={e.displayName ?? short(e.entity, 6)}
      action={
        <button onClick={onToggle} className="flex items-center gap-2" data-testid={`entity-${e.entity}`}>
          {statusBadge(e)}
          <span className="text-xs text-ink-3">{open ? "收合" : "展開"}</span>
        </button>
      }
    >
      <div className="font-mono text-xs text-ink-3" data-testid="entity-address">{e.entity}</div>
      <div className="mt-1 text-xs text-ink-3">你的角色：{ROLE_LABEL[e.role]}</div>
      {e.verified && (
        <div className="mt-2 rounded-xl border border-line px-3 py-2 text-sm" data-testid="entity-verified">
          {e.verified.name}
          <span className="ml-2 font-mono text-xs text-ink-3">統編 {e.verified.ubn}</span>
        </div>
      )}
      {open && e.verified && <MandatePanel entity={e.entity} wallet={w} members={members ?? []} />}
      {admin && e.verified && !["suspended", "revoked"].includes(e.monitor?.status ?? "") && (
        <Link href={`/company/agents?entity=${e.entity}`} className="mt-2 flex items-center justify-between rounded-xl border border-line px-3 py-2 text-sm hover:bg-surface-2" data-testid="entity-agents">
          <span>
            <span className="block font-medium">智能代理</span>
            <span className="block text-xs text-ink-3">由具代理管理權的代表登記。公司管理者可緊急停用。</span>
          </span>
          <span className="text-ink-3" aria-hidden>›</span>
        </Link>
      )}
      {e.monitor?.status === "suspended" && <Notice tone="warn">{e.monitor.detail ?? "商工登記資料已變更"}。請管理者重新申請驗證。</Notice>}
      {e.monitor?.status === "revoked" && <Notice tone="danger">{e.monitor.detail ?? "公司已解散或撤銷"}，法人證明已撤銷。</Notice>}

      {open && (
        <div className="mt-4 space-y-5">
          {e.application?.status === "review" && <Notice tone="warn">驗證申請（統編 {e.application.ubn}）人工複核中，通常 1 個工作天內完成。</Notice>}
          {e.application?.status === "rejected" && !e.verified && <Notice tone="danger">上次申請未通過：{e.application.reasons.join("；")}</Notice>}

          {canApply && (
            <section className="space-y-2" data-testid="entity-apply">
              <div className="text-sm font-medium">以商工登記驗證</div>
              <input className={inputCls} value={ubn} onChange={(ev) => setUbn(ev.target.value.replace(/\D/g, "").slice(0, 8))} placeholder="統一編號（8 碼）" inputMode="numeric" data-testid="entity-ubn" />
              <label className="block text-xs text-ink-3">
                請附代表權證明或代表人簽署的授權書（PDF 或圖片）
                <input type="file" accept="application/pdf,image/png,image/jpeg" className="mt-1 block text-xs" onChange={(ev) => setLetter(ev.target.files?.[0] ?? null)} data-testid="entity-letter" />
              </label>
              <Button className="w-full" onClick={apply} busy={busy === "apply"} disabled={ubn.length !== 8 || !letter} testId="entity-apply-btn">送出驗證</Button>
              <div className="mt-3 rounded-xl border border-line p-3" data-testid="entity-moeaca">
                <div className="text-sm font-medium">或以工商憑證綁定（桌機＋讀卡機）</div>
                <p className="mt-1 text-[11px] text-ink-3">用公司的工商憑證 IC 卡簽署綁定請求：統一編號取自憑證，仍需獨立複核代表權。需要安裝 HiPKI 跨平臺網頁元件（<a className="underline" href="https://moeaca.nat.gov.tw/download/download_4.html" target="_blank" rel="noreferrer">工商憑證管理中心下載</a>）。</p>
                {cards === undefined ? (
                  <Button size="sm" variant="secondary" className="mt-2" onClick={detect} testId="moeaca-detect">偵測讀卡機</Button>
                ) : cards === null ? (
                  <p className="mt-2 text-xs text-danger" data-testid="moeaca-status">找不到 HiPKI 元件（http://localhost:61161）。請確認已安裝並啟動，或改用上方統編驗證。 <button className="underline" onClick={detect}>重試</button></p>
                ) : (
                  <div className="mt-2 space-y-2">
                    <p className="text-xs text-ink-2" data-testid="moeaca-status">
                      {cards.length ? `已偵測到卡片：${cards.map((c) => c.subject ?? c.cardSN ?? c.slot).join("、")}` : "元件已啟動，但沒有偵測到卡片，請插入工商憑證 IC 卡"}
                    </p>
                    <div className="flex gap-2">
                      <input className={inputCls} type="password" value={pin} onChange={(ev) => setPin(ev.target.value)} placeholder="工商憑證 PIN 碼" autoComplete="off" data-testid="moeaca-pin" />
                      <Button onClick={bindByCert} busy={busy === "cert"} disabled={pin.length < 6} testId="moeaca-sign">以憑證簽署</Button>
                    </div>
                    {tbs && <pre className="whitespace-pre-wrap rounded-lg bg-surface-2 p-2 text-[11px] text-ink-2" data-testid="moeaca-tbs">{tbs}</pre>}
                    <p className="text-[11px] text-ink-3">PIN 碼只交給你電腦上的元件，不會送到 CAFECA。</p>
                  </div>
                )}
              </div>
              <p className="text-[11px] text-ink-3">以經濟部商工登記公示資料查詢：公司狀況須為「核准設立」。同名只供比對，代表權由專人複核。CAFECA 每天重新查詢，代表人或公司狀況改變時會暫停或撤銷。</p>
            </section>
          )}

          <section>
            <div className="mb-2 text-sm font-medium">成員</div>
            {!members ? (
              <Spinner className="text-brand" />
            ) : (
              <ul className="divide-y divide-line text-sm" data-testid="entity-members">
                {members.map((m) => (
                  <li key={m.member} className="flex items-center justify-between gap-2 py-2">
                    <span className="min-w-0">
                      {m.handle ? `@${m.handle}` : short(m.member, 6)}
                      {m.member.toLowerCase() === w.address.toLowerCase() && <span className="ml-1 text-xs text-ink-3">（你）</span>}
                      <span className={cx("ml-2 text-xs", m.role === ROLE.ADMIN ? "text-brand" : "text-ink-3")}>{ROLE_LABEL[m.role]}</span>
                    </span>
                    {admin && (
                      <span className="flex shrink-0 gap-1">
                        <Button size="sm" variant="secondary" busy={busy === "m" + m.member} onClick={() => changeRole(m.member, m.role === ROLE.ADMIN ? ROLE.OPERATOR : ROLE.ADMIN)}>
                          設為{m.role === ROLE.ADMIN ? "經辦" : "管理者"}
                        </Button>
                        <Button size="sm" variant="secondary" onClick={() => changeRole(m.member, ROLE.NONE)}>移除</Button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {admin && (
              <div className="mt-3 space-y-2">
                <Field label="新增成員（需完成 L2 實名）">
                  <AddressInput value={newMember} onChange={setNewMember} placeholder="@代稱 或 0x…" />
                </Field>
                <div className="flex gap-2">
                  <select className={inputCls} value={newRole} onChange={(ev) => setNewRole(Number(ev.target.value))} data-testid="entity-role">
                    <option value={ROLE.OPERATOR}>經辦：以公司身分登入與簽署</option>
                    <option value={ROLE.ADMIN}>管理者：另可管理成員與呼叫其他合約</option>
                  </select>
                  <Button onClick={addMember} busy={busy === "member"} disabled={!newMember.trim()} testId="entity-add-member">新增</Button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </Panel>
  );
}
