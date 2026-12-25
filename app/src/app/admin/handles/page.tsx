"use client";

import { useCallback, useEffect, useState } from "react";
import { AdminLogin, adminCall, authorizedCall } from "@/components/admin-login";
import { AdminEmpty, AdminLoading, AdminPage, useConfirm, useToast } from "@/components/admin-ui";
import { Badge, Button, Panel, inputCls, short } from "@/components/ui";

type Info =
  | { state: "active"; owner: string }
  | { state: "retired"; owner: string }
  | { state: "reserved"; by: string; at: number; reason: string }
  | { state: "word" }
  | { state: "free" };
type Res = {
  result: { handle: string; account: string | null; info: Info; current: string | null } | null;
  reserved: { handle: string; by: string; at: number; reason: string }[];
};

const STATE: Record<Info["state"], { label: string; tone: "ok" | "warn" | "danger" | "neutral" | "brand" }> = {
  active: { label: "使用中", tone: "ok" },
  retired: { label: "使用者舊代稱（保留中）", tone: "neutral" },
  reserved: { label: "平臺保留", tone: "brand" },
  word: { label: "系統保留字", tone: "warn" },
  free: { label: "未使用", tone: "neutral" },
};

/**
 * Info: (20261208 - Luphia)
 * 代稱管理（admin）：查詢代稱或地址、變更或移除違反規範的代稱、平台保留與釋出。
 * 所有操作都要填寫原因、寫入稽核紀錄，並以 Email 通知當事人（有登記時）。
 */
