"use client";

import { ErrorState } from "@/components/empty-state";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AdminEmpty, AdminLoading, AdminPage, AdminSection, AdminStat, useToast } from "@/components/admin-ui";
import { AdminLogin, adminCall } from "@/components/admin-login";
import { pagesFor } from "@/components/admin-nav";
import { Panel, cx } from "@/components/ui";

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

/** Info: (20261208 - Luphia) 管理後台總覽：依角色顯示待辦事項、帳號概況與最近的稽核紀錄 */
export default function AdminHome() {
  const [data, setData] = useState<Overview | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const toast = useToast();
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await adminCall<Overview>("/api/admin/overview"));
      setNeedLogin(false);
    } catch (e) {
      if ((e as { status?: number }).status === 401) setNeedLogin(true);
      else {
        toast.error(e);
        setFailed(true);
      }
    }
  }, [toast]);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  if (needLogin) return <AdminLogin title="CAFECA 管理後台" onDone={load} />;
  if (!data)
    return (
      <AdminPage title="總覽">
        {failed ? <Panel><ErrorState compact onRetry={() => { setFailed(false); load(); }} /></Panel> : <AdminLoading variant="cards" />}
      </AdminPage>
    );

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
    <AdminPage title="總覽" meta={data.me.who}>
      {data.me.roles.includes("admin") && (
        <Link href="/admin/activation" className="block" data-testid="activation-entry">
          <Panel className="flex items-center justify-between gap-3 transition hover:border-brand">
            <div><h2 className="font-semibold">開站檢查</h2>
              <p className="mt-1 text-sm text-ink-2">核對管理員與備援裝置、BORG 同步、合約授權和私密登入。</p>
            </div>
            <span className="shrink-0 text-sm font-medium text-brand">查看進度 →</span>
          </Panel>
        </Link>
      )}
      <AdminSection title="待辦事項">
        {pending.length === 0 ? (
          <Panel><div data-testid="todo-empty"><AdminEmpty art="done">目前沒有待處理的項目</AdminEmpty></div></Panel>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {pending.map((t) => (
              <Link key={t.label} href={t.href} data-testid="todo">
                <Panel className="h-full transition hover:border-brand">
                  <div className={cx("text-3xl font-bold tabular-nums", t.tone === "danger" ? "text-danger" : "text-warn")}>{t.n}</div>
                  <div className="text-sm text-ink-2">{t.label}</div>
                </Panel>
              </Link>
            ))}
          </div>
        )}
      </AdminSection>

      {data.accounts && (
        <AdminSection title="帳號" action={<Link href="/admin/accounts" className="text-xs text-brand">帳號管理</Link>}>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <AdminStat label="帳號總數" value={data.accounts.total} />
            <AdminStat label="30 天內使用" value={data.accounts.active30} />
            <AdminStat label="7 天內新增" value={data.accounts.new7} />
            <AdminStat label="久未使用" value={data.accounts.inactive} href="/admin/accounts?status=inactive" />
            <AdminStat label="預定刪除" value={data.accounts.scheduled} href="/admin/accounts?status=scheduled" sub={data.accounts.due ? `${data.accounts.due} 個已到期` : undefined} />
          </div>
        </AdminSection>
      )}

      {(data.kyc || data.disclosures) && (
        <AdminSection title="審核佇列">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {data.kyc && <AdminStat label="KYC 自動驗證中" value={data.kyc.processing} href="/admin/kyc" />}
            {data.kyc && <AdminStat label="KYC 待人工複核" value={data.kyc.review} href="/admin/kyc" />}
            {data.kyc && <AdminStat label="法人待複核" value={data.kyc.entityReview} href="/admin/entity" />}
            {data.disclosures && <AdminStat label="調閱等待當事人同意" value={data.disclosures.consent} href="/admin/disclosures" />}
            {data.disclosures && <AdminStat label="調閱待覆核／放行" value={data.disclosures.review + data.disclosures.approved1} href="/admin/disclosures" />}
          </div>
        </AdminSection>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {data.audit && (
          <AdminSection title="最近的稽核紀錄" action={<Link href="/admin/audit" className="text-xs text-brand">全部</Link>}>
            <Panel>
              {data.audit.length === 0 ? (
                <AdminEmpty>尚無紀錄</AdminEmpty>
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
          </AdminSection>
        )}

        <AdminSection title="功能">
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
        </AdminSection>
      </div>
    </AdminPage>
  );
}

