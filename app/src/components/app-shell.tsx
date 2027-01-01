"use client";

import { useConfirm } from "./admin-ui";
import { PageSkeleton } from "./skeleton";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { DEPLOYMENT, NETWORK } from "@/lib/config";
import { useWallet } from "./wallet-provider";
import { useInbox } from "./inbox-provider";
import { NoticeBell } from "./notice-bell";
import { CafecaTile } from "./cafeca-logo";
import { LoginIcon } from "./login-icon";
import { VerifyWithoutAccount } from "./proof-actions";
import { TermsGate } from "./terms-gate";
import { ScanIcon } from "./icons";
import { Badge, Button, cx, Notice, errMsg, useToast } from "./ui";

/** Info: (20261207 - Luphia) match：哪些路徑屬於這個分頁（設定分頁涵蓋實名、裝置、卡片、公司） */
type Tab = { href: string; label: string; icon: string; match: string[] };
const LEFT: Tab[] = [
  { href: "/id", label: "我", icon: "M3 5h18v14H3zM7 10a2 2 0 104 0 2 2 0 10-4 0M5.5 16c.6-1.6 1.9-2.5 3.5-2.5s2.9.9 3.5 2.5M14 9h5M14 12h5", match: ["/id"] },
  { href: "/chat", label: "聊天", icon: "M4 5h16v11H8l-4 4z", match: ["/chat", "/private"] },
];
const RIGHT: Tab[] = [
  { href: "/tickets", label: "票券", icon: "M3 7h18v3a2 2 0 000 4v3H3v-3a2 2 0 000-4zM14 7v10", match: ["/tickets"] },
  { href: "/settings", label: "設定", icon: "M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 13a7.5 7.5 0 000-2l2-1.5-2-3.4-2.3.9a7.5 7.5 0 00-1.7-1L15 3.5h-4l-.4 2.5a7.5 7.5 0 00-1.7 1l-2.3-.9-2 3.4 2 1.5a7.5 7.5 0 000 2l-2 1.5 2 3.4 2.3-.9a7.5 7.5 0 001.7 1l.4 2.5h4l.4-2.5a7.5 7.5 0 001.7-1l2.3.9 2-3.4z", match: ["/settings", "/security", "/card", "/kyc", "/company", "/documents"] },
];
const isActive = (t: Tab, path: string | null) => !!path && t.match.some((m) => path === m || path.startsWith(m + "/"));

/** Info: (20260927 - Luphia) 登入後的 App 使用深紫夜色主題（html.app-dark），離開 App 內頁時移除 */
function useAppTheme() {
  useEffect(() => {
    document.documentElement.classList.add("app-dark");
    return () => document.documentElement.classList.remove("app-dark");
  }, []);
}

