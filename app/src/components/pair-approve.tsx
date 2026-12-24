"use client";

import { useState } from "react";
import { encodeAbiParameters, keccak256 } from "viem";
import { addDeviceKey } from "@/lib/actions";
import { pairingCode, type PairLink } from "@/lib/deeplink";
import { rpIdHash } from "@/lib/webauthn";
import { useCardConfirm } from "./card-provider";
import { useWallet } from "./wallet-provider";
import { Button, Notice, TxLink, errMsg, useToast } from "./ui";

/**
 * Info: (20261207 - Luphia)
 * 既有裝置確認加入新裝置：顯示新裝置名稱，使用者從新裝置輸入 6 位確認碼後以本機金鑰同意加入（資料庫立即生效，鏈上帳戶接著同步），
 * 再把身分地址回填到配對 session，讓新裝置完成登入。
 */
export function PairApprove({ link, onDone, onCancel }: { link: PairLink; onDone?: () => void; onCancel?: () => void }) {
  const { wallet, refresh } = useWallet();
  const confirmOnCard = useCardConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [entered, setEntered] = useState("");
  const code = pairingCode(link.qx, link.qy, link.session).replace(" ", "");

  const approve = async () => {
    if (!wallet || entered !== code || busy) return;
    setBusy(true);
    try {
      // Info: (20260927 - Luphia) 新裝置與這台裝置在同一個 RP 網域註冊 passkey，rpIdHash 相同
      const rp = await rpIdHash();
      const keyId = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [link.qx, link.qy]));
      // Info: (20261207 - Luphia) 資料庫先生效（不需要區塊鏈），鏈上帳戶接著同步
      const res = await addDeviceKey(wallet, { keyId, qx: link.qx, qy: link.qy, rpIdHash: rp, label: link.name },
        { id: link.session, exp: link.exp }, confirmOnCard);
      toast(
        <span>
          已加入「{link.name}」，請在新裝置用 Passkey 登入
          {res.txHash ? <> <TxLink hash={res.txHash} /></> : res.chainError ? "（鏈上帳戶稍後在「安全」頁同步）" : ""}
        </span>,
        "ok",
      );
      setDone(true);
      await refresh();
      onDone?.();
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(false);
    }
  };

  if (done) return <Notice tone="ok">「{link.name}」已加入你的身分，與這台裝置同級。</Notice>;

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-line p-3">
        <div className="text-xs text-ink-3">要加入的裝置</div>
        <div className="text-base font-semibold">{link.name}</div>
        <label className="mt-3 block text-sm">輸入新裝置顯示的六位確認碼
          <input className="mt-2 w-full rounded-lg border border-line bg-surface p-2 text-center font-mono text-lg tracking-widest"
            value={entered} inputMode="numeric" autoComplete="off" data-testid="pair-code"
            onChange={e => setEntered(e.target.value.replace(/\D/g, "").slice(0, 6))} />
        </label>
        {entered.length === 6 && entered !== code && <Notice tone="danger">確認碼不符，請停止加入並重新配對。</Notice>}
        <p className="mt-2 text-xs text-ink-2">請只輸入你親手操作的新裝置上的確認碼。不要使用他人提供的連結或確認碼。</p>
      </div>
      <Notice tone="warn">加入後，這台新裝置和你現在的裝置同級：可以登入、簽署、也能新增或移除其他裝置。只加入你自己的裝置。</Notice>
      <div className="flex gap-2">
        {onCancel && <Button variant="secondary" className="flex-1" onClick={onCancel}>不要加入</Button>}
        <Button className="flex-1" onClick={approve} busy={busy} disabled={entered !== code}>核准加入裝置</Button>
      </div>
    </div>
  );
}
