"use client";

import { CheckIcon, XIcon } from "@/components/icons";
import { useCallback, useEffect, useState } from "react";
import { AdminLogin, adminCall } from "@/components/admin-login";
import { Badge, Button, Notice, Panel, Spinner, cx, errMsg, inputCls, short } from "@/components/ui";

type Status = "active" | "inactive" | "scheduled" | "deleted";
type Deletion = { status: "scheduled" | "cancelled" | "deleted"; scheduledAt: number; dueAt: number; due: boolean; by: string; reason: string; deletedAt: number | null; cancelledAt: number | null; notice: { sent: boolean; reason?: string; at: number } | null } | null;
type Row = {
  id: string;
  handle: string | null;
  createdAt: number;
  lastActiveAt: number;
  lastActiveSource: "activity" | "created" | "device" | "terms" | "kyc";
  kyc: "approved" | "pending" | "none";
  devices: number;
  chat: boolean;
  email: boolean;
  status: Status;
  deletion: Deletion;
};
type ListRes = { total: number; rows: Row[]; policy: { inactiveDays: number; graceDays: number } };
type Detail = Row & {
  address: string;
  factoryKind: string;
  source: string;
  closedAt: number | null;
  closedBy: string | null;
  keys: { keyId: string; label: string | null; keyClass: number; addedAt: number; source: string; revokedAt: number | null }[];
  kycCases: { id: string; purpose: string; status: string; createdAt: number }[];
  terms: { version: string; at: number }[];
  chatRooms: number;
  ownedChatRooms: number;
  tickets: number;
  blockers: string[];
  history: { action: string; by: string; at: number; note?: string }[];
  emailMasked: string | null;
};

const TABS: { key: string; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "active", label: "使用中" },
  { key: "inactive", label: "久未使用" },
  { key: "scheduled", label: "預定刪除" },
  { key: "deleted", label: "已刪除" },
];

const STATUS: Record<Status, { label: string; tone: "ok" | "warn" | "danger" | "neutral" }> = {
  active: { label: "使用中", tone: "ok" },
  inactive: { label: "久未使用", tone: "warn" },
  scheduled: { label: "預定刪除", tone: "danger" },
  deleted: { label: "已刪除", tone: "neutral" },
};

const SOURCE: Record<Row["lastActiveSource"], string> = {
  activity: "登入／使用",
  created: "建立身分",
  device: "新增裝置",
  terms: "同意條款",
  kyc: "實名送件",
};

const HISTORY: Record<string, string> = { schedule: "預定刪除", cancel: "取消預定", delete: "刪除帳號", terminate: "終止帳號" };