export default function HandlesPage() {
  const [q, setQ] = useState("");
  const [data, setData] = useState<Res | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const [newHandle, setNewHandle] = useState("");

  const load = useCallback(async (query = "") => {
    try {
      setData(await adminCall<Res>(`/api/admin/handles?q=${encodeURIComponent(query)}`));
      setNeedLogin(false);
    } catch (e) {
      if ((e as { status?: number }).status === 401) setNeedLogin(true);
      else toast.error(e);
    }
  }, [toast]);
  // Info: (20261208 - Luphia) 由帳號詳情連過來：?q=<地址>
  useEffect(() => {
    const init = new URLSearchParams(window.location.search).get("q") ?? "";
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setQ(init);
    load(init);
  }, [load]);

  if (needLogin) return <AdminLogin title="代稱管理" onDone={() => load(q)} />;

  /** Info: (20261210 - Luphia) 每個操作都先開確認對話框填寫原因（寫入稽核紀錄並通知當事人） */
  const act = async (
    ask: { title: string; body: string; confirmLabel: string; danger?: boolean },
    body: Record<string, unknown>,
    done: (r: Record<string, unknown>) => string,
  ) => {
    const reason = await confirm({
      title: ask.title,
      body: ask.body,
      confirmLabel: ask.confirmLabel,
      tone: ask.danger ? "danger" : "default",
      input: { label: "原因（必填，寫入稽核紀錄；有登記 Email 時會通知當事人）", minLength: 2, multiline: true },
    });
    if (reason === false) return;
    setBusy(true);
    try {
      const r = await authorizedCall<Record<string, unknown>>("/api/admin/handles", "handles", { ...body, reason });
      toast.ok(done(r));
      setNewHandle("");
      await load(q);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  const notified = (r: Record<string, unknown>) => (r.notified ? "，已寄 Email 通知" : "（使用者沒有登記 Email，未通知）");

  const r = data?.result;

  return (
    <AdminPage
      title="代稱管理"
      description="依服務條款第三條第 3 項，管理者可以變更或移除冒用他人、品牌或官方名義、不雅或違法的代稱，並保留或釋出代稱。被變更或移除的舊代稱改由平臺保留，避免被他人立即註冊冒用。"
      width="narrow"
    >
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          load(q);
        }}
      >
        <input className={inputCls} placeholder="@代稱 或 地址" value={q} onChange={(e) => setQ(e.target.value)} data-testid="handle-query" />
        <Button type="submit" variant="secondary">查詢</Button>
      </form>


      {r && (
        <Panel title={r.handle ? `@${r.handle}` : short(r.account ?? "", 6)}>
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge tone={STATE[r.info.state].tone}>{STATE[r.info.state].label}</Badge>
              {r.account && <span className="font-mono text-xs text-ink-3">{r.account}</span>}
              {r.info.state === "reserved" && <span className="text-xs text-ink-3">{r.info.reason} · {r.info.by} · {new Date(r.info.at).toLocaleDateString("zh-TW")}</span>}
              {r.info.state === "retired" && r.current && <span className="text-xs text-ink-3">目前代稱 @{r.current}</span>}
            </div>

            {r.account && r.info.state !== "retired" && (
              <div className="space-y-2 rounded-xl border border-line p-3">
                <div className="text-sm font-medium">{r.current ? `變更或移除 @${r.current}` : "為這個帳號設定代稱"}</div>
                <div className="flex flex-wrap gap-2">
                  <div className="relative min-w-[180px] flex-1">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3">@</span>
                    <input className={`${inputCls} pl-7`} placeholder="新代稱" value={newHandle} onChange={(e) => setNewHandle(e.target.value.replace(/^@+/, "").toLowerCase())} />
                  </div>
                  <Button
                    busy={busy}
                    disabled={!newHandle}
                    onClick={() =>
                      act(
                        { title: r.current ? `把 @${r.current} 改為 @${newHandle}？` : `為這個帳號設定 @${newHandle}？`, body: r.current ? `舊代稱 @${r.current} 改由平臺保留，其他人不能註冊。` : "使用者之後仍可以自行更改代稱。", confirmLabel: "變更代稱", danger: !!r.current },
                        { action: "set", account: r.account, handle: newHandle },
                        (x) => `已改為 @${x.to}${notified(x)}`,
                      )
                    }
                  >
                    變更代稱
                  </Button>
                  {r.current && (
                    <Button
                      variant="danger"
                      busy={busy}
                      onClick={() =>
                        act(
                          { title: `移除 @${r.current}？`, body: "這個帳號將沒有代稱，舊代稱改由平臺保留，其他人不能註冊。", confirmLabel: "移除代稱", danger: true },
                          { action: "remove", account: r.account },
                          (x) => `已移除 @${x.handle}${notified(x)}`,
                        )
                      }
                      testId="handle-remove"
                    >
                      移除代稱
                    </Button>
                  )}
                </div>
              </div>
            )}

            {(r.info.state === "free" || r.info.state === "reserved" || r.info.state === "retired") && r.handle && (
              <div className="space-y-2 rounded-xl border border-line p-3">
                <div className="text-sm font-medium">{r.info.state === "free" ? "平臺保留這個代稱" : "釋出保留，讓其他人可以註冊"}</div>
                {r.info.state === "retired" && <p className="text-xs text-ink-3">這是使用者換掉的舊代稱（或已刪除帳號的代稱），原本保留給該使用者。釋出後任何人都可以註冊。</p>}
                {r.info.state === "free" ? (
                  <Button variant="secondary" size="sm" busy={busy} onClick={() => act({ title: `平臺保留 @${r.handle}？`, body: "保留後任何人都不能註冊這個代稱，直到釋出為止。", confirmLabel: "平臺保留" }, { action: "reserve", handle: r.handle }, () => `已保留 @${r.handle}`)}>平臺保留</Button>
                ) : (
                  <Button variant="secondary" size="sm" busy={busy} onClick={() => act({ title: `釋出 @${r.handle}？`, body: "釋出後任何人都可以註冊這個代稱。", confirmLabel: "釋出", danger: true }, { action: "release", handle: r.handle }, () => `已釋出 @${r.handle}`)} testId="handle-release">釋出</Button>
                )}
              </div>
            )}
          </div>
        </Panel>
      )}

      <Panel title={`平臺保留的代稱（${data?.reserved.length ?? 0}）`}>
        {!data ? (
          <AdminLoading />
        ) : data.reserved.length === 0 ? (
          <AdminEmpty description="系統保留字（cafeca、admin、support、official 等）不列在這裡，任何人都不能註冊。">沒有平臺保留的代稱</AdminEmpty>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {data.reserved.map((x) => (
              <li key={x.handle} className="flex items-center gap-3 py-2">
                <button className="font-mono font-medium text-brand" onClick={() => { setQ(x.handle); load(x.handle); }}>@{x.handle}</button>
                <span className="min-w-0 flex-1 truncate text-xs text-ink-3">{x.reason}</span>
                <span className="shrink-0 text-xs text-ink-3">{new Date(x.at).toLocaleDateString("zh-TW")}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </AdminPage>
  );
}
