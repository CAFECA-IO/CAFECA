"use client";

import { EmptyState } from "@/components/empty-state";
import { CardSkeleton } from "@/components/skeleton";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Address, Hex } from "viem";
import { api } from "@/lib/client";
import { buildDeeplink } from "@/lib/deeplink";
import { AppShell } from "@/components/app-shell";
import { CafecaMark } from "@/components/cafeca-logo";
import { FlipCard, Info, useQr } from "@/components/flip-card";
import { useWallet } from "@/components/wallet-provider";
import { Button, cx, errMsg, short, useToast } from "@/components/ui";

type Ticket = {
  id: string;
  kind: "event" | "transit" | "coupon";
  title: string;
  subtitle: string;
  venue: string;
  startsAt: number;
  seat?: string;
  sig: Hex;
};

/** Info: (20261207 - Luphia) 票券：由發行方簽章、以數位身分持有；左右滑動切換，點一下出示入場 QR */
export default function TicketsPage() {
  return (
    <AppShell title="票券">
      <TicketsBody />
    </AppShell>
  );
}

function TicketsBody() {
  const { wallet, handle } = useWallet();
  const toast = useToast();
  const w = wallet!;
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [idx, setIdx] = useState(0);
  const [flipped, setFlipped] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const rail = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const r = await api<{ tickets: Ticket[] }>("/api/tickets");
    setTickets(r.tickets);
  }, []);

  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load().catch(() => setTickets([]));
  }, [load]);

  const flip = (key: string) => setFlipped((f) => ({ ...f, [key]: !f[key] }));

  const addDemo = async () => {
    setBusy(true);
    try {
      await api("/api/tickets/demo", {});
      await load();
      toast("已加入示範票券", "ok");
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(false);
    }
  };

  if (!tickets) return <CardSkeleton count={1} lines={4} label="載入票券中" />;

  if (tickets.length === 0) {
    return (
      <EmptyState
        className="rounded-[28px] border-2 border-dashed border-line px-6"
        art="ticket"
        title="還沒有票券"
        description="活動門票、交通票券取得後會出現在這裡，出示 QR 即可入場。"
        action={<Button variant="secondary" size="sm" onClick={addDemo} busy={busy}>加入示範票券</Button>}
      />
    );
  }

  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const card = el.firstElementChild as HTMLElement | null;
    const step = card ? card.offsetWidth + 16 : el.clientWidth;
    const i = Math.round(el.scrollLeft / step);
    if (i !== idx && i >= 0 && i < tickets.length) setIdx(i);
  };
  const go = (i: number) => {
    const el = rail.current;
    const card = el?.firstElementChild as HTMLElement | null;
    if (el && card) el.scrollTo({ left: i * (card.offsetWidth + 16), behavior: "smooth" });
  };
  const current = tickets[Math.min(idx, tickets.length - 1)];

  return (
    <>
      <div ref={rail} onScroll={onScroll} className="no-scrollbar -mx-4 flex snap-x snap-mandatory gap-4 overflow-x-auto px-[11%] pb-2 pt-1" aria-label="票券">
        {tickets.map((t) => (
          <Slide key={t.id}>
            <FlipCard flipped={!!flipped[t.id]} onFlip={() => flip(t.id)} label={t.title}
              front={<TicketFront t={t} holder={handle ? `@${handle}` : short(w.address)} />}
              back={<TicketBack t={t} holder={w.address} />}
            />
          </Slide>
        ))}
      </div>

      {tickets.length > 1 && (
        <div className="flex justify-center gap-1.5">
          {tickets.map((t, i) => (
            <button key={t.id} aria-label={`第 ${i + 1} 張`} onClick={() => go(i)} className={cx("h-1.5 rounded-full transition-all", i === idx ? "w-6 bg-brand" : "w-1.5 bg-ink-3/50")} />
          ))}
        </div>
      )}

      <Button className="w-full" onClick={() => flip(current.id)}>
        {flipped[current.id] ? "翻回正面" : "出示票券 QR code"}
      </Button>
      <button className="w-full text-center text-xs text-ink-3 hover:text-brand" onClick={addDemo} disabled={busy}>加入示範票券</button>
    </>
  );
}

