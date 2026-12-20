"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { borgApprovePair, type PairView } from "@/lib/borg-client";
import { AiBadge } from "@/components/agent-ui";
import { AppShell } from "@/components/app-shell";
import { EmptyState } from "@/components/empty-state";
import { CardSkeleton } from "@/components/skeleton";
import { useWallet } from "@/components/wallet-provider";
import { Button, Notice, Panel, errMsg, useToast } from "@/components/ui";

/**
 * Info: (20261211 - Luphia)
 * 區塊鏈智能代理配對頁（方式 B：掃 drone 上的 QR code；Borg 配對規格第 2 版 §5.1）
 * QR 網址：/borg/pair#p=<pair>&c=<code>。# 之後的內容不會送到伺服器；
 * 未登入時先存到這個分頁的 sessionStorage，登入後回到這頁再送出（不放進登入網址）。
 */
const KEY = "cafeca.borg.pair";

function captureHash() {
  if (typeof window === "undefined") return;
  const h = new URLSearchParams(window.location.hash.slice(1));
  const p = h.get("p");
  const c = h.get("c");
  if (p && c && /^[A-Za-z0-9_-]{1,128}$/.test(p)) {
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ p, c }));
    } catch {
      /* Info: (20261211 - Luphia) 無法暫存時，登入後需要重新掃描 */
    }
    // Info: (20261211 - Luphia) 不讓 code 留在網址列與瀏覽紀錄
    window.history.replaceState(null, "", window.location.pathname);
  }
}

export default function PairPage() {
  // Info: (20261211 - Luphia) 在任何 effect（包括 AppShell 的登入轉址）之前保存 # 之後的配對資料
  useState(() => {
    captureHash();
    return null;
  });
  return (
    <AppShell title="加入區塊鏈智能代理" hideNav>
      <Body />
    </AppShell>
  );
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

function Body() {
  const { wallet } = useWallet();
  const w = wallet!;
  const toast = useToast();
  const [v, setV] = useState<PairView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"approve" | "decline" | null>(null);
  const [done, setDone] = useState<"approved" | "declined" | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    let saved: { p: string; c: string } | null = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    } catch {
      saved = null;
    }
    if (!saved) {
      setError("沒有配對資料。請用手機相機掃描區塊鏈智能代理畫面上的 QR code。");
      return;
    }
    try {
      setV(await api<PairView>("/api/borg/pair", { action: "open", pair: saved.p, code: saved.c }));
    } catch (e) {
      sessionStorage.removeItem(KEY);
      setError(errMsg(e));
    }
  }, []);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [load]);

  const approve = async () => {
    if (!v) return;
    setBusy("approve");
    try {
      await borgApprovePair(w, v);
      sessionStorage.removeItem(KEY);
      setDone("approved");
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(null);
    }
  };
  const decline = async () => {
    if (!v) return;
    setBusy("decline");
    try {
      await api("/api/borg/pair", { action: "decline", pair: v.pair });
      sessionStorage.removeItem(KEY);
      setDone("declined");
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(null);
    }
  };

  if (error) return <EmptyState art="error" title="無法配對" description={error} action={<Link href="/settings/borg"><Button size="sm" variant="secondary">前往區塊鏈智能代理設定</Button></Link>} />;
  if (done === "approved")
    return (
      <EmptyState
        art="done"
        title="已加入"
        description="區塊鏈智能代理收到後會自己完成鏈上登記，通常一分鐘內就會出現在你的區塊鏈智能代理清單並開始對話。"
        action={<Link href="/settings/borg"><Button size="sm">查看區塊鏈智能代理</Button></Link>}
      />
    );
  if (done === "declined") return <EmptyState art="done" title="已拒絕" description="這隻區塊鏈智能代理不會加入你的帳號。" />;
  if (!v) return <CardSkeleton count={1} lines={4} label="讀取配對中" />;

  const left = Math.max(0, Math.floor((v.expiresAt - now) / 1000));
  return (
    <div className="space-y-3">
      <Panel>
        <div className="flex items-center gap-1.5 text-sm text-ink-3">
          區塊鏈智能代理 <AiBadge />
        </div>
        <div className="mt-2 font-mono text-2xl font-semibold tracking-wide" data-testid="pair-drone">{short(v.drone)}</div>
        <div className="mt-0.5 break-all font-mono text-[11px] text-ink-3">{v.drone}</div>
        {v.label && (
          <div className="mt-2 text-sm">
            {v.label} <span className="text-xs text-ink-3">（由 drone 提供的名稱）</span>
          </div>
        )}
        <p className="mt-3 text-sm text-ink-2">請對照區塊鏈智能代理畫面上印的地址，確認是你自己啟動的那一隻，再同意加入。</p>
        <p className="mt-1 text-xs text-ink-3">{left > 0 ? `${Math.floor(left / 60)} 分 ${left % 60} 秒內有效` : "已逾時，請在 drone 重新產生 QR code"}</p>
      </Panel>

      {!v.l2 ? (
        <Notice tone="warn">
          成為區塊鏈智能代理的主人需先完成實名驗證（L2）。<Link href="/kyc" className="text-brand underline">前往實名驗證</Link>
        </Notice>
      ) : (
        <>
          {!v.owner && <Notice>你還沒有主人合約。同意時會以這台裝置的 Passkey 一併建立，手續費由 CAFECA 代付。</Notice>}
          <Button className="w-full" busy={busy === "approve"} disabled={!!busy || left <= 0} onClick={approve} testId="pair-approve">
            同意加入
          </Button>
        </>
      )}
      <Button className="w-full" variant="secondary" busy={busy === "decline"} disabled={!!busy} onClick={decline} testId="pair-decline">
        拒絕
      </Button>
      <p className="text-center text-xs text-ink-3">同意後，CAFECA 會為這隻區塊鏈智能代理簽發主人身分憑證；之後你可以在聊天與它對話、撥 nanite 給它。</p>
    </div>
  );
}
