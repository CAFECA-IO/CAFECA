"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { encodeFunctionData, type Hex } from "viem";
import { Action, KeyClass } from "@/lib/config";
import { keyringValidatorAbi, recoveryValidatorAbi } from "@/lib/contracts/abis";
import { identityMe, publicClient, saveWallet } from "@/lib/client";
import { addDeviceKey, loadSchedules, removeDeviceKey, removeSchedule, runOp, scheduledReadyAt, syncAddKey, syncRemoveKey, type LocalSchedule } from "@/lib/actions";
import { getCard } from "@/lib/card-sim";
import { execCall } from "@/lib/userop";
import { registerPasskey } from "@/lib/webauthn";
import { parseDeeplink, type PairLink } from "@/lib/deeplink";
import { beginEnrollment } from "@/lib/device-enrollment";
import { useConfirm } from "@/components/admin-ui";
import { PairApprove } from "@/components/pair-approve";
import { SignInHistory } from "@/components/signin-history";
import { ProtectionPanel } from "@/components/protection-panel";
import { IdentityPermissions } from "@/components/identity-permissions";
import { DisclosurePanel } from "@/components/disclosure-panel";
import { TermsSummary } from "@/components/terms-gate";
import { UpgradePanel } from "@/components/upgrade-panel";
import { QrScanner } from "@/components/qr-scanner";
import { PasskeyIcon, ScanIcon } from "@/components/icons";
import { AppShell } from "@/components/app-shell";
import { useCardConfirm } from "@/components/card-provider";
import { useWallet } from "@/components/wallet-provider";
import { Badge, Button, inputCls, Notice, Panel, TxLink, errMsg, short, useToast } from "@/components/ui";
import { keyringOf, recoveryFor } from "@/lib/keyring";

/** Info: (20261207 - Luphia) addedAt：毫秒。onChain＝鏈上帳戶上已有；inDb＝資料庫的身分金鑰（為準） */
type KeyRow = { keyId: Hex; keyClass: number; addedAt: number; label: string; qx?: Hex; qy?: Hex; rpIdHash?: Hex; onChain: boolean; inDb: boolean };

export default function SecurityPage() {
  return (
    <AppShell title="安全">
      <SecurityBody />
    </AppShell>
  );
}