const fmtDate = (t: number | null | undefined) => (t ? new Date(t).toLocaleDateString("zh-TW") : "—");
const fmtTime = (t: number | null | undefined) => (t ? new Date(t).toLocaleString("zh-TW", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
function ago(t: number) {
  const d = Math.floor((Date.now() - t) / 86_400_000);
  if (d < 1) return "今天";
  if (d < 60) return `${d} 天前`;
  if (d < 730) return `${Math.floor(d / 30)} 個月前`;
  return `${(d / 365).toFixed(1)} 年前`;
}

/** 帳號管理（admin）：查詢帳號；久未使用的帳號預定刪除 → 寬限期 → 刪除 */
export default function AccountsPage() {
  const [tab, setTab] = useState("all");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [data, setData] = useState<ListRes | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  // 由總覽連過來：?status=inactive
  useEffect(() => {
    const s = new URLSearchParams(window.location.search).get("status");
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (s && TABS.some((t) => t.key === s)) setTab(s);
  }, []);

  const load = useCallback(async () => {
    try {
      setData(await adminCall<ListRes>(`/api/admin/accounts?status=${tab}&q=${encodeURIComponent(query)}&limit=300`));
      setNeedLogin(false);
      setErr(null);
    } catch (e) {
      if ((e as { status?: number }).status === 401) setNeedLogin(true);
      else setErr(errMsg(e));
    }
  }, [tab, query]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelected(new Set());
    load();
  }, [load]);

  if (needLogin) return <AdminLogin title="帳號管理" onDone={load} />;

  const rows = data?.rows ?? [];
  const selectable = rows.filter((r) => r.status === "inactive");
  const allSelected = selectable.length > 0 && selectable.every((r) => selected.has(r.id));

  const schedule = async () => {
    if (!data || !selected.size) return;
    const noEmail = rows.filter((r) => selected.has(r.id) && !r.email).length;
    if (
      !window.confirm(
        `預定刪除 ${selected.size} 個帳號？\n\n寬限期 ${data.policy.graceDays} 天：期間內使用者只要登入或使用 App 就會自動取消。期滿後仍需在帳號詳情中逐一確認刪除。\n\n已登記 Email 的使用者會收到通知${noEmail ? `；其中 ${noEmail} 個沒有登記 Email，無法事先通知（服務條款第八條）` : ""}。`,
      )
    )
      return;
    setBusy(true);
    setErr(null);
    try {
      const r = await adminCall<{ scheduled: number; notified: number; skipped: { id: string; why: string }[] }>("/api/admin/accounts", { action: "schedule", ids: [...selected], reason });
      setMsg(`已預定刪除 ${r.scheduled} 個帳號，其中 ${r.notified} 個已寄 Email 通知${r.skipped.length ? `；略過 ${r.skipped.length} 個（${r.skipped.map((x) => x.why).join("、")}）` : ""}`);
      setSelected(new Set());
      setReason("");
      await load();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4 px-5 py-8">
      <div>
        <h1 className="text-2xl font-bold">帳號管理</h1>
        {data && (
          <p className="text-sm text-ink-3">
            超過 {data.policy.inactiveDays} 天未使用視為久未使用（服務條款第八條）；預定刪除後有 {data.policy.graceDays} 天寬限期，使用者再次使用即自動取消。
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1 overflow-x-auto rounded-xl bg-surface-2 p-1 text-sm">
          {TABS.map((t) => (
            <button key={t.key} className={cx("shrink-0 rounded-lg px-3 py-1.5", tab === t.key ? "bg-surface font-medium shadow-sm" : "text-ink-3")} onClick={() => setTab(t.key)} data-testid={`tab-${t.key}`}>
              {t.label}
            </button>
          ))}
        </div>
        <form
          className="flex min-w-[220px] flex-1 gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery(q);
          }}
        >
          <input className={inputCls} placeholder="搜尋地址或 @代稱" value={q} onChange={(e) => setQ(e.target.value)} data-testid="account-search" />
          <Button type="submit" variant="secondary">搜尋</Button>
        </form>
      </div>

      {err && <Notice tone="danger">{err}</Notice>}
      {msg && <Notice tone="ok">{msg}</Notice>}

      {tab === "inactive" && selectable.length > 0 && (
        <Panel className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(selectable.map((r) => r.id)))} />
            全選（{selectable.length}）
          </label>
          <input className={cx(inputCls, "h-9 min-w-[200px] flex-1")} placeholder="原因（選填，預設為久未使用）" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button size="sm" variant="danger" disabled={!selected.size} busy={busy} onClick={schedule} testId="schedule-delete">
            預定刪除（{selected.size}）
          </Button>
        </Panel>
      )}

      {!data ? (
        <div className="py-10"><Spinner className="text-brand" /></div>
      ) : rows.length === 0 ? (
        <Panel><p className="text-sm text-ink-3">沒有符合的帳號</p></Panel>
      ) : (
        <Panel className="overflow-hidden p-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="border-b border-line bg-surface-2 text-left text-xs text-ink-3">
                <tr>
                  {tab === "inactive" && <th className="w-10 px-3 py-2" />}
                  <th className="px-3 py-2 font-medium">帳號</th>
                  <th className="px-3 py-2 font-medium">最後使用</th>
                  <th className="px-3 py-2 font-medium">建立</th>
                  <th className="px-3 py-2 font-medium">實名</th>
                  <th className="px-3 py-2 font-medium">裝置</th>
                  <th className="px-3 py-2 font-medium">Email</th>
                  <th className="px-3 py-2 font-medium">狀態</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <tr key={r.id} className="cursor-pointer hover:bg-surface-2" onClick={() => setOpen(r.id)} data-testid="account-row">
                    {tab === "inactive" && (
                      <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                        {r.status === "inactive" && (
                          <input
                            type="checkbox"
                            aria-label={`選擇 ${r.id}`}
                            checked={selected.has(r.id)}
                            onChange={() =>
                              setSelected((cur) => {
                                const next = new Set(cur);
                                if (next.has(r.id)) next.delete(r.id);
                                else next.add(r.id);
                                return next;
                              })
                            }
                          />
                        )}
                      </td>
                    )}
                    <td className="px-3 py-2.5">
                      <div className="font-medium">{r.handle ? `@${r.handle}` : <span className="text-ink-3">（未設定代稱）</span>}</div>
                      <div className="font-mono text-xs text-ink-3">{short(r.id, 6)}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div>{ago(r.lastActiveAt)}</div>
                      <div className="text-xs text-ink-3">{fmtDate(r.lastActiveAt)} · {SOURCE[r.lastActiveSource]}</div>
                    </td>
                    <td className="px-3 py-2.5 text-ink-2">{fmtDate(r.createdAt)}</td>
                    <td className="px-3 py-2.5">{r.kyc === "approved" ? <Badge tone="ok">已實名</Badge> : r.kyc === "pending" ? <Badge tone="warn">審核中</Badge> : <span className="text-ink-3">—</span>}</td>
                    <td className="px-3 py-2.5 tabular-nums">{r.devices}</td>
                    <td className="px-3 py-2.5">{r.email ? <span title="已登記 Email，可以通知"><CheckIcon className="size-4 text-ok" /></span> : <span className="text-ink-3" title="沒有登記 Email，無法事先通知">—</span>}</td>
                    <td className="px-3 py-2.5">
                      <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
                      {r.status === "scheduled" && r.deletion && (
                        <div className={cx("mt-0.5 text-xs", r.deletion.due ? "text-danger" : "text-ink-3")}>
                          {r.deletion.due ? "寬限期已滿" : `${fmtDate(r.deletion.dueAt)} 到期`}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.total > rows.length && <div className="border-t border-line px-3 py-2 text-xs text-ink-3">共 {data.total} 筆，顯示前 {rows.length} 筆；請以搜尋縮小範圍</div>}
        </Panel>
      )}

      {open && (
        <AccountDrawer
          id={open}
          onClose={() => setOpen(null)}
          onChanged={(m) => {
            setMsg(m);
            load();
          }}
        />
      )}
    </div>
  );
}

function AccountDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: (msg: string) => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [reason, setReason] = useState("");
  const [term, setTerm] = useState<{ open: boolean; basis: "request" | "violation"; reason: string; confirm: string }>({ open: false, basis: "request", reason: "", confirm: "" });

  const load = useCallback(async () => {
    try {
      setD(await adminCall<Detail>(`/api/admin/accounts?id=${id}`));
    } catch (e) {
      setErr(errMsg(e));
    }
  }, [id]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const act = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    setErr(null);
    try {
      await adminCall("/api/admin/accounts", body);
      onChanged(done);
      setConfirm("");
      await load();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const due = d?.status === "scheduled" && !!d.deletion?.due;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40" onClick={onClose} role="dialog" aria-modal aria-label="帳號詳情">
      <div className="h-full w-full max-w-lg overflow-y-auto bg-bg shadow-2xl" onClick={(e) => e.stopPropagation()} data-testid="account-drawer">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-bg/95 px-5 py-3 backdrop-blur">
          <div className="min-w-0">
            <div className="truncate font-semibold">{d?.handle ? `@${d.handle}` : "帳號詳情"}</div>
            <div className="truncate font-mono text-xs text-ink-3">{id}</div>
          </div>
          <button className="grid size-9 place-items-center rounded-lg hover:bg-surface-2" onClick={onClose} aria-label="關閉"><XIcon className="size-4" /></button>
        </div>

        <div className="space-y-4 p-5">
          {err && <Notice tone="danger">{err}</Notice>}
          {!d ? (
            <Spinner className="text-brand" />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={STATUS[d.status].tone}>{STATUS[d.status].label}</Badge>
                {d.kyc === "approved" && <Badge tone="ok">已實名</Badge>}
                {d.chat && <Badge>已啟用聊天</Badge>}
              </div>

              <Panel>
                <dl className="grid grid-cols-[7rem_1fr] gap-y-1.5 text-sm">
                  <dt className="text-ink-3">最後使用</dt>
                  <dd>{fmtTime(d.lastActiveAt)}（{ago(d.lastActiveAt)}，依據：{SOURCE[d.lastActiveSource]}）</dd>
                  <dt className="text-ink-3">建立身分</dt>
                  <dd>{fmtTime(d.createdAt)}（{d.source === "chain" ? "由鏈上同步" : "App 建立"}）</dd>
                  <dt className="text-ink-3">裝置金鑰</dt>
                  <dd>{d.keys.filter((k) => !k.revokedAt).length} 把有效／共 {d.keys.length} 把</dd>
                  <dt className="text-ink-3">實名案件</dt>
                  <dd>{d.kycCases.length ? d.kycCases.map((c) => `${c.status}（${fmtDate(c.createdAt)}）`).join("、") : "—"}</dd>
                  <dt className="text-ink-3">條款同意</dt>
                  <dd>{d.terms.length ? d.terms.map((t) => `${t.version}（${fmtDate(t.at)}）`).join("、") : "—"}</dd>
                  <dt className="text-ink-3">聊天室</dt>
                  <dd>{d.chatRooms} 間（自己建立 {d.ownedChatRooms} 間）</dd>
                  <dt className="text-ink-3">代稱</dt>
                  <dd>
                    {d.handle ? `@${d.handle}` : "—"}
                    {d.status !== "deleted" && (
                      <a href={`/admin/handles?q=${d.id}`} className="ml-2 text-xs text-brand">管理代稱 →</a>
                    )}
                  </dd>
                  <dt className="text-ink-3">聯絡 Email</dt>
                  <dd>{d.emailMasked ?? <span className="text-ink-3">未登記（無法事先通知）</span>}</dd>
                  <dt className="text-ink-3">票券</dt>
                  <dd>{d.tickets} 張</dd>
                  {d.closedAt && (
                    <>
                      <dt className="text-ink-3">刪除時間</dt>
                      <dd>{fmtTime(d.closedAt)}（{d.closedBy}）</dd>
                    </>
                  )}
                </dl>
              </Panel>

              {d.status === "inactive" && (
                <Panel title="預定刪除">
                  <p className="mb-2 text-sm text-ink-2">這個帳號已超過期限未使用。預定刪除後進入寬限期，使用者在期間內登入或使用 App 就會自動取消。</p>
                  <input className={cx(inputCls, "mb-2")} placeholder="原因（選填）" value={reason} onChange={(e) => setReason(e.target.value)} />
                  <Button variant="danger" size="sm" busy={busy} onClick={() => act({ action: "schedule", ids: [d.id], reason }, "已預定刪除")}>預定刪除</Button>
                </Panel>
              )}

              {d.status === "scheduled" && d.deletion && (
                <Panel title={due ? "寬限期已滿" : "預定刪除中"}>
                  <p className="text-sm text-ink-2">
                    {fmtTime(d.deletion.scheduledAt)} 由 {d.deletion.by} 預定刪除（{d.deletion.reason}）。寬限期到 {fmtTime(d.deletion.dueAt)}。
                  </p>
                  <p className="mt-1 text-xs text-ink-3">
                    Email 通知：
                    {d.deletion.notice?.sent
                      ? `已寄出（${fmtTime(d.deletion.notice.at)}）`
                      : d.deletion.notice?.reason === "no-email"
                        ? "沒有登記 Email，無法事先通知"
                        : d.deletion.notice
                          ? `未寄出（${d.deletion.notice.reason}）`
                          : "—"}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" busy={busy} onClick={() => act({ action: "cancel", id: d.id }, "已取消預定刪除")} testId="cancel-delete">取消預定刪除</Button>
                  </div>
                  {due && (
                    <div className="mt-4 space-y-2 rounded-xl border border-danger/40 bg-danger-bg/40 p-3" data-testid="delete-box">
                      <div className="text-sm font-semibold text-danger">刪除帳號（無法復原）</div>
                      <ul className="list-disc space-y-0.5 pl-5 text-xs text-ink-2">
                        <li>所有裝置金鑰失效，這個身分不能再登入；使用者需以新的 Passkey 建立新身分</li>
                        <li>移除代稱與個人檔案（代稱保留不開放他人註冊）、票券、裝置配對</li>
                        <li>刪除 DropHere 帳戶：撤銷金鑰、刪除自己建立的 {d.ownedChatRooms} 間聊天室（含訊息與檔案）、從對方的聊天室移除</li>
                        <li>寄出最後一封通知後刪除聯絡 Email</li>
                        <li>保留依法需保存的紀錄：實名驗證、條款同意、資料調閱、稽核紀錄</li>
                        <li>鏈上的錢包合約與實名證明無法刪除</li>
                      </ul>
                      {d.blockers.length > 0 ? (
                        <Notice tone="warn">需要先處理：{d.blockers.join("、")}</Notice>
                      ) : (
                        <>
                          <input
                            className={inputCls}
                            placeholder={`輸入地址最後 6 碼（${d.id.slice(-6).toLowerCase()}）確認`}
                            value={confirm}
                            onChange={(e) => setConfirm(e.target.value)}
                            data-testid="delete-confirm"
                          />
                          <Button
                            variant="danger"
                            className="w-full"
                            busy={busy}
                            disabled={confirm.trim().toLowerCase() !== d.id.slice(-6).toLowerCase()}
                            onClick={() => act({ action: "delete", id: d.id, confirm }, `已刪除帳號 ${short(d.id, 6)}`)}
                            testId="delete-account"
                          >
                            刪除帳號
                          </Button>
                        </>
                      )}
                    </div>
                  )}
                </Panel>
              )}

              {d.status !== "deleted" && (
                <Panel>
                  {!term.open ? (
                    <button className="text-sm text-danger underline" onClick={() => setTerm({ ...term, open: true })} data-testid="terminate-open">
                      本人申請終止或違規終止（服務條款第九條）…
                    </button>
                  ) : (
                    <div className="space-y-2" data-testid="terminate-box">
                      <div className="text-sm font-semibold text-danger">終止帳號（立即刪除，無法復原）</div>
                      <div className="flex gap-4 text-sm">
                        <label className="flex items-center gap-1.5">
                          <input type="radio" checked={term.basis === "request"} onChange={() => setTerm({ ...term, basis: "request" })} /> 本人申請（第九條第 1 項）
                        </label>
                        <label className="flex items-center gap-1.5">
                          <input type="radio" checked={term.basis === "violation"} onChange={() => setTerm({ ...term, basis: "violation" })} /> 違反條款或法令（第九條第 2 項）
                        </label>
                      </div>
                      <textarea
                        className={cx(inputCls, "h-20 py-2")}
                        placeholder={term.basis === "request" ? "申請信件日期、寄件 Email，以及確認本人的方式" : "違規事實與先前通知改善的紀錄"}
                        value={term.reason}
                        onChange={(e) => setTerm({ ...term, reason: e.target.value })}
                      />
                      <p className="text-xs text-ink-3">不經寬限期，處理方式與久未使用的刪除相同；會以聯絡 Email 寄出最後通知（有登記時）。</p>
                      <input
                        className={inputCls}
                        placeholder={`輸入地址最後 6 碼（${d.id.slice(-6).toLowerCase()}）確認`}
                        value={term.confirm}
                        onChange={(e) => setTerm({ ...term, confirm: e.target.value })}
                      />
                      <div className="flex gap-2">
                        <Button
                          variant="danger"
                          size="sm"
                          busy={busy}
                          disabled={term.reason.trim().length < 4 || term.confirm.trim().toLowerCase() !== d.id.slice(-6).toLowerCase() || d.blockers.length > 0}
                          onClick={() => act({ action: "terminate", id: d.id, basis: term.basis, reason: term.reason, confirm: term.confirm }, `已終止帳號 ${short(d.id, 6)}`)}
                          testId="terminate-account"
                        >
                          終止並刪除帳號
                        </Button>
                        <Button size="sm" variant="secondary" onClick={() => setTerm({ open: false, basis: "request", reason: "", confirm: "" })}>取消</Button>
                      </div>
                      {d.blockers.length > 0 && <Notice tone="warn">需要先處理：{d.blockers.join("、")}</Notice>}
                    </div>
                  )}
                </Panel>
              )}

              {d.history.length > 0 && (
                <Panel title="刪除流程紀錄">
                  <ul className="space-y-1 text-sm">
                    {d.history.map((h, i) => (
                      <li key={i} className="flex gap-2">
                        <span className="shrink-0 text-xs text-ink-3">{fmtTime(h.at)}</span>
                        <span>{HISTORY[h.action] ?? h.action}</span>
                        <span className="min-w-0 truncate text-xs text-ink-3">{h.by}{h.note ? ` · ${h.note}` : ""}</span>
                      </li>
                    ))}
                  </ul>
                </Panel>
              )}

              <Panel title="裝置金鑰">
                <ul className="space-y-1 text-xs">
                  {d.keys.map((k) => (
                    <li key={k.keyId} className={cx("flex items-center gap-2", !!k.revokedAt && "text-ink-3 line-through")}>
                      <span className="font-mono">{short(k.keyId, 6)}</span>
                      <span className="min-w-0 flex-1 truncate">{k.label ?? (k.keyClass === 2 ? "實體卡" : "裝置")}</span>
                      <span>{fmtDate(k.addedAt)}</span>
                    </li>
                  ))}
                </ul>
              </Panel>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
