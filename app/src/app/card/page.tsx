"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { encodeFunctionData, type Hex } from "viem";
import { KeyClass } from "@/lib/config";
import { keyringValidatorAbi } from "@/lib/contracts/abis";
import { api, publicClient } from "@/lib/client";
import { createCard, getCard, type CardInfo } from "@/lib/card-sim";
import { runOp } from "@/lib/actions";
import { execCall } from "@/lib/userop";
import { AppShell } from "@/components/app-shell";
import { CardBack, CardFront } from "@/components/cafeca-card";
import { useCardConfirm } from "@/components/card-provider";
import { useWallet } from "@/components/wallet-provider";
import { Badge, Button, Notice, Panel, TxLink, errMsg, useToast } from "@/components/ui";
import { keyringOf } from "@/lib/keyring";

export default function CardPage() {
  return (
    <AppShell title="CAFECA 卡">
      <CardBody />
    </AppShell>
  );
}

type Order = { id: string; used: boolean; issuedFor?: string; paidAt: number };

function CardBody() {
  const { wallet, chain, refresh } = useWallet();
  const confirmOnCard = useCardConfirm();
  const toast = useToast();
  const [card, setCard] = useState<CardInfo | null>(null);
  const [bound, setBound] = useState(false);
  const [boundCards, setBoundCards] = useState<Hex[]>([]);
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const w = wallet!;

  const load = useCallback(async () => {
    const c = await getCard();
    setCard(c?.info ?? null);
    const kr = await keyringOf(w.address);
    const ids = await publicClient.readContract({ address: kr, abi: keyringValidatorAbi, functionName: "keysOf", args: [w.address] });
    const cards: Hex[] = [];
    for (const id of ids) {
      const k = await publicClient.readContract({ address: kr, abi: keyringValidatorAbi, functionName: "getKey", args: [w.address, id] });
      if (k.keyClass === KeyClass.MASTER) cards.push(id);
    }
    setBoundCards(cards);
    setBound(!!c && cards.includes(c.info.keyId));
    setOrders((await api<{ orders: Order[] }>("/api/card/order").catch(() => null))?.orders ?? null);
  }, [w.address]);

  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load, chain.masterMode, chain.level]);

  const holderName = w.kycLeaves?.find((l) => l.field === "name")?.value ?? "CAFECA MEMBER";
  const pendingOrder = orders?.find((o) => !o.used);

  const wrap = async (id: string, fn: () => Promise<void>) => {
    setBusy(id);
    try {
      await fn();
      await load();
      await refresh();
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(null);
    }
  };

  /** Info: (20261207 - Luphia) 申請：費用之後以 Apple Pay、Google Pay、LINE Pay 支付（尚未開放）；發卡方確認本人（L2 實名）後製卡寄送 */
  const apply = () =>
    wrap("apply", async () => {
      await api("/api/card/order", {});
      toast("已送出申請，卡片製作中", "ok");
    });

  /** Info: (20261207 - Luphia) 卡片送達：發卡方確認已 KYC＋有申請後簽署卡片證明，再由你送出綁定（補發時同時汰換舊卡） */
  const issueAndBind = () =>
    wrap("card", async () => {
      const replacesKeyId = replacing ? boundCards[0] : undefined;
      // Info: (20260927 - Luphia) 補發：此瀏覽器的模擬器換成一張新卡
      const info = !replacing && card && !boundCards.includes(card.keyId) ? card : await createCard(holderName.toUpperCase());
      setCard(info);
      const att = await api<{ serialHash: Hex; replacesKeyId: Hex; issuerSig: Hex }>("/api/issuer/card", {
        qx: info.qx,
        qy: info.qy,
        rpIdHash: info.rpIdHash,
        replacesKeyId,
      });
      const callData = execCall(
        await keyringOf(w.address),
        encodeFunctionData({
          abi: keyringValidatorAbi,
          functionName: "addMasterKey",
          args: [info.qx, info.qy, info.rpIdHash, att.serialHash, att.replacesKeyId, att.issuerSig],
        }),
      );
      const res = await runOp(w, callData, confirmOnCard);
      toast(<span>{replacing ? "新卡已綁定，舊卡已註銷" : "卡片已綁定，進入主金鑰模式"} <TxLink hash={res.txHash} /></span>, "ok");
      setReplacing(false);
    });

  const status = bound ? (
    <Badge tone="ok">已綁定 · 實體金鑰</Badge>
  ) : boundCards.length > 0 ? (
    <Badge tone="brand">已綁定（卡片不在此裝置）</Badge>
  ) : (
    <Badge>未持有</Badge>
  );

  return (
    <>
      <div className="grid grid-cols-1 gap-3">
        <CardFront />
        {card && <CardBack holder={card.holder} cardNo={card.cardNo} />}
      </div>

      <Notice tone="warn">
        目前以瀏覽器內的「卡片模擬器」代替實體卡：金鑰是不可匯出的 P-256，簽章格式與 CTXD 協定和實體卡相同。
      </Notice>

      {chain.level < 2 ? (
        <Panel title="申請 CAFECA 實體卡" action={<Badge>需先實名</Badge>}>
          <p className="mb-3 text-sm text-ink-2">
            實體卡是一把等級較高、不能被其他金鑰移除的硬體金鑰，只提供給完成實名驗證（證件＋臉部影像）的身分。
          </p>
          <Link href="/kyc" className="block"><Button className="w-full">先完成實名驗證</Button></Link>
        </Panel>
      ) : (
        <Panel title="CAFECA 實體卡" action={status}>
          {bound && !replacing ? (
            <p className="text-sm text-ink-2">
              新增或移除裝置、取消升級恢復等高風險操作，都需要這張卡在螢幕上確認。你的裝置金鑰無法移除這張卡；手機遺失時，用卡片可以立即把新裝置加回身分。
            </p>
          ) : boundCards.length > 0 && !replacing ? (
            <>
              <p className="mb-3 text-sm text-ink-2">這個身分已綁定實體卡，但卡片（模擬器）不在此瀏覽器。實體卡以 NFC 感應即可使用。</p>
              <Button variant="secondary" className="w-full" onClick={() => setReplacing(true)}>卡片遺失？掛失補發</Button>
            </>
          ) : (
            <div className="space-y-3">
              {replacing && (
                <Notice tone="warn">掛失補發：新卡綁定時，舊卡會同時被註銷。這是唯一不需要舊卡本身就能移除卡片的方式，因此需要重新申請並由發卡方確認本人。</Notice>
              )}
              <ul className="space-y-1 text-sm text-ink-2">
                <li>・電子紙螢幕：簽署前顯示真正要簽的內容（所見即所簽）</li>
                <li>・指紋感應：私鑰不離開卡片晶片</li>
                <li>・NFC 感應登入與恢復身分</li>
              </ul>
              {!pendingOrder ? (
                <Button className="w-full" onClick={apply} busy={busy === "apply"} disabled={!orders}>
                  {replacing ? "申請補發" : "申請實體卡"}
                </Button>
              ) : (
                <>
                  <Notice tone="ok">申請已受理，卡片已寄達（模擬）。請把卡片靠近手機完成綁定。</Notice>
                  <Button className="w-full" onClick={issueAndBind} busy={busy === "card"}>
                    {replacing ? "綁定新卡並註銷舊卡" : "綁定這張卡"}
                  </Button>
                </>
              )}
              {replacing && <Button variant="ghost" className="w-full" onClick={() => setReplacing(false)}>取消</Button>}
            </div>
          )}
        </Panel>
      )}
    </>
  );
}
