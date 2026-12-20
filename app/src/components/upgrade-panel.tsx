"use client";

import { useCallback, useEffect, useState } from "react";
import { encodeFunctionData, type Hex } from "viem";
import { DEPLOYMENT } from "@/lib/config";
import { keyringValidatorAbi, recoveryValidatorAbi } from "@/lib/contracts/abis";
import { api } from "@/lib/client";
import { runOp } from "@/lib/actions";
import { forgetKeyring } from "@/lib/keyring";
import { cancelScheduleCall, installCalls, scheduleCall, sealCall, upgradeBadge, type UpgradeStatus } from "@/lib/upgrade";
import { execCall } from "@/lib/userop";
import { useCardConfirm } from "@/components/card-provider";
import { useWallet } from "@/components/wallet-provider";
import { Badge, Button, Notice, Panel, TxLink, errMsg, useToast } from "@/components/ui";
import { CardSkeleton } from "@/components/skeleton";

/**
 * Info: (20261211 - Luphia)
 * 安全性升級（ERC-7739）：第一代身分改用第二代 KeyringValidator。
 * 升級後，你在其他網站簽的內容都綁定這個身分，無法被挪到其他帳戶或其他用途；裝置也不能簽代幣授權（Permit）。
 */
export function UpgradePanel() {
  const { wallet, refresh } = useWallet();
  const confirmOnCard = useCardConfirm();
  const toast = useToast();
  const w = wallet!;
  const [st, setSt] = useState<UpgradeStatus | null>(null);
  const [failed, setFailed] = useState(false);
  /** Info: (20261211 - Luphia) 讀到狀態的時間（算剩幾小時用） */
  const [loadedAt, setLoadedAt] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    api<UpgradeStatus>("/api/identity/upgrade")
      .then((r) => {
        setSt(r);
        setLoadedAt(Date.now());
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  // Info: (20261211 - Luphia) 從設定頁的「安全性升級」進來（/security#upgrade）：載入後捲到這裡
  const loaded = !!st;
  useEffect(() => {
    if (loaded && window.location.hash === "#upgrade") document.getElementById("upgrade")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [loaded]);

  if (!DEPLOYMENT.keyring2) return null;
  if (failed && !st)
    return (
      <Panel title="安全性升級">
        <Notice tone="warn">暫時無法讀取升級狀態（區塊鏈可能忙碌中）。</Notice>
        <Button variant="secondary" className="mt-2 w-full" onClick={load}>
          重試
        </Button>
      </Panel>
    );
  if (!st) return <CardSkeleton count={1} lines={2} label="讀取升級狀態中" />;
  if (!st.available || st.stage === "native" || st.stage === "unavailable") return null;
  const finished = st.stage === "sealed" && !st.legacyCards.length && st.guardian !== "legacy";
  if (finished) return null;
  const badge = upgradeBadge(st);

  const step = async (id: string, fn: () => Promise<Hex | undefined | null | void>, ok: string) => {
    setBusy(id);
    try {
      const tx = await fn();
      forgetKeyring(w.address);
      toast(<span>{ok}{tx ? <> <TxLink hash={tx} /></> : null}</span>, "ok");
      load();
      refresh();
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(null);
    }
  };

  const schedule = () => step("s", async () => (await runOp(w, scheduleCall(st.tokens), confirmOnCard)).txHash, "已排入升級，72 小時後回到這裡完成安裝");
  const cancel = () => step("cs", async () => (await runOp(w, cancelScheduleCall(st.tokens), confirmOnCard)).txHash, "已取消升級排程");
  const install = () =>
    step(
      "i",
      async () => {
        const { instR, instK } = installCalls(st.tokens);
        if (!st.recoveryInstalled) await runOp(w, instR, confirmOnCard);
        return (await runOp(w, instK, confirmOnCard)).txHash;
      },
      "已安裝新的簽章模組",
    );
  const seal = () => step("x", async () => (await runOp(w, sealCall(st.legacyDevices), confirmOnCard)).txHash, "已停用舊的簽章模組");
  const removeCard = (kid: Hex) =>
    step(
      "c" + kid,
      async () => (await runOp(w, execCall(DEPLOYMENT.keyring, encodeFunctionData({ abi: keyringValidatorAbi, functionName: "removeKey", args: [kid] })), confirmOnCard)).txHash,
      "已從舊模組移除卡片",
    );
  const moveGuardian = () =>
    step(
      "g",
      async () => {
        const r = await api<{ revoked: Hex | null; install: { address: Hex; authoritySig: Hex } | null }>("/api/identity/upgrade", { action: "guardian" });
        if (!r.install) return r.revoked;
        const call = execCall(DEPLOYMENT.recovery2!, encodeFunctionData({ abi: recoveryValidatorAbi, functionName: "setGuardian", args: [r.install.address, r.install.authoritySig] }));
        return (await runOp(w, call, confirmOnCard)).txHash;
      },
      "平臺備援金鑰已移到新模組",
    );

  return (
    <Panel title={<span id="upgrade">安全性升級</span>} action={badge && <Badge tone={badge.tone}>{badge.label}</Badge>}>
      <p className="text-sm text-ink-2">
        升級後，你在其他網站簽署的內容會綁定這個身分，無法被挪到其他帳戶或其他用途；裝置也不能再簽代幣授權（Permit），需要時改用實體卡。身分地址、金鑰與額度都不會改變。
      </p>
      {st.stage === "scheduled" && st.readyAt && (
        <div className="mt-3" data-testid="upgrade-scheduled">
          <Notice tone="brand">
            已排入升級。{new Date(st.readyAt).toLocaleString("zh-TW", { month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" })}
            之後（約 {Math.max(1, Math.ceil((st.readyAt - loadedAt) / 3_600_000))} 小時後）回到這裡按「完成安裝」。
          </Notice>
        </div>
      )}
      {st.stage === "ready" && (
        <div className="mt-3">
          <Notice tone="ok">72 小時已到，可以完成安裝了。</Notice>
        </div>
      )}
      <ol className="mt-3 space-y-3 text-sm">
        <Step n={1} title={st.stage === "none" ? "排程安裝新的簽章模組" : "已排程安裝新的簽章模組"} done={st.stage !== "none"}>
          為了安全，安裝新模組要等 72 小時；這段期間在任何一台裝置的這一頁都看得到，不是你操作的話可以取消。
          {st.undeployed && st.stage === "none" && <p className="mt-1 text-xs text-ink-3">你的錢包合約還沒上鏈，開始升級時會一併上鏈；身分地址不變。</p>}
          {st.stage === "none" && (
            <Button className="mt-2 w-full" busy={busy === "s"} disabled={!!busy} onClick={schedule}>
              開始升級
            </Button>
          )}
          {(st.stage === "scheduled" || st.stage === "ready") && (
            <Button variant="ghost" size="sm" className="mt-1" busy={busy === "cs"} disabled={!!busy} onClick={cancel}>
              不是我操作的，取消升級
            </Button>
          )}
        </Step>
        <Step n={2} title="完成安裝" done={st.stage === "installed" || st.stage === "sealed"}>
          {st.stage === "ready" && (
            <Button className="mt-2 w-full" busy={busy === "i"} disabled={!!busy} onClick={install}>
              完成安裝
            </Button>
          )}
        </Step>
        <Step n={3} title="停用舊的簽章模組" done={st.stage === "sealed"}>
          舊模組無法移除，所以改成只留一把沒有人持有的金鑰，讓它再也不能簽署。
          {st.stage === "installed" && (
            <Button className="mt-2 w-full" busy={busy === "x"} disabled={!!busy} onClick={seal}>
              停用舊模組
            </Button>
          )}
        </Step>
        {st.stage === "sealed" && st.legacyCards.length > 0 && (
          <Step n={4} title="從舊模組移除實體卡" done={false}>
            實體卡在舊模組裡只能由卡片自己移除，請用卡片確認。
            {st.legacyCards.map((kid) => (
              <Button key={kid} variant="secondary" className="mt-2 w-full" busy={busy === "c" + kid} disabled={!!busy} onClick={() => removeCard(kid)}>
                以實體卡移除 {kid.slice(0, 10)}…
              </Button>
            ))}
          </Step>
        )}
        {st.stage === "sealed" && st.guardian === "legacy" && (
          <Step n={st.legacyCards.length ? 5 : 4} title="移動平臺備援金鑰" done={false}>
            把平臺備援金鑰從舊模組移到新模組，裝置全部遺失時仍能以實名驗證恢復。
            <Button className="mt-2 w-full" busy={busy === "g"} disabled={!!busy} onClick={moveGuardian}>
              移動備援金鑰
            </Button>
          </Step>
        )}
      </ol>
      {st.stage === "installed" && <Notice tone="warn">新模組已安裝，請盡快停用舊模組；完成前只能進行這一步。</Notice>}
    </Panel>
  );
}

function Step({ n, title, done, children }: { n: number; title: string; done: boolean; children?: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-semibold ${done ? "bg-ok-bg text-ok" : "bg-surface-2 text-ink-2"}`}>{done ? "✓" : n}</span>
      <div className="min-w-0 flex-1">
        <div className="font-medium">{title}</div>
        {children && <div className="mt-0.5 text-xs text-ink-3">{children}</div>}
      </div>
    </li>
  );
}
