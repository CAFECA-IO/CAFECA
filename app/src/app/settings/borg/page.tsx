"use client";

import { CardSkeleton } from "@/components/skeleton";
import Link from "next/link";
import { formatEther } from "viem";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { borgApprovePair, borgEnableOwner, borgExecute, type PairView } from "@/lib/borg-client";
import { boltAmount, credentialFields, type ExecutionResult, type ExecutionScope, type OwnerTerms } from "@/lib/borg-execution";
import { approve } from "@/lib/approve";
import { useConfirm } from "@/components/admin-ui";
import { AppShell } from "@/components/app-shell";
import { useWallet } from "@/components/wallet-provider";
import { Badge, Button, Field, Notice, Panel, cx, errMsg, inputCls, short, useToast } from "@/components/ui";

type Owner = { owner: string; chainId: number; keyId: string; deployed: boolean; deployTx: string | null; balance?: string | null };
type Drone = { expiresBlock?: number | null; messagingPaused?: boolean; registrationTx?: string | null; drone: string; owner: string; status: "issued" | "active" | "unlinked"; issuedAt: number; registeredAt: number | null; lastSeenAt: number | null };
type State = { enabled: false } | { enabled: true; binding?: { origin: string; genesis: string }; credentialsPerDay: number; chainId: number; protocol: string; l2: boolean; issuer: string | null; owner: Owner | null; drones: Drone[]; execution: ExecutionResult | null };
const statusText = { pending: "待確認", confirmed: "已執行", reverted: "交易已回復", expired: "操作已逾期" };
type Credential = { drone: string; owner: string; nullifier: string; credential: string; command: string };

/** Info: (20261210 - Luphia) 設定 → Borg drone：成為 drone 主人（主人合約）、申請主人身分憑證、撥 BOLT、開啟對話 */
export default function BorgSettingsPage() {
  return (
    <AppShell title="區塊鏈智能代理">
      <Body />
    </AppShell>
  );
}

