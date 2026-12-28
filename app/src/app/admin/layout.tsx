"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { adminCall, type StaffView } from "@/components/admin-login";
import { ADMIN_SESSION_EVENT, pagesFor, type AdminPage } from "@/components/admin-nav";
import { ToastProvider } from "@/components/admin-ui";
import { CafecaTile } from "@/components/cafeca-logo";
import { Badge, cx } from "@/components/ui";

const ROLE_LABEL: Record<string, string> = { admin: "管理者", kyc: "KYC 複核", disclosure: "資料調閱", limits: "額度", audit: "稽核" };

/**
 * Info: (20261208 - Luphia)
 * 管理後台外框：桌面版左側選單、手機版上方橫向選單，依角色顯示功能。
 * 未登入時直接顯示頁面（各頁自己的 Passkey 登入畫面）。
 */
export default function AdminLayout({ children }: { children: ReactNode }) {
  // Info: (20261211 - Luphia) 所有後台頁面：確認用 useConfirm()（ConfirmProvider 在根版面的 Providers，會員端共用），操作結果與錯誤用 useToast()
  return (
    <ToastProvider>
      <AdminShell>{children}</AdminShell>
    </ToastProvider>
  );
}

function AdminShell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [me, setMe] = useState<StaffView | null>(null);

  const load = useCallback(() => {
    adminCall<{ staff: StaffView | null }>("/api/admin/session")
      .then((r) => setMe(r.staff))
      .catch(() => setMe(null));
  }, []);
  useEffect(() => {
    load();
  }, [load, path]);
  useEffect(() => {
    window.addEventListener(ADMIN_SESSION_EVENT, load);
    return () => window.removeEventListener(ADMIN_SESSION_EVENT, load);
  }, [load]);

  const logout = async () => {
    await adminCall("/api/admin/session", { action: "logout" });
    setMe(null);
    // Info: (20261208 - Luphia) 回到總覽：各頁重新掛載時會顯示登入畫面
    router.replace("/admin");
    router.refresh();
  };

  // Info: (20261228 - Luphia) 開站只保留返回、身分與登出。固定 main 的位置，避免較晚載入的身分列清掉已選取的工單。
  if (path === "/admin/activation") return <div className="min-h-dvh bg-bg">
    {me && <header className="border-b border-line bg-surface">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 py-3 pl-20 pr-5 text-sm min-[1160px]:pl-5">
        <Link href="/admin" className="flex shrink-0 items-center gap-2 font-medium hover:text-brand">
          <CafecaTile className="hidden size-7 min-[370px]:block" /><span className="hidden font-semibold sm:inline">CAFECA</span>
          <span className="text-ink-2">返回管理後台</span>
        </Link>
        <div className="flex min-w-0 items-center gap-3">
          <span className="truncate text-ink-2" title={me.who} data-testid="staff-me">{me.name}</span>
          <button className="shrink-0 text-ink-2 hover:text-danger" onClick={logout} data-testid="staff-logout">登出</button>
        </div>
      </div>
    </header>}
    <main>{children}</main>
  </div>;

  if (!me || path.startsWith("/admin/join")) return <div className="min-h-dvh bg-bg">{children}</div>;
  const groups = pagesFor(me.roles);
  const isActive = (p: AdminPage) => (p.href === "/admin" ? path === "/admin" : path === p.href || path.startsWith(p.href + "/"));

  return (
    <div className="min-h-dvh bg-bg md:flex">
      {/* Info: (20261208 - Luphia) 桌面：左側選單 */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-line bg-surface md:flex">
        <Link href="/admin" className="flex items-center gap-2 px-5 py-5">
          <CafecaTile className="size-8" />
          <div>
            <div className="text-[15px] font-semibold leading-tight">CAFECA</div>
            <div className="text-[11px] text-ink-3">管理後台</div>
          </div>
        </Link>
        <nav className="flex-1 space-y-4 overflow-y-auto px-3 pb-4" aria-label="管理後台">
          {groups.map((g) => (
            <div key={g.label || "home"}>
              {g.label && <div className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-ink-3">{g.label}</div>}
              {g.pages.map((p) => (
                <Link
                  key={p.href}
                  href={p.href}
                  aria-current={isActive(p) ? "page" : undefined}
                  className={cx("flex items-center gap-2.5 rounded-lg px-2 py-2 text-sm", isActive(p) ? "bg-brand-bg font-medium text-brand" : "text-ink-2 hover:bg-surface-2")}
                >
                  <NavIcon d={p.icon} />
                  {p.title}
                </Link>
              ))}
            </div>
          ))}
        </nav>
        <div className="space-y-2 border-t border-line px-4 py-3">
          <div className="truncate text-sm font-medium" data-testid="staff-me" title={me.who}>{me.name}</div>
          <div className="flex flex-wrap gap-1">{me.roles.map((r) => <Badge key={r}>{ROLE_LABEL[r] ?? r}</Badge>)}</div>
          <button className="text-xs text-ink-3 hover:text-danger" onClick={logout} data-testid="staff-logout">登出</button>
        </div>
      </aside>

      {/* Info: (20261208 - Luphia) 手機：上方列＋橫向選單 */}
      <div className="sticky top-0 z-30 border-b border-line bg-surface/90 backdrop-blur md:hidden">
        <div className="flex items-center justify-between px-4 py-2.5">
          <Link href="/admin" className="flex items-center gap-2">
            <CafecaTile className="size-7" />
            <span className="text-sm font-semibold">管理後台</span>
          </Link>
          <div className="flex items-center gap-3 text-xs">
            <span className="max-w-[40vw] truncate text-ink-2">{me.name}</span>
            <button className="text-ink-3 hover:text-danger" onClick={logout}>登出</button>
          </div>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-3 pb-2 [scrollbar-width:none]" aria-label="管理後台">
          {groups.flatMap((g) => g.pages).map((p) => (
            <Link
              key={p.href}
              href={p.href}
              className={cx("shrink-0 rounded-full px-3 py-1.5 text-[13px]", isActive(p) ? "bg-brand text-white" : "bg-surface-2 text-ink-2")}
            >
              {p.title}
            </Link>
          ))}
        </nav>
      </div>

      <main className="min-w-0 flex-1">{children}</main>
    </div>
  );
}

function NavIcon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" className="size-[18px] shrink-0" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  );
}
