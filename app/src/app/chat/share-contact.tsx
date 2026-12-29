"use client";

import Image from "next/image";
import { useState } from "react";
import type { Address } from "viem";
import { CafecaMark } from "@/components/cafeca-logo";
import { useQr } from "@/components/flip-card";
import { buildDeeplink } from "@/lib/deeplink";

type Contact = { address: Address; handle: string | null };

function ContactCode({ address, handle }: Contact) {
  const qr = useQr(buildDeeplink(handle ? { action: "id", handle } : { action: "id", address }));
  if (!qr) return <p role="status">正在產生聯絡碼…</p>;
  return <Image src={qr} unoptimized alt="聯絡 QR，僅供加好友" width={250} height={250} className="mx-auto rounded-xl bg-white p-3" data-testid="id-qr" />;
}

export function ShareContact({ address, handle }: Contact) {
  const [show, setShow] = useState(false);
  return <details id="share-contact" className="scroll-mt-24 rounded-2xl border border-line bg-surface p-4"
    onToggle={event => { if (!event.currentTarget.open) setShow(false); }}>
    <summary className="cursor-pointer font-semibold">分享聯絡方式</summary>
    <div className="mt-4 space-y-4 text-sm leading-6">
      <p>此碼只供加好友，無法查驗身分。對方能保存或轉傳{handle ? "你的代稱，並查到對應的身分地址" : "你的完整身分地址"}。</p>
      <p className="break-all rounded-xl bg-surface-2 p-3">{handle ? "@" + handle : address}</p>
      {show && <ContactCode key={handle ?? address} address={address} handle={handle} />}
      <button type="button" className="inline-flex items-center gap-2 font-semibold text-brand" onClick={() => setShow(!show)}>
        <CafecaMark className="size-5" />{show ? "隱藏聯絡碼" : "顯示聯絡碼"}
      </button>
    </div>
  </details>;
}