function Body() {
  const { wallet } = useWallet();
  const confirm = useConfirm();
  const w = wallet!;
  const toast = useToast();
  const [st, setSt] = useState<State | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [newDrone, setNewDrone] = useState("");
  const [cred, setCred] = useState<Credential | null>(null);

  const load = useCallback(async () => {
    setSt(await api<State>("/api/borg").catch(() => ({ enabled: false }) as State));
  }, []);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  // Info: (20270102 - Luphia) 配對完成後只查本站狀態，無須重載頁面或再次簽署。每輪最多等待兩分鐘。
  const issued = st?.enabled && st.binding ? st.drones.filter(d => d.status === "issued" && !d.messagingPaused)
    .map(d => d.drone + "-" + d.issuedAt).join(",") : "";
  useEffect(() => {
    if (busy || !issued) return;
    let stopped = false;
    const end = Date.now() + 120_000;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (stopped || Date.now() > end) return;
      if (!document.hidden) {
        const fresh = await api<State>("/api/borg").catch(() => null);
        if (stopped) return;
        if (fresh?.enabled) setSt(fresh);
      }
      timer = setTimeout(check, 4000);
    };
    timer = setTimeout(check, 3000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [busy, issued]);

  const run = async (key: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    try {
      await fn();
      if (done) toast(done, "ok");
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      await load();
      setBusy(null);
    }
  };

  if (!st) return <CardSkeleton count={2} label="載入區塊鏈智能代理中" />;
  if (!st.enabled) return <Notice>區塊鏈智能代理功能尚未開放。</Notice>;
  const o = st.owner;
  const result = st.execution;
  const waiting = result?.status === "pending";
  const scope = o?.deployed && o.chainId === st.chainId ? { owner: o.owner, chainId: st.chainId, protocol: st.protocol } : null;

  return (
    <>
      <PairRequests w={w} onChanged={load} watch={!!(st.binding && scope && st.l2)} />
      <Notice>
        主人合約可撥 BOLT 給你的 BORG 代理，依協定收回可用額度。代理營運會消耗資產，撥款不提供指定服務的支出上限。<Link href="/#budget" className="underline">查看獨立服務預算試算</Link>。
      </Notice>

      {!st.l2 ? (
        <Panel title="需要實名驗證">
          <p className="text-sm text-ink-2">成為區塊鏈智能代理主人需先完成實名驗證（L2）。CAFECA 是區塊鏈平臺認可的主人身分發行者，一人只會有一個主人編號。</p>
          {st.binding ? (
            <p className="mt-3 text-sm text-ink-2">專用試辦鏈目前只開放已持有有效 L2 資格的會員。註冊試辦身分不會取得這項資格。</p>
          ) : (
            <Link href="/kyc" className="mt-3 block"><Button className="w-full">前往實名驗證</Button></Link>
          )}
        </Panel>
      ) : !o?.deployed ? (
        <Panel title="成為區塊鏈智能代理主人">
          <p className="text-sm text-ink-2">以這台裝置的 Passkey 建立主人合約。公開帳戶、交易時間及公鑰可能被關聯。建立的手續費由 CAFECA 代付。</p>
          <Button
            className="mt-3 w-full"
            busy={busy === "enable"}
            testId="borg-enable"
            onClick={() => run("enable", async () => {
              const terms = await api<OwnerTerms>("/api/borg/owner");
              if (terms.chainId !== st.chainId || terms.protocol !== st.protocol) throw new Error("網路已變更");
              if (await confirm({ title: "設定主人合約的根憑證？", confirmLabel: "以 Passkey 建立",
                body: <span className="break-all">目前 Passkey 可管理裝置及撥款。Chain ID {terms.chainId} · 工廠 {terms.factory} · 協定 {terms.protocol} · 憑證 {terms.keyId}</span> }) === false) return;
              await borgEnableOwner(w, terms);
              toast("主人合約已建立", "ok");
            })}
          >
            建立主人合約
          </Button>
        </Panel>
      ) : (
        <Panel title="主人合約">
          <Row label="地址" value={o.owner} mono />
          <Row label="BOLT" value={o.balance ?? "—"} />
          <p className="mt-1 text-xs text-ink-3">區塊鏈平臺的撥款請轉入上方地址。</p>
        </Panel>
      )}

      {result && <Panel title="最近一次操作" action={<Badge tone={waiting ? "warn" : result.status === "confirmed" ? "ok" : "danger"}>{statusText[result.status]}</Badge>}>
        <p className="break-all text-sm">{result.summary}</p>
        <p className="my-2 text-xs text-ink-3">Chain ID {result.chainId}{result.block && " · 區塊 " + result.block}
          {result.fee !== undefined && " · 平台代付 " + formatEther(BigInt(result.fee)) + " BOLT"}</p>
        <Copy value={result.tx} />
        {waiting && <div className="mt-2 space-y-2">
          <Notice tone="warn">尚未確認執行結果。請查詢原交易，暫勿重送。本站會暫停其他主人合約操作。</Notice>
          <Button busy={busy === "check"} disabled={!!busy} onClick={() => run("check", () => api("/api/borg/execute", { check: result.tx }))}>查詢原交易</Button>
        </div>}
      </Panel>}
      {scope && !waiting && <OwnerDevices w={w} scope={scope} refresh={load} />}
      {o?.deployed && !scope && <Notice tone="danger">主人合約與目前網路不符，撥款與管理已停止。</Notice>}

      {scope && (
        <Panel title="新增區塊鏈智能代理">
          {st.binding ? <div className="space-y-3 text-sm text-ink-2">
            <p>在自己的代理裝置開啟 CAFECA 專案的 app 資料夾，用下方指令開始配對。比對代理地址後，到「加入請求」用 Passkey 同意。</p>
            <Copy value={`npm run borg:agent -- pair ${st.binding.origin} ${st.binding.genesis} ${o!.owner}`} />
            <p>這條專用鏈使用零費用登記，金鑰保留在代理裝置。配對不會撥款。保持本頁開啟，加入請求會自動顯示。</p>
          </div> : <p className="text-sm text-ink-2">
            在執行代理的機器使用 <code className="font-mono text-xs">droned pair</code>，用手機掃描 QR Code 或指定主人合約地址，再到「加入請求」同意。
          </p>}
          <details className="mt-3"><summary className="cursor-pointer text-sm font-medium text-brand">手動簽發憑證</summary>
          <p className="mt-2 break-all text-sm text-ink-2">用 <code className="font-mono text-xs">{st.binding ? `npm run borg:agent -- key ${st.binding.origin} ${st.binding.genesis}` : "droned key"}</code> 取得代理地址，每 24 小時最多 {st.credentialsPerDay} 個代理。</p>
          <div className="mt-3 flex gap-2">
            <input className={cx(inputCls, "font-mono text-sm")} placeholder="0x…" value={newDrone} onChange={(e) => setNewDrone(e.target.value)} data-testid="borg-drone-input" />
            <Button
              busy={busy === "cred"}
              disabled={!!busy || !/^0x[0-9a-fA-F]{40}$/.test(newDrone.trim())}
              onClick={() =>
                run("cred", async () => {
                  const fields = credentialFields(scope, newDrone.trim());
                  if (await confirm({ title: "核准這個代理登記主人？", confirmLabel: "以 Passkey 簽發",
                    body: <span className="break-all">Chain ID {fields.chainId} · 代理 {fields.drone} · 主人 {fields.owner} · 協定 {fields.protocol}。僅授權登記，不授權撥款。</span> }) === false) return;
                  const proof = await approve(w, "borg.credential", fields);
                  setCred(await api<Credential>("/api/borg/credential", { drone: fields.drone, proof }));
                  setNewDrone("");
                })
              }
            >
              簽發
            </Button>
          </div>
          {cred && (
            <div className="mt-3 space-y-2">
              <p className="text-xs text-ink-3">在代理裝置執行下方指令。{st.binding && "提示輸入登記資料時再貼上第二欄。只交給剛才核對的代理。"}</p>
              <Copy value={cred.command} />
              {st.binding && <Copy value={JSON.stringify({ owner: cred.owner, nullifier: cred.nullifier, credential: cred.credential })} />}
            </div>
          )}</details>
        </Panel>
      )}

      {st.drones.map((d) => (
        <DroneCard key={d.drone} d={d} scope={scope} busy={waiting ? "pending" : busy} run={run} w={w} />
      ))}
    </>
  );
}

function DroneCard({ d, busy, run, w, scope }: { scope: ExecutionScope | null; d: Drone; busy: string | null; run: (k: string, fn: () => Promise<unknown>, done?: string) => Promise<void>; w: NonNullable<ReturnType<typeof useWallet>["wallet"]> }) {
  const [amount, setAmount] = useState("");
  const confirm = useConfirm();
  const toast = useToast();
  const move = async (kind: "fund" | "reclaim") => {
    if (!scope || d.owner.toLowerCase() !== scope.owner.toLowerCase() || busy) return;
    const fund = kind === "fund";
    try { boltAmount(amount); } catch (e) { toast(errMsg(e), "danger"); return; }
    if (await confirm({
      title: (fund ? "撥款 " : "收回 ") + amount + " BOLT？",
      body: <span className="block space-y-2 break-all">
        <span className="block">BorgChain · Chain ID {scope.chainId} · 網路費由平台負擔</span>
        <span className="block">從 {fund ? scope.owner : d.drone}</span>
        <span className="block">至 {fund ? d.drone : scope.owner}</span>
        <span className="block">協定合約 {scope.protocol}</span>
        <span className="block">{fund ? "代理營運會消耗 BOLT，不受服務預算限制。" : "僅能依協定收回可用額度，退回原主人合約。"}</span>
      </span>, confirmLabel: "確認並以 Passkey 簽署",
    }) === false) return;
    await run(kind + "-" + d.drone, () => borgExecute(w, scope, { kind, drone: d.drone, amount }), fund ? "已撥款" : "已收回到主人合約");
  };
  return (
    <Panel title={`區塊鏈智能代理 ${short(d.drone, 6)}`} action={d.messagingPaused ? <Badge tone="warn">通訊已暫停</Badge> : d.status === "active" ? <Badge tone="ok">已連結</Badge> : <Badge>等待上線</Badge>}>
      <div className="break-all font-mono text-xs text-ink-3">{d.drone}</div>
      <div className="mt-1 text-xs text-ink-3">
        {d.lastSeenAt ? `最近一次來取訊息：${new Date(d.lastSeenAt).toLocaleString("zh-TW")}` : "區塊鏈智能代理以憑證完成登記、第一次來取訊息後會顯示為已上線"}
      </div>
      {d.status === "issued" && <p className="mt-2 text-sm text-ink-2">{d.registrationTx
        ? "等待代理上線。若代理顯示已登記，請用同一代理取信一次。狀態不明時只查原收據，勿再次登記。"
        : d.expiresBlock ? `請在第 ${d.expiresBlock.toLocaleString()} 塊前完成登記。` : "請由代理完成鏈上登記。"}</p>}
      {d.registrationTx && <details className="mt-2 text-sm text-ink-2"><summary>登記交易</summary><Copy value={d.registrationTx} /></details>}
      <div className="mt-3 flex flex-wrap gap-2">
        <Link href={`/borg/${d.drone}`} className="min-w-32 flex-1">
          <Button className="w-full">{d.messagingPaused ? "查看對話紀錄" : "開啟對話"}</Button>
        </Link>
        <Button disabled={!!busy} variant="secondary" onClick={() => run("messaging", async () => {
          const action = d.messagingPaused ? "resume" : "pause";
          if (await confirm({ title: d.messagingPaused ? "恢復代理通訊？" : "暫停代理通訊？",
            body: <span className="break-all">代理 {d.drone}。只變更本站的訊息收發，保留對話、鏈上主人和餘額。恢復時代理可續取先前訊息。</span>,
            confirmLabel: "用 Passkey 確認" }) === false) return;
          const proof = await approve(w, "borg.messaging", { drone: d.drone.toLowerCase(), owner: d.owner.toLowerCase(), action });
          await api(`/api/borg/drones/${d.drone}/messages`, { action, proof });
        })}>{d.messagingPaused ? "恢復通訊" : "暫停通訊"}</Button>
      </div>
      {d.status === "active" && scope && d.owner.toLowerCase() === scope.owner.toLowerCase() && (
        <Field label="BOLT">
          <div className="flex gap-2">
            <input className={inputCls} inputMode="decimal" placeholder="數量" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <Button variant="secondary" busy={busy === `fund-${d.drone}`} disabled={!amount || !!busy} onClick={() => move("fund")}>撥款</Button>
            <Button variant="secondary" busy={busy === `reclaim-${d.drone}`} disabled={!amount || !!busy} onClick={() => move("reclaim")}>收回</Button>
          </div>
        </Field>
      )}
    </Panel>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex gap-3 py-1 text-sm">
      <span className="w-14 shrink-0 text-ink-3">{label}</span>
      <span className={cx("min-w-0 break-all", mono && "font-mono text-xs")}>{value}</span>
    </div>
  );
}

function Copy({ value }: { value: string }) {
  const toast = useToast();
  return (
    <button className="w-full rounded-xl bg-surface-2 p-3 text-left font-mono text-[11px] leading-relaxed break-all" onClick={() => navigator.clipboard?.writeText(value).then(() => toast("已複製", "ok"))}>
      {value}
      <span className="mt-1 block font-sans text-ink-3">點一下複製</span>
    </button>
  );
}

/** Info: (20261211 - Luphia) 方式 A 的加入請求：drone 輸入了你的主人合約地址；以 Passkey 同意或拒絕（Borg 配對規格第 2 版） */
function PairRequests({ w, onChanged, watch }: { w: NonNullable<ReturnType<typeof useWallet>["wallet"]>; onChanged: () => void; watch: boolean }) {
  const toast = useToast();
  const [list, setList] = useState<PairView[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (busy) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (!watch || !document.hidden) {
        const next = await api<{ requests: PairView[] }>("/api/borg/pair").catch(() => null);
        if (next && !stopped) setList(next.requests);
      }
      if (!stopped && watch) timer = setTimeout(check, 8000);
    };
    void check();
    return () => { stopped = true; clearTimeout(timer); };
  }, [busy, watch]);
  if (!list.length) return null;
  const act = async (v: PairView, approve: boolean) => {
    setBusy(`${v.pair}:${approve}`);
    try {
      if (approve) await borgApprovePair(w, v);
      else await api("/api/borg/pair", { action: "decline", pair: v.pair });
      toast(approve ? "已同意，區塊鏈智能代理收到後會自己完成登記" : "已拒絕，這隻區塊鏈智能代理 7 天內不會再通知你", "ok");
      setList(previous => previous.filter(p => p.pair !== v.pair));
      onChanged();
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(null);
    }
  };
  return (
    <Panel title={`加入請求（${list.length}）`}>
      <ul className="divide-y divide-line" data-testid="pair-requests">
        {list.map((v) => (
          <li key={v.pair} className="py-3">
            <p className="mb-1 text-sm text-ink-2">請與代理裝置上的完整地址逐字比對</p>
            <div className="break-all font-mono text-sm font-semibold">{v.drone}</div>
            {v.label && (
              <div className="text-sm">
                {v.label} <span className="text-xs text-ink-3">（由 drone 提供的名稱）</span>
              </div>
            )}
            <div className="text-xs text-ink-3">
              {new Date(v.createdAt).toLocaleString("zh-TW")} 請求以你為主人 · {new Date(v.expiresAt).toLocaleString("zh-TW")} 前有效
            </div>
            <p className="mt-1 text-xs text-ink-3">對照區塊鏈智能代理畫面上的地址；如果不是你啟動的，請拒絕。</p>
            <div className="mt-2 flex gap-2">
              <Button size="sm" busy={busy === `${v.pair}:true`} disabled={!!busy} onClick={() => act(v, true)}>
                同意加入
              </Button>
              <Button size="sm" variant="secondary" busy={busy === `${v.pair}:false`} disabled={!!busy} onClick={() => act(v, false)}>
                拒絕
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

type Device = { unknown: boolean; revoked: boolean; keyId: string; label: string | null; addedAt: number; qx: string; qy: string; rpIdHash: string; onContract: boolean; root: boolean };

/** Info: (20261211 - Luphia) 可以管理主人合約的裝置：已加入的裝置以自己的 Passkey 確認後，加入或移除其他裝置（至少保留一把） */
function OwnerDevices({ w, scope, refresh }: { scope: ExecutionScope; w: NonNullable<ReturnType<typeof useWallet>["wallet"]>; refresh: () => Promise<void> }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [list, setList] = useState<Device[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    api<{ devices: Device[] }>("/api/borg/devices")
      .then((r) => setList(r.devices))
      .catch(() => setList([]));
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  if (!list) return <CardSkeleton count={1} lines={2} label="讀取裝置中" />;
  const mine = new Set(w.passkeys.map((p) => p.keyId.toLowerCase()));
  const here = list.find((d) => !d.revoked && d.onContract && mine.has(d.keyId.toLowerCase()));
  const canManage = !!here?.onContract;
  const count = list.filter((d) => d.onContract).length;
  const name = (d: Device) => (d.revoked ? "已撤權憑證 " + d.keyId.slice(2, 10) : mine.has(d.keyId.toLowerCase()) ? "這台裝置" : d.label || `裝置 ${d.keyId.slice(2, 8)}`);

  const act = async (d: Device, add: boolean) => {
    if (add) {
      if (await confirm({ title: "允許這把 Passkey 撥款及管理裝置？",
        body: <span className="break-all">主人合約 {scope.owner} · Chain ID {scope.chainId} · {name(d)} · {d.keyId}</span>,
        confirmLabel: "確認加入" }) === false) return;
    } else {
      const ok = await confirm({
        title: `移除「${name(d)}」？`,
        body: "這台裝置的 Passkey 將不能再撥款、收回 BOLT 或管理主人合約。",
        confirmLabel: "移除",
        tone: "danger",
      });
      if (ok === false) return;
    }
    setBusy(d.keyId);
    try {
      await borgExecute(w, scope, add ? { kind: "add-passkey", qx: d.qx, qy: d.qy, rpIdHash: d.rpIdHash } : { kind: "remove-passkey", keyId: d.keyId });
      toast(add ? `已加入「${name(d)}」` : `已移除「${name(d)}」`, "ok");
      load();
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      await refresh();
      setBusy(null);
    }
  };

  return (
    <Panel title="可以管理主人合約的裝置">
      {!canManage && (
        <Notice tone="warn">這台裝置還不能管理主人合約。請在已加入的裝置上開啟這一頁，把這台裝置加入。</Notice>
      )}
      <ul className="mt-1 divide-y divide-line" data-testid="owner-devices">
        {list.map((d) => (
          <li key={d.keyId} className="flex items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-sm font-medium">
                {name(d)}
                {d.root && <Badge>建立時使用</Badge>}
              </div>
              <div className="text-xs text-ink-3">{d.unknown ? "鏈上狀態未知，請稍後重查" : d.onContract ? d.revoked ? "仍有鏈上權限，請移除" : "可以管理主人合約" : "目前無鏈上權限"}</div>
            </div>
            {d.unknown ? null : d.onContract ? (
              <Button size="sm" variant="secondary" busy={busy === d.keyId} disabled={!canManage || !!busy || count <= 1} onClick={() => act(d, false)}>
                移除
              </Button>
            ) : d.revoked ? null : (
              <Button size="sm" busy={busy === d.keyId} disabled={!canManage || !!busy} onClick={() => act(d, true)}>
                加入
              </Button>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-ink-3">加入或移除時要以這台裝置的 Passkey 確認，手續費由 CAFECA 代付。至少要保留一台裝置。</p>
    </Panel>
  );
}
