"use client";

import { ListSkeleton } from "@/components/skeleton";
import { CheckIcon } from "@/components/icons";
import Link from "next/link";
import { useEffect, useState } from "react";
import { KeyClass } from "@/lib/config";
import { identityMe } from "@/lib/client";
import { AppShell } from "@/components/app-shell";
import { CafecaMark } from "@/components/cafeca-logo";
import { FlipCard, Info } from "@/components/flip-card";
import { ProofActions } from "@/components/proof-actions";
import { useWallet } from "@/components/wallet-provider";
import { cx } from "@/components/ui";

/** Info: (20261229 - Luphia) 身分摘要與當面出示入口。分享代稱及地址需在聯絡人頁另行操作。 */
export default function IdPage() {
  return (
    <AppShell title="數位身分證">
      <IdBody />
    </AppShell>
  );
}

function IdBody() {
  const { wallet, chain, trial } = useWallet();
  const w = wallet!;
  const [flipped, setFlipped] = useState(false);
  const [keys, setKeys] = useState<{ devices: number; cards: number } | null>(null);

  // Info: (20261207 - Luphia) 裝置數量以資料庫的身分登記為準（不讀鏈，區塊鏈異常時也能顯示）
  useEffect(() => {
    identityMe()
      .then((me) => setKeys({ devices: me.keys.filter((k) => k.keyClass === KeyClass.DAILY).length, cards: me.keys.filter((k) => k.keyClass === KeyClass.MASTER).length }))
      .catch(() => undefined);
  }, [w.address, chain.masterMode]);

  const name = w.kycLeaves?.find((l) => l.field === "name")?.value;
  const checks = [
    { ok: chain.level >= 2, label: "實名驗證（證件＋臉部影像）", href: "/kyc" },
    { ok: !!chain.guardian, label: "平臺備援金鑰", href: "/kyc" },
    { ok: chain.masterMode || (keys?.cards ?? 0) > 0, label: "CAFECA 卡", href: "/card" },
    { ok: (keys?.devices ?? 0) >= 2, label: `裝置金鑰 ${keys ? keys.devices : "—"} 把（建議至少 2 台）`, href: "/security" },
  ];

  return (
    <>
      {trial && <p className="text-sm text-ink-2" data-testid="trial-identity">已用 Passkey 登入試辦身分。尚未取得實名資格，簽署、轉帳和機構登入均未開放。</p>}
      <div className="mx-auto aspect-[5/8] w-[82%]">
        <FlipCard flipped={flipped} onFlip={() => setFlipped(!flipped)} label="數位身分證"
          front={<IdFront name={name} level={chain.level} guardian={!!chain.guardian} card={chain.masterMode} createdAt={w.createdAt} />}
          back={<IdBack />}
        />
      </div>

      <ProofActions compact />
      {!trial && <>
      <p className="text-center text-sm text-ink-2">
        只想加好友？<Link href="/chat#share-contact" className="font-semibold text-brand">分享聯絡方式</Link>
      </p>

      <section className="rounded-3xl border border-line bg-surface p-4">
        <div className="mb-2 text-[15px] font-semibold">身分保護</div>
        {!chain.loaded ? (
          <ListSkeleton rows={4} label="載入身分保護狀態中" />
        ) : (
        <ul className="space-y-2">
          {checks.map((c) => (
            <li key={c.label}>
              <Link href={c.href} className="flex items-center gap-3 rounded-2xl bg-surface-2/60 p-3 hover:bg-surface-2">
                <span className={cx("grid size-8 shrink-0 place-items-center rounded-full text-sm font-bold", c.ok ? "bg-ok-bg text-ok" : "bg-surface text-ink-3")}>{c.ok ? <CheckIcon className="size-4" /> : "·"}</span>
                <span className="flex-1 text-sm">{c.label}</span>
                <span className="text-xs text-ink-3">{c.ok ? "已完成" : "設定 →"}</span>
              </Link>
            </li>
          ))}
        </ul>
        )}
      </section>
      </>}
    </>
  );
}

