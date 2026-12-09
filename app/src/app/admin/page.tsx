"use client";

import { CheckIcon } from "@/components/icons";
import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AdminLogin, adminCall } from "@/components/admin-login";
import { pagesFor } from "@/components/admin-nav";
import { Notice, Panel, Spinner, cx, errMsg } from "@/components/ui";

type Overview = {
  me: { who: string; roles: string[] };
  accounts: { total: number; active30: number; new7: number; inactive: number; scheduled: number; due: number; deleted: number } | null;
  kyc: { review: number; processing: number; entityReview: number } | null;
  disclosures: { consent: number; review: number; approved1: number } | null;
  staff: { active: number } | null;
  audit: { seq: number; at: string; who: string; action: string }[] | null;
};

const ACTION_LABEL: Record<string, string> = {
  "account.deletion.schedule": "預定刪除帳號",
  "account.deletion.cancel": "取消預定刪除",
  "account.delete": "刪除帳號",
  "terms.accept": "同意條款",
  "handle.admin.set": "管理者變更代稱",
  "handle.admin.remove": "管理者移除代稱",
  "handle.admin.reserve": "保留代稱",
  "handle.admin.release": "釋出代稱",
  "email.verify": "登記 Email",
  "email.remove": "移除 Email",
};

/** 管理後台總覽：依角色顯示待辦事項、帳號概況與最近的稽核紀錄 */
export default function AdminHome() {
  const [data, setData] = useState<Overview | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await adminCall<Overview>("/api/admin/overview"));
      setNeedLogin(false);
    } catch (e) {
      if ((e as { status?: number }).status === 401) setNeedLogin(true);
      else setErr(errMsg(e));
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  if (needLogin) return <AdminLogin title="CAFECA 管理後台" onDone={load} />;
  if (!data) return <div className="p-10">{err ? <Notice tone="danger">{err}</Notice> : <Spinner className="text-brand" />}</div>;

  const todos: { label: string; n: number; href: string; tone?: "warn" | "danger" }[] = [];
  if (data.kyc) {
    todos.push({ label: "KYC 待人工複核", n: data.kyc.review, href: "/admin/kyc", tone: "warn" });
    todos.push({ label: "法人驗證待複核", n: data.kyc.entityReview, href: "/admin/entity", tone: "warn" });
  }
  if (data.disclosures) {
    todos.push({ label: "資料調閱待覆核", n: data.disclosures.review, href: "/admin/disclosures", tone: "warn" });
    todos.push({ label: "資料調閱待第二位放行", n: data.disclosures.approved1, href: "/admin/disclosures", tone: "warn" });
  }
  if (data.accounts) todos.push({ label: "寬限期已滿、可刪除的帳號", n: data.accounts.due, href: "/admin/accounts?status=scheduled", tone: "danger" });
  const pending = todos.filter((t) => t.n > 0);

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-5 py-8">
      <div>
        <h1 className="text-2xl font-bold">總覽</h1>
        <p className="text-sm text-ink-3">{data.me.who}</p>
      </div>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold text-ink-2">待辦事項</h2>
        {pending.length === 0 ? (
          <Panel><p className="flex items-center gap-1.5 text-sm text-ink-3" data-testid="todo-empty"><CheckIcon className="size-4 text-ok" />目前沒有待處理的項目</p></Panel>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {pending.map((t) => (
              <Link key={t.label} href={t.href} data-testid="todo">
                <Panel className="h-full transition hover:border-brand">
                  <div className={cx("text-3xl font-bold tabular-nums", t.tone === "danger" ? "text-danger" : "text-warn")}>{t.n}</div>
                  <div className="text-sm text-ink-2">{t.label} →</div>
                </Panel>
              </Link>
            ))}
          </div>
        )}
      </section>

      {data.accounts && (
        <section className="space-y-2">
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-semibold text-ink-2">帳號</h2>
            <Link href="/admin/accounts" className="text-xs text-brand">帳號管理 →</Link>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <Stat label="帳號總數" value={data.accounts.total} />
            <Stat label="30 天內使用" value={data.accounts.active30} />
            <Stat label="7 天內新增" value={data.accounts.new7} />
            <Stat label="久未使用" value={data.accounts.inactive} href="/admin/accounts?status=inactive" />
            <Stat label="預定刪除" value={data.accounts.scheduled} href="/admin/accounts?status=scheduled" sub={data.accounts.due ? `${data.accounts.due} 個已到期` : undefined} />
          </div>
        </section>
      )}

      {(data.kyc || data.disclosures) && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold text-ink-2">審核佇列</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {data.kyc && <Stat label="KYC 自動驗證中" value={data.kyc.processing} href="/admin/kyc" />}
            {data.kyc && <Stat label="KYC 待人工複核" value={data.kyc.review} href="/admin/kyc" />}
            {data.kyc && <Stat label="法人待複核" value={data.kyc.entityReview} href="/admin/entity" />}
            {data.disclosures && <Stat label="調閱等待當事人同意" value={data.disclosures.consent} href="/admin/disclosures" />}
            {data.disclosures && <Stat label="調閱待覆核／放行" value={data.disclosures.review + data.disclosures.approved1} href="/admin/disclosures" />}
          </div>
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {data.audit && (
          <section className="space-y-2">
            <div className="flex items-baseline justify-between">
              <h2 className="text-sm font-semibold text-ink-2">最近的稽核紀錄</h2>
              <Link href="/admin/audit" className="text-xs text-brand">全部 →</Link>
            </div>
            <Panel>
              {data.audit.length === 0 ? (
                <p className="text-sm text-ink-3">尚無紀錄</p>
              ) : (
                <ul className="divide-y divide-line text-sm">
                  {data.audit.map((e) => (
                    <li key={e.seq} className="flex items-center gap-3 py-2">
                      <span className="w-10 shrink-0 font-mono text-xs text-ink-3">#{e.seq}</span>
                      <span className="min-w-0 flex-1 truncate">{ACTION_LABEL[e.action] ?? e.action}</span>
                      <span className="hidden max-w-[40%] truncate text-xs text-ink-3 sm:block">{e.who}</span>
                      <span className="shrink-0 text-xs text-ink-3">{new Date(e.at).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </section>
        )}

        <section className="space-y-2">
          <h2 className="text-sm font-semibold text-ink-2">功能</h2>
          <div className="grid gap-2">
            {pagesFor(data.me.roles)
              .flatMap((g) => g.pages)
              .filter((p) => p.href !== "/admin")
              .map((p) => (
                <Link key={p.href} href={p.href} className="rounded-xl border border-line bg-surface px-4 py-3 transition hover:border-brand">
                  <div className="text-sm font-medium">{p.title}</div>
                  <div className="text-xs text-ink-3">{p.desc}</div>
                </Link>
              ))}
          </div>
        </section>
      </div>
    </div>
  );
}

function Stat({ label, value, href, sub }: { label: string; value: number; href?: string; sub?: string }) {
  const body: ReactNode = (
    <Panel className={cx("h-full", href && "transition hover:border-brand")}>
      <div className="text-2xl font-bold tabular-nums">{value.toLocaleString("zh-TW")}</div>
      <div className="text-xs text-ink-3">{label}</div>
      {sub && <div className="mt-0.5 text-xs text-danger">{sub}</div>}
    </Panel>
  );
  return href ? <Link href={href}>{body}</Link> : body;
}