export function AppShell({
  children,
  title,
  requireSession = true,
  hideNav = false,
  hideHeader = false,
}: {
  children: ReactNode;
  title: string;
  requireSession?: boolean;
  /** Info: (20261210 - Luphia) 隱藏下方選單（例如進入聊天室時） */
  hideNav?: boolean;
  /** Info: (20261210 - Luphia) 隱藏上方標題列（聊天室改以自己的置頂列取代；需解鎖時仍顯示） */
  hideHeader?: boolean;
}) {
  const { wallet, hydrated, session, trial, chain, unlock, logout } = useWallet();
  const router = useRouter();
  const path = usePathname();
  const toast = useToast();
  const confirm = useConfirm();
  const { unread: roomUnread, agentUnread } = useInbox();
  // Info: (20261210 - Luphia) 「聊天」徽章：一般用戶的未讀＋智能代理的未讀
  const unread = roomUnread + agentUnread;
  useAppTheme();

  useEffect(() => {
    // Info: (20261211 - Luphia) 智能代理連結頁、授權頁與區塊鏈智能代理配對頁：登入後回到原畫面（配對頁的 code 另存在 sessionStorage）
    if (hydrated && !wallet) router.replace(path && /^\/(agent|oauth|borg\/pair|documents|private|company|security|settings\/(agents|borg))(\/|$)/.test(path) ? `/start?next=${encodeURIComponent(window.location.pathname + window.location.search)}` : "/start");
  }, [hydrated, wallet, router, path]);

  if (!hydrated || !wallet) {
    return (
      <PageSkeleton />
    );
  }

  const needUnlock = requireSession && !session;

  const signOut = async () => {
    if ((await confirm({
      title: "登出這台裝置？",
      body: "金鑰仍保留在裝置上，之後可以直接用 Passkey 登入。",
      confirmLabel: "登出",
    })) === false) return;
    await logout();
    router.replace("/start");
  };

  return (
    <div className="app-glow min-h-dvh">
    <div className="mx-auto flex min-h-dvh max-w-md flex-col">
      {(trial || !hideHeader || needUnlock) && (
      <header className="sticky top-0 z-40 flex items-center justify-between px-4 py-3 backdrop-blur-md">
        <div className="flex items-center gap-2">
          <CafecaTile className="size-8" />
          <div>
            <div className="text-[15px] font-semibold leading-tight">{title}</div>
            <div className="text-[11px] text-ink-3">{NETWORK.name}</div>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {trial ? <Badge tone="brand">試辦身分</Badge> : <>
            {chain.masterMode ? <Badge tone="brand">主金鑰模式</Badge> : <Badge>標準模式</Badge>}
            {chain.level >= 2 ? <Badge tone="ok">L2</Badge> : <Badge>L0</Badge>}
            <NoticeBell className="ml-1" />
          </>}
          <button
            onClick={signOut}
            aria-label="登出"
            title="登出此裝置"
            className="grid size-8 place-items-center rounded-lg text-ink-2 hover:bg-surface-2 hover:text-danger"
          >
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3M10 17l5-5-5-5M15 12H4" />
            </svg>
          </button>
        </div>
      </header>
      )}

      <main className={cx("flex-1 space-y-4 px-4", hideHeader && !needUnlock ? "pt-0" : "pt-4", hideNav ? "pb-4" : "pb-28")}>
        {!DEPLOYMENT.deployed && <Notice tone="warn">本站的錢包合約尚未就緒，簽章與轉帳暫停。請等站台完成設定後重新載入。</Notice>}
        {chain.recoveryPending && (
          <Notice tone="danger">
            身分有進行中的恢復請求。如果不是你本人發起，請到「設定 → 登入方式與裝置」立即取消。
          </Notice>
        )}
        {needUnlock ? (
          <div className="rise mt-10 flex flex-col items-center gap-4 text-center">
            <CafecaTile className="size-16" />
            <div>
              <div className="text-lg font-semibold">解鎖身分</div>
              <p className="mt-1 text-sm text-ink-2">用此裝置的 Passkey 簽署登入挑戰（ERC-1271）</p>
            </div>
            <Button
              onClick={async () => {
                try {
                  await unlock();
                } catch (e) {
                  toast(errMsg(e), "danger");
                }
              }}
            >
              <LoginIcon /> 以 Passkey 解鎖
            </Button>
            <VerifyWithoutAccount />
            <button className="text-sm text-ink-3 hover:text-brand" onClick={signOut}>
              不是你？登出並切換身分
            </button>
          </div>
        ) : trial && path !== "/id" ? (
          <Notice>此功能尚未開放給試辦身分。<Link className="font-semibold underline" href="/id">回到我的身分證</Link></Notice>
        ) : session ? (
          <TermsGate key={String(session)} w={wallet} trial={trial}>{children}</TermsGate>
        ) : (
          children
        )}
      </main>

      {!hideNav && !trial && (
      <nav className="fixed inset-x-0 bottom-0 z-40 mx-auto max-w-md">
        {/* Info: (20261208 - Luphia) 與上方標題列相同的毛玻璃；上緣以漸層遮罩讓捲到選單後方的內容逐漸模糊 */}
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-full h-8 backdrop-blur-md [mask-image:linear-gradient(to_top,black,transparent)]" />
        <div className="relative grid grid-cols-5 items-end pb-[env(safe-area-inset-bottom)] backdrop-blur-md">
          {LEFT.map((t) => (
            <NavTab key={t.href} tab={t} active={isActive(t, path)} badge={t.href === "/chat" ? unread : 0} />
          ))}
          <div className="flex justify-center">
            <Link
              href="/scan"
              aria-label="掃描 QR code"
              className={cx(
                "pill-gradient -mt-7 grid size-16 place-items-center rounded-full border-4 border-bg text-white transition active:scale-95",
                path?.startsWith("/scan") && "ring-2 ring-brand/60",
              )}
            >
              <ScanIcon className="size-8" />
            </Link>
          </div>
          {RIGHT.map((t) => (
            <NavTab key={t.href} tab={t} active={isActive(t, path)} badge={t.href === "/chat" ? unread : 0} />
          ))}
        </div>
      </nav>
      )}
    </div>
    </div>
  );
}

function NavTab({ tab, active, badge = 0 }: { tab: Tab; active: boolean; badge?: number }) {
  return (
    <Link
      href={tab.href}
      aria-label={badge ? `${tab.label}（${badge} 則未讀）` : undefined}
      className={cx("flex flex-col items-center gap-0.5 py-3 text-[11px]", active ? "text-brand" : "text-ink-3 hover:text-ink-2")}
    >
      <span className="relative">
        <svg viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth={active ? 2 : 1.6} strokeLinejoin="round" strokeLinecap="round" aria-hidden>
          <path d={tab.icon} />
        </svg>
        {badge > 0 && (
          <span className="absolute -right-2.5 -top-1.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-none text-white" data-testid="nav-unread">
            {badge > 99 ? "99+" : badge}
          </span>
        )}
      </span>
      {tab.label}
    </Link>
  );
}