function Slide({ children }: { children: ReactNode }) {
  return <div className="aspect-[5/8] w-[78%] shrink-0 snap-center">{children}</div>;
}

const TICKET_STYLE: Record<Ticket["kind"], { label: string; cls: string }> = {
  event: { label: "活動票券", cls: "from-[#f7709f] via-[#d9489b] to-[#7b3fb3]" },
  transit: { label: "交通票券", cls: "from-[#f69a5a] via-[#e0608a] to-[#8e3fa0]" },
  coupon: { label: "優惠券", cls: "from-[#4fd8a2] via-[#3aa0c8] to-[#5b4bd1]" },
};

function TicketFront({ t, holder }: { t: Ticket; holder: string }) {
  const st = TICKET_STYLE[t.kind];
  const d = new Date(t.startsAt);
  return (
    <div className={cx("relative flex h-full flex-col overflow-hidden rounded-[28px] bg-gradient-to-br p-5 text-white shadow-[0_24px_60px_-24px_rgba(239,93,168,0.6)]", st.cls)}>
      <div className="pointer-events-none absolute -right-12 -top-10 size-44 rounded-full bg-white/15" />
      <div className="relative flex items-center justify-between">
        <span className="rounded-full bg-white/20 px-2.5 py-0.5 text-[11px] font-semibold">{st.label}</span>
        <CafecaMark className="size-5 opacity-90" />
      </div>
      <div className="relative mt-6 text-[26px] font-bold leading-tight">{t.title}</div>
      <div className="relative mt-1 text-sm text-white/80">{t.subtitle}</div>

      <div className="relative mt-6 grid grid-cols-2 gap-3 text-sm">
        <Info k="日期" v={d.toLocaleDateString("zh-TW", { month: "long", day: "numeric", weekday: "short" })} light />
        <Info k="時間" v={d.toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" })} light />
        <div className="col-span-2">
          <Info k="地點" v={t.venue} light />
        </div>
        {t.seat && (
          <div className="col-span-2">
            <Info k="座位" v={t.seat} light />
          </div>
        )}
      </div>

      <div className="relative -mx-5 mt-auto flex items-center">
        <span className="size-5 -translate-x-2.5 rounded-full bg-bg" />
        <div className="ticket-perf flex-1" />
        <span className="size-5 translate-x-2.5 rounded-full bg-bg" />
      </div>
      <div className="relative mt-3 flex items-end justify-between text-xs">
        <div>
          <div className="text-white/60">持有人</div>
          <div className="font-semibold">{holder}</div>
        </div>
        <div className="text-right text-white/70">點一下出示 QR</div>
      </div>
    </div>
  );
}

function TicketBack({ t, holder }: { t: Ticket; holder: Address }) {
  const qr = useQr(buildDeeplink({ action: "ticket", id: t.id, holder, sig: t.sig }));
  return (
    <div className="flex h-full flex-col items-center rounded-[28px] border border-line bg-surface p-5">
      <div className="text-xs text-ink-3">{TICKET_STYLE[t.kind].label}</div>
      <div className="mt-1 text-center text-lg font-semibold">{t.title}</div>
      {t.seat && <div className="text-sm text-ink-2">{t.seat}</div>}
      {qr && (
        // Deprecated: (20261220 - Luphia) remove eslint-disable
        // eslint-disable-next-line @next/next/no-img-element
        <img src={qr} alt="票券 QR code" className="mt-5 w-[82%] rounded-2xl bg-white p-2.5" data-testid="ticket-qr" />
      )}
      <div className="mt-3 font-mono text-sm tracking-[0.2em] text-ink-2">{t.id.toUpperCase().replace(/(.{4})/g, "$1 ").trim()}</div>
      <p className="mt-auto text-center text-[11px] leading-relaxed text-ink-3">驗票人員掃描後，會確認發行方簽章與持有人是你本人的身分。</p>
    </div>
  );
}