function IdFront({ name, level, guardian, card, createdAt }: { name?: string; level: number; guardian: boolean; card: boolean; createdAt: number }) {
  const characters = Array.from(name ?? "");
  const initial = characters.length > 1 ? characters[0].toUpperCase() : "";
  return (
    <div className="relative flex h-full flex-col overflow-hidden rounded-[28px] border border-white/10 bg-gradient-to-b from-[#40245f] via-[#2a1c4a] to-[#1b1432] p-5 text-white shadow-[0_24px_60px_-24px_rgba(239,93,168,0.6)]">
      <div className="pointer-events-none absolute -right-16 -top-16 size-56 rounded-full bg-[#ef5da8]/35 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-24 -left-16 size-56 rounded-full bg-[#f69a5a]/20 blur-3xl" />
      {/* Deprecated: (20261220 - Luphia) remove eslint-disable */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/id-whale.svg" alt="" aria-hidden className="pointer-events-none absolute inset-0 size-full object-cover" />
      <div className="relative flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <CafecaMark className="size-6" />
          <span className="text-[11px] font-semibold tracking-[0.22em]">CAFECA</span>
        </div>
        <span className="text-[10px] tracking-[0.2em] text-white/60">DIGITAL ID</span>
      </div>

      <div className="relative mt-6 flex flex-col items-center">
        <div className="rounded-full bg-gradient-to-br from-[#f69a5a] to-[#ef5da8] p-[3px]">
          <div className="grid size-24 place-items-center rounded-full bg-[#2a1c4a] text-4xl font-bold">{initial || <CafecaMark className="size-12" />}</div>
        </div>
        <div className="mt-4 text-center text-[22px] font-bold tracking-wide">{initial ? initial + "••" : "我的數位身分"}</div>
        <div className="text-sm text-white/70">帳戶摘要 · 不作為身分證明</div>
        <span className={cx("mt-3 rounded-full px-3 py-1 text-xs font-semibold", level >= 2 ? "bg-[#4fd8a2]/20 text-[#7ff0c1]" : "bg-white/10 text-white/70")}>
          {level >= 2 ? "L2 實名驗證" : "L0 未實名"}
        </span>
      </div>

      <dl className="relative mt-auto grid grid-cols-2 gap-x-3 gap-y-2.5 text-sm">
        <Info k="建立於" v={new Date(createdAt).toLocaleDateString("zh-TW")} />
        <Info k="平臺備援" v={guardian ? "已啟用" : "未啟用"} />
        <Info k="實體卡" v={card ? "已綁定" : "未持有"} />
        <Info k="聯絡方式" v="預設隱藏" />
      </dl>
      <div className="relative mt-4 text-center text-[11px] text-white/70">點一下卡片查看當面出示方式</div>
    </div>
  );
}

function IdBack() {
  return (
    <div className="relative isolate flex h-full flex-col items-center rounded-[28px] border border-white/10 bg-gradient-to-b from-[#2a1c4a] to-[#1b1432] p-5 text-white overflow-hidden">
      {/* Deprecated: (20261220 - Luphia) remove eslint-disable */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/id-whale-dive.svg" alt="" aria-hidden className="pointer-events-none absolute inset-0 -z-10 size-full object-cover" />
      <div className="flex w-full items-center justify-between">
        <CafecaMark className="size-6" />
        <span className="text-[10px] tracking-[0.2em] text-white/60">CAFECA</span>
      </div>
      <CafecaMark className="mt-auto size-14" />
      <div className="mt-5 text-lg font-semibold">出示一項證明</div>
      <p className="mt-3 text-center text-sm leading-6 text-white/80">按下方「出示證明」，讓對方用自己的裝置查驗。先核對用途與內容，再決定是否出示。</p>
      <p className="mt-auto text-center text-xs text-white/70">點一下卡片翻回正面</p>
    </div>
  );
}