function SecurityBody() {
  const { wallet, chain, refresh, logout: signOut } = useWallet();
  const confirmOnCard = useCardConfirm();
  const confirm = useConfirm();
  const toast = useToast();
  const router = useRouter();
  const w = wallet!;
  const [keys, setKeys] = useState<KeyRow[]>([]);
  const [pendingRemoval, setPendingRemoval] = useState<{ keyId: Hex; label: string }[]>([]);
  const [chainDown, setChainDown] = useState(false);
  const [schedules, setSchedules] = useState<(LocalSchedule & { live: number })[]>([]);
  const [recovery, setRecovery] = useState<{ readyAt: number; escalated: boolean } | null>(null);
  const [pairText, setPairText] = useState("");
  const [pairLink, setPairLink] = useState<PairLink | null>(null);
  const [scanning, setScanning] = useState(false);
  const [label, setLabel] = useState("我的筆電");
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(0);

  const load = useCallback(async () => {
    setNow(Math.floor(Date.now() / 1000));
    const card = await getCard();
    const labelOf = (keyId: Hex, keyClass: number, saved?: string | null) => {
      const local = w.passkeys.find((p) => p.keyId.toLowerCase() === keyId.toLowerCase());
      if (local) return `${local.label}（此裝置）`;
      if (card?.info.keyId === keyId) return "CAFECA 實體卡（此瀏覽器的模擬器）";
      return saved || (keyClass === KeyClass.MASTER ? "CAFECA 實體卡" : "其他裝置");
    };
    // Info: (20261207 - Luphia) 資料庫為準（區塊鏈異常時仍可顯示與管理裝置）
    const me = await identityMe().catch(() => null);
    const rows: KeyRow[] = [];
    if (me?.registered) {
      for (const k of me.keys) {
        rows.push({ keyId: k.keyId, keyClass: k.keyClass, addedAt: k.addedAt, label: labelOf(k.keyId, k.keyClass, k.label), qx: k.qx, qy: k.qy, rpIdHash: k.rpIdHash, onChain: k.onChain, inDb: true });
      }
      setPendingRemoval(me.pendingRemoval.map((k) => ({ keyId: k.keyId, label: labelOf(k.keyId, k.keyClass, k.label) })));
    }
    let down = false;
    try {
      // Info: (20261207 - Luphia) 鏈上補充：資料庫尚未登記的身分、或還沒同步進資料庫的金鑰
      const kr = await keyringOf(w.address);
      const ids = await publicClient.readContract({ address: kr, abi: keyringValidatorAbi, functionName: "keysOf", args: [w.address] });
      if (me) setPendingRemoval(me.pendingRemoval.filter(k => ids.some(id => id.toLowerCase() === k.keyId.toLowerCase()))
        .map(k => ({ keyId: k.keyId, label: labelOf(k.keyId, k.keyClass, k.label) })));
      for (const id of ids) {
        const cur = rows.find((r) => r.keyId.toLowerCase() === id.toLowerCase());
        if (cur) {
          cur.onChain = true;
          continue;
        }
        if (me?.registered && me.pendingRemoval.some((p) => p.keyId.toLowerCase() === id.toLowerCase())) continue;
        const k = await publicClient.readContract({ address: kr, abi: keyringValidatorAbi, functionName: "getKey", args: [w.address, id] });
        if (k.keyClass === KeyClass.NONE) continue;
        rows.push({ keyId: id, keyClass: k.keyClass, addedAt: Number(k.addedAt) * 1000, label: labelOf(id, k.keyClass), onChain: true, inDb: false });
      }
    } catch (e) {
      down = true;
      console.warn("讀取鏈上帳戶失敗", e);
    }
    setKeys(rows);
    setChainDown(down);
    if (down) return;

    const local = loadSchedules(w.address);
    const live = await Promise.all(local.map(async (s) => ({ ...s, live: await scheduledReadyAt(w.address, s.hash) })));
    setSchedules(live.filter((s) => s.live > 0));

    const [active, escalated, readyAt] = await publicClient.readContract({ address: recoveryFor(await keyringOf(w.address)), abi: recoveryValidatorAbi, functionName: "pending", args: [w.address] });
    setRecovery(active ? { readyAt: Number(readyAt), escalated } : null);
  }, [w]);

  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load().catch((e) => console.warn(e));
  }, [load, chain.masterMode, chain.recoveryPending]);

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

  /** Info: (20260927 - Luphia) 在這台瀏覽器再建立一把 passkey（例如另一個瀏覽器設定檔、或不同步的安全金鑰） */
  const addPasskey = () =>
    wrap("add", async () => {
      const pk = await registerPasskey("CAFECA", label.trim() || "新裝置", undefined, "required");
      const pair = await beginEnrollment(pk);
      const res = await addDeviceKey(w, pk, pair, confirmOnCard);
      saveWallet({ ...w, passkeys: [...w.passkeys, pk] });
      toast(<span>已新增 Passkey{res.txHash ? <> <TxLink hash={res.txHash} /></> : res.chainError ? "（鏈上帳戶稍後同步）" : ""}</span>, "ok");
    });

  /** Info: (20260927 - Luphia) 共管：掃描新裝置的配對 QR（或貼上配對連結）→ 比對確認碼 → 加入（所有裝置金鑰同級） */
  const openPairLink = (text: string) => {
    try {
      const l = parseDeeplink(text, window.location.origin);
      if (l.action !== "pair") throw new Error("這不是裝置配對的 QR code");
      setScanning(false);
      setPairLink(l);
    } catch (e) {
      setScanning(false);
      toast(errMsg(e), "danger");
    }
  };
  // Deprecated: (20261220 - Luphia) remove eslint-disable
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const onScan = useCallback((text: string) => openPairLink(text), []);

  const removeKey = (k: KeyRow) =>
    wrap("rm" + k.keyId, async () => {
      if (await confirm({ title: "移除裝置憑證？", body: k.label + " · " + short(k.keyId, 8) +
        "。這把憑證在本站的登入會失效，私人通訊若在此裝置也會清除，個人 AI 連結與未完委任會停止。鏈上結果須另外確認。若裝置遺失，請改用掛失。",
        confirmLabel: "移除這把憑證", tone: "danger" }) === false) return;
      const res = await removeDeviceKey(w, k, confirmOnCard);
      toast(<span>已移除 {k.label}{res.txHash ? <> <TxLink hash={res.txHash} /></> : res.chainError ? "（鏈上帳戶稍後同步）" : ""}</span>, "ok");
    });

  /** Info: (20261207 - Luphia) 資料庫已生效、鏈上帳戶尚未同步的變更：由使用者簽署補送 */
  const syncAdd = (k: KeyRow) =>
    wrap("sa" + k.keyId, async () => {
      if (!k.qx || !k.qy || !k.rpIdHash) throw new Error("缺少公鑰資料");
      const tx = await syncAddKey(w, { keyId: k.keyId, qx: k.qx, qy: k.qy, rpIdHash: k.rpIdHash }, confirmOnCard);
      toast(<span>已同步到鏈上帳戶{tx && <> <TxLink hash={tx} /></>}</span>, "ok");
    });
  const syncRemove = (keyId: Hex) =>
    wrap("sr" + keyId, async () => {
      const tx = await syncRemoveKey(w, keyId, confirmOnCard);
      toast(<span>已從鏈上帳戶移除{tx && <> <TxLink hash={tx} /></>}</span>, "ok");
    });

  const execSchedule = (s: LocalSchedule) =>
    wrap("x" + s.hash, async () => {
      const call = execCall(await keyringOf(w.address), encodeFunctionData({ abi: keyringValidatorAbi, functionName: "executeScheduled", args: [s.action, s.payload] }));
      const res = await runOp(w, call, confirmOnCard);
      removeSchedule(s.hash);
      toast(<span>已執行 <TxLink hash={res.txHash} /></span>, "ok");
    });

  const cancelSchedule = (s: LocalSchedule) =>
    wrap("c" + s.hash, async () => {
      const call = execCall(await keyringOf(w.address), encodeFunctionData({ abi: keyringValidatorAbi, functionName: "cancel", args: [s.hash] }));
      const res = await runOp(w, call, confirmOnCard);
      removeSchedule(s.hash);
      toast(<span>已取消 <TxLink hash={res.txHash} /></span>, "ok");
    });

  const cancelRecovery = () =>
    wrap("cr", async () => {
      const call = execCall(recoveryFor(await keyringOf(w.address)), encodeFunctionData({ abi: recoveryValidatorAbi, functionName: "cancelRecovery", args: [] }));
      const res = await runOp(w, call, confirmOnCard);
      toast(<span>已取消恢復請求 <TxLink hash={res.txHash} /></span>, "ok");
    });

  const logout = async () => {
    await signOut();
    router.replace("/start");
  };

  return (
    <>
      <Panel title="身分">
        <dl className="space-y-1.5 text-sm">
          <Row k="身分根" v="FIDO2 裝置金鑰（無第三方登入）" />
          <Row k="平臺備援" v={chain.guardian ? <Badge tone="brand">已啟用</Badge> : <Badge>未啟用</Badge>} />
          <Row k="身分地址" v={<span className="font-mono text-xs">{short(w.address, 8)}</span>} />
          <Row k="身分等級" v={chain.level >= 2 ? <Badge tone="ok">L2 實名</Badge> : <Badge>L0</Badge>} />
          <Row k="帳戶模式" v={chain.masterMode ? <Badge tone="brand">主金鑰模式</Badge> : <Badge>標準模式</Badge>} />
        </dl>
      </Panel>

      <ProtectionPanel key={w.address} devices={keys.map(k => k.keyId).join()} wallet={w} reload={load} />
      <UpgradePanel />

      {recovery && (
        <Panel title="進行中的恢復" action={<Badge tone="danger">恢復進行中</Badge>}>
          <p className="mb-3 text-sm text-ink-2">
            平臺備援金鑰發起了恢復{recovery.escalated ? "（爭議升級，已經過平臺人工複核）" : ""}，預計
            {new Date(recovery.readyAt * 1000).toLocaleString("zh-TW")} 生效，屆時所有裝置金鑰會被新裝置取代。若非本人操作，請立即取消。
          </p>
          <Button variant="danger" className="w-full" onClick={cancelRecovery} busy={busy === "cr"} disabled={recovery.escalated && !chain.masterMode}>
            {recovery.escalated ? "以實體卡取消恢復" : "取消恢復請求"}
          </Button>
          {recovery.escalated && <p className="mt-2 text-xs text-ink-3">升級恢復只有實體卡能取消。沒有卡片時請聯絡 CAFECA 客服，平臺會以根金鑰輪替備援金鑰。</p>}
        </Panel>
      )}

      <Panel title="金鑰">
        <div className="mb-1 text-xs font-medium text-ink-3">裝置金鑰（每台裝置同級，可互相新增與移除）</div>
        <ul className="divide-y divide-line">
          {keys.filter((k) => k.keyClass === KeyClass.DAILY).map((k) => (
            <li key={k.keyId} className="flex items-center justify-between py-2.5">
              <div>
                <div className="flex items-center gap-2 text-sm font-medium">
                  {k.label}<Badge>裝置</Badge>
                  {!k.onChain && !chainDown && <Badge tone="warn">鏈上帳戶待同步</Badge>}
                </div>
                <div className="font-mono text-xs text-ink-3">{k.keyId.slice(0, 18)}… · {new Date(k.addedAt).toLocaleDateString("zh-TW")}</div>
              </div>
              <div className="flex gap-1">
                {!k.onChain && !chainDown && k.inDb && (
                  <Button size="sm" variant="secondary" onClick={() => syncAdd(k)} busy={busy === "sa" + k.keyId}>同步到鏈上</Button>
                )}
                {keys.filter((x) => x.keyClass === KeyClass.DAILY).length > 1 && (
                  <Button size="sm" variant="ghost" onClick={() => removeKey(k)} busy={busy === "rm" + k.keyId}>移除</Button>
                )}
              </div>
            </li>
          ))}
        </ul>

        {chainDown && <Notice tone="warn">暫時無法查詢鏈上權限。線上掛失仍可使用，恢復連線後請重新查詢並移除鏈上憑證。</Notice>}
        {pendingRemoval.length > 0 && (
          <div className="mt-3 rounded-xl border border-line p-3">
            <div className="text-xs font-medium text-ink-3">{chainDown ? "線上已撤權，鏈上權限未知" : "線上已撤權，鏈上仍有效"}</div>
            <ul className="mt-1 divide-y divide-line">
              {pendingRemoval.map((k) => (
                <li key={k.keyId} className="flex items-center justify-between py-2">
                  <div>
                    <div className="text-sm">{k.label}</div>
                    <div className="font-mono text-xs text-ink-3">{k.keyId.slice(0, 18)}…</div>
                  </div>
                  <Button size="sm" variant="secondary" disabled={chainDown} onClick={() => syncRemove(k.keyId)} busy={busy === "sr" + k.keyId}>從鏈上移除</Button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="mb-1 mt-4 text-xs font-medium text-ink-3">高等級金鑰（裝置金鑰無法移除）</div>
        <ul className="divide-y divide-line">
          {keys.filter((k) => k.keyClass === KeyClass.MASTER).map((k) => (
            <li key={k.keyId} className="py-2.5">
              <div className="flex items-center gap-2 text-sm font-medium">{k.label}<Badge tone="brand">實體卡</Badge></div>
              <div className="font-mono text-xs text-ink-3">{k.keyId.slice(0, 18)}… · 只有卡片本身或掛失補發能移除</div>
            </li>
          ))}
          <li className="py-2.5">
            <div className="flex items-center gap-2 text-sm font-medium">
              平臺備援金鑰{chain.guardian ? <Badge tone="brand">已設定</Badge> : <Badge>未啟用</Badge>}
            </div>
            <div className="text-xs text-ink-3">
              {chain.guardian ? (
                <>
                  <span className="font-mono">{short(chain.guardian, 6)}</span> · 只能協助恢復身分；任何裝置都能取消它發起的恢復
                </>
              ) : (
                <>完成實名驗證（證件＋臉部影像）後啟用。<Link href="/kyc" className="text-brand">前往驗證</Link></>
              )}
            </div>
          </li>
          {!keys.some((k) => k.keyClass === KeyClass.MASTER) && (
            <li className="py-2.5 text-xs text-ink-3">
              尚未持有實體卡。<Link href="/card" className="text-brand">了解 CAFECA 卡</Link>
            </li>
          )}
        </ul>
      </Panel>

      <Panel title="新增裝置">
        <div className="space-y-4">
          <div>
            <div className="text-sm font-medium">連結另一台裝置</div>
            <p className="mt-0.5 text-xs text-ink-2">
              在新裝置打開 CAFECA，選「連結既有身份」並建立 passkey，畫面會出現配對 QR code。用這台裝置掃描，輸入新裝置顯示的確認碼，再以目前登入的 Passkey 確認。
            </p>
            {pairLink ? (
              <div className="mt-3">
                <PairApprove
                  link={pairLink}
                  onDone={() => {
                    setPairLink(null);
                    setPairText("");
                    load();
                  }}
                  onCancel={() => setPairLink(null)}
                />
              </div>
            ) : scanning ? (
              <div className="mt-3">
                <QrScanner onResult={onScan} onClose={() => setScanning(false)} />
              </div>
            ) : (
              <>
                <Button className="mt-2 w-full" onClick={() => setScanning(true)}>
                  <ScanIcon className="size-5" /> 掃描 QR code
                </Button>
                <div className="mt-2 flex gap-2">
                  <input
                    className={inputCls + " font-mono text-xs"}
                    value={pairText}
                    onChange={(e) => setPairText(e.target.value)}
                    placeholder="或貼上配對連結 https://…/dl/pair?…"
                  />
                  <Button variant="secondary" onClick={() => openPairLink(pairText)} disabled={!pairText.trim()}>開啟</Button>
                </div>
              </>
            )}
          </div>
          <div>
            <div className="text-sm font-medium">在此瀏覽器新增 Passkey</div>
            <p className="text-xs text-ink-2">先建立並驗證新憑證，再用目前登入的憑證授權加入。鏈上同步可能另需確認。</p>
            <div className="mt-2 flex gap-2">
              <input className={inputCls} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Passkey 名稱" maxLength={40} />
              <Button variant="secondary" onClick={addPasskey} busy={busy === "add"}><PasskeyIcon className="size-4" />新增 Passkey</Button>
            </div>
          </div>
        </div>
      </Panel>

      {schedules.length > 0 && (
        <Panel title="排程中的變更">
          <ul className="divide-y divide-line">
            {schedules.map((s) => {
              const ready = s.live <= now;
              return (
                <li key={s.hash} className="py-2.5">
                  <div className="text-sm font-medium">{s.label}</div>
                  <div className="text-xs text-ink-3">{ready ? "可執行" : `${new Date(s.live * 1000).toLocaleString("zh-TW")} 後可執行`}</div>
                  <div className="mt-2 flex gap-2">
                    {ready && s.action !== Action.MODULE && (
                      <Button size="sm" onClick={() => execSchedule(s)} busy={busy === "x" + s.hash}>執行</Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => cancelSchedule(s)} busy={busy === "c" + s.hash}>取消</Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </Panel>
      )}

      <SignInHistory account={w.address} />
      <IdentityPermissions key={w.address} wallet={w} />

      <DisclosurePanel w={w} />

      <TermsSummary />

      <Notice>
        遺失裝置時，請先用另一把有效的 Passkey 在本頁掛失，再檢查錢包與 BORG 主人合約上的權限。掛失後，同一把 Passkey 的同步副本也無法登入本站。所有裝置都無法使用時，請依已設定的恢復方式處理。
      </Notice>

      <Button variant="secondary" className="w-full" onClick={logout}>登出此裝置</Button>
    </>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-ink-3">{k}</dt>
      <dd className="text-right">{v}</dd>
    </div>
  );
}
