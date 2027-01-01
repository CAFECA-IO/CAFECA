"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AdminLogin, adminCall, authorizedCall } from "@/components/admin-login";
import { AdminLoading, AdminPage, CopyValue } from "@/components/admin-ui";
import { Badge, Button, Field, Notice, Panel, cx, inputCls } from "@/components/ui";
import { rewardGas, type BorgChange, type BorgDashboard, type BorgPackage, type BorgPermit, type BorgSafety,
  type PublicRequest, type RecipientDraft, type SeatId } from "@/lib/borg-operations";
import { bolt, date, download, Overview, OwnerSign, Records, Settings, type Controls } from "./rewards";

const endpoint = "/api/admin/borg/operations";
const scope = "borg-operations";
const labels = { overview: "收益概況", income: "收款與費用", agents: "代理通訊", log: "交易明細", policy: "營運授權" };
type Tab = keyof typeof labels;
type Review = { change: BorgChange; digest: string; proposal?: string; expires?: number };
type Stop = "pause" | "revoke" | "disable";
const titles = { install: "安裝營運授權", settings: "更新費用與自動領獎", enable: "開放代理通訊與代送",
  claim: "領取已結算獎勵", recipient: "變更鏈上收款人" };
const errors: Record<string, string> = {
  BORG_WEBSITE_REQUIRED: "需要啟用原專案的網站政策。",
  BORG_PILOT_KEYS_ONLY: "這項功能只支援專用試辦鏈的密封金鑰。正式模式請維持 HSM 保護。",
  BORG_CHAIN_UNAVAILABLE: "暫時無法核對鏈上狀態，請檢查節點同步後重新整理。",
  BORG_PACKAGE_MISMATCH: "封套與授權或專用帳戶不符，請重新核對兩把保管鑰和原始請求。",
  BORG_BELOW_MINIMUM: "目前待領金額未達門檻，請重新整理查看最新金額。",
  BORG_PAYMENT_RESOLVED: "已核對原收據。自動領獎仍暫停，請重新核對並儲存領獎設定。",
  BORG_REQUEST_EXPIRED: "收件端已過期或網站已更新。請重新下載授權請求。",
  BORG_PERMIT_REQUIRED: "請先安裝有效的 BORG 營運授權。",
  BORG_SIGNER_INVALID: "請核對簽發人、付款帳戶及專用鏈設定。",
  BORG_KEY_CONFLICT: "金鑰與本站已有的用途衝突，已停止變更。",
  BORG_ISSUER_UNKNOWN: "專用鏈尚未認可這個簽發人。",
  BORG_RULE_INVALID: "請核對席位、收款人和最低金額。領獎門檻必須高於最高領獎費。",
  BORG_RECIPIENT_NOT_READY: "收款人尚未生效或席位未啟用。請先停用該席自動領獎，再核對鏈上設定。",
  BORG_PAYMENT_PENDING: "還有交易等待確認。請查看原收據，不要重送。",
  BORG_FEE_LIMIT_INVALID: "請核對各項費率與授權上限。24 小時額度至少要足夠支付一次領獎。",
  BORG_BUDGET_EXHAUSTED: "剩餘預算不足以支付這次操作的最高費用。",
  BORG_FEE_UNAVAILABLE: "付款帳戶餘額或手續費預算不足。",
  BORG_PAYMENT_CHANGED: "狀態已改變，請重新整理後核對。",
  BORG_NONCE_CHANGED: "付款帳戶有未決交易或序號已更新，請先核對收據。",
  BORG_PRICE_CHANGED: "目前的基本費加優先費超過費率上限。",
  BORG_PAYMENT_REVIEW: "無法確認原交易結果，已停止自動處理。請保留原交易雜湊。",
  BORG_PAYMENT_REVERTED: "交易已回復，仍會產生手續費。自動領獎已暫停。",
  BORG_SECOND_KEY_REQUIRED: "請在同一個工作階段用另一把 Passkey 確認。提案有效 5 分鐘。",
  BORG_CHECK_FAILED: "無法核對站台或鏈上資料。若剛才已核准，請先查交易明細。",
  BORG_OWNER_SIGNATURE_MISMATCH: "變更單與擁有人簽章不符，未送出。",
};
const stopNames = { pause: "暫停全部自動領獎", revoke: "撤銷營運授權", disable: "關閉代理服務" };
const previewCall = <T,>(body: unknown) => adminCall<T>(endpoint + "?preview=1", body);

function Grant({ permit: p }: { permit: BorgPermit }) {
  return <div className="space-y-2 break-all text-sm leading-6">
    <p>{p.binding.origin} · BORG {p.binding.chainId} · 至 {date(p.expires)}</p>
    <p>創世雜湊</p><CopyValue value={p.binding.genesis} />
    <p>代理服務 {p.agents ? "可開放" : "未授權"} · 驗證席 {p.seats.join("、") || "未授權"}</p>
    {p.issuer && <><p>代理憑證簽發人</p><CopyValue value={p.issuer} /></>}
    <p>代付帳戶</p><CopyValue value={p.payer} />
    {p.recipients.length > 0 && <p>准許的收款帳戶</p>}
    {p.recipients.map(a => <CopyValue key={a} value={a} />)}
    <p>每 gas 上限 {p.maxFeePerGasWei} wei · 24 小時最多 {bolt(p.maxDailyWei)} · 授權期間最多 {bolt(p.maxTotalWei)}</p>
  </div>;
}

function Summary({ change: c, data: d }: { change: BorgChange; data: BorgDashboard }) {
  if (c.type === "install") return <><Grant permit={c.packet.permit.body} />
    <Notice>安裝後先關閉自動領獎及代理服務。這一步不會送出交易。</Notice></>;
  if (c.type === "enable") return <p>開放符合 L2 資格的會員使用代理服務。每位會員每 24 小時最多代送 {c.relayPerDay} 筆，簽發 {c.credentialsPerDay} 個代理。代付帳戶 {d.grant!.payer}。</p>;
  if (c.type === "settings") {
    const s = c.settings;
    return <><p>每 gas 上限 {s.maxFeePerGasWei} wei · 優先費 {s.priorityWei} wei · 24 小時最多 {bolt(s.dailyWei)}</p>
      <p>每 {s.intervalMinutes} 分鐘檢查一次。單次領獎最多 {bolt(BigInt(s.maxFeePerGasWei) * rewardGas)}。</p>
      {s.rules.map(r => <div key={r.seat} className="rounded-xl bg-surface-2 p-3">
        <p>第 {r.seat} 席 · {r.automatic ? "達標自動領獎" : "只限手動"} · 門檻 {bolt(r.minimumWei)}</p>
        <CopyValue value={r.recipient} /></div>)}
      <Notice tone={s.rules.some(r => r.automatic) ? "warn" : "neutral"}>未列出的席位不會由本站領獎。開啟自動領獎後，達標時系統會依設定代付費用，無須逐筆核准。</Notice></>;
  }
  const row = c.type === "claim" ? c : c.draft;
  return <>
    <p>第 {row.seat} 席 · 序號 {row.nonce} · 轉帳 0 BOLT</p>
    {c.type === "recipient" ? <><p>原收款人</p><CopyValue value={c.draft.previous} /></> :
      <p>本次預計領取 {bolt(d.seats.find(s => s.seat === c.seat)!.pendingWei)}，依打包時可領餘額為準。</p>}
    <p>收款人</p><CopyValue value={row.recipient} />
    <p>付款人</p><CopyValue value={c.type === "recipient" ? c.draft.from : d.grant!.payer} />
    <Notice tone="warn">第二把憑證確認後送出一筆交易，手續費上限 {bolt(BigInt(d.settings!.maxFeePerGasWei) *
      (c.type === "claim" ? rewardGas : BigInt(c.draft.gas)))}。{c.type === "recipient" && "後續優先費與領獎都會使用新帳戶。"}</Notice>
  </>;
}

function Agents({ data, busy, preview, stop }: Controls & { stop: () => void }) {
  const [limits, set] = useState(data.limits);
  const summary = data.agentStats;
  if (!data.active || !data.grant?.agents) return <Notice>請在「營運授權」核對代理憑證簽發人與代付帳戶。僅授權收益時，代理功能維持關閉。</Notice>;
  return <Panel title="代理通訊與主人合約" action={<Badge tone={data.agents ? "ok" : "neutral"}>{data.agents ? "已開放" : "未開放"}</Badge>}>
    <div className="space-y-4 text-sm leading-6">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
        {[
          ["主人合約", summary.owners], ["待核准配對", summary.pendingPairs], ["待連線", summary.issued],
          ["已連結", summary.active], ["通訊暫停", summary.paused], ["已解除連結", summary.unlinked],
        ].map(([name, n]) => <div key={name} className="rounded-xl bg-surface-2 p-3">
          <p className="text-ink-2">{name}</p><p className="text-lg font-semibold tabular-nums">{n}</p>
        </div>)}
      </div>
      <p className="break-all">近 24 小時已結算 {summary.relays24h} 筆代送，實付 {bolt(summary.fees24hWei)}。通訊暫停的代理仍保留原連結。</p>
      <p>會員以 Passkey 管理主人合約及配對。代理自行登記，網站只代付主人合約部署與經會員核准的操作。</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="每位會員 24 小時代送上限"><input className={inputCls} type="number" min="1" max="1000" value={limits.relayPerDay || ""}
          onChange={e => set({ ...limits, relayPerDay: Number(e.target.value) })} /></Field>
        <Field label="每位會員 24 小時憑證上限"><input className={inputCls} type="number" min="1" max="50" value={limits.credentialsPerDay || ""}
          onChange={e => set({ ...limits, credentialsPerDay: Number(e.target.value) })} /></Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || data.disabled} onClick={() => preview({ type: "enable", ...limits })}>{data.agents ? "核對代理額度" : "核對並開放代理"}</Button>
        {data.agents && <Button disabled={busy} variant="danger" onClick={stop}>關閉代理服務</Button>}
      </div>
      <details><summary>合約與登記端點</summary><CopyValue value={data.binding.factory} /><CopyValue value={data.agentEndpoint} /></details>
    </div>
  </Panel>;
}

export default function Operations() {
  const [data, setData] = useState<BorgDashboard>();
  const [safety, setSafety] = useState<BorgSafety>();
  const [login, setLogin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, select] = useState<Tab>("overview");
  const [draft, setDraft] = useState<RecipientDraft>();
  const [review, setReview] = useState<Review>();
  const [fingerprint, setFingerprint] = useState("");
  const top = useRef<HTMLDivElement>(null);
  const run = useCallback(async (doWork: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try { await doWork(); }
    catch (e) {
      if ((e as { status?: number }).status === 401) setLogin(true);
      else {
        const reason = (e as Error).message;
        setError(errors[reason] ?? (/^[A-Z_]+$/.test(reason) ? "核對未通過 · " + reason : "操作未完成，請確認檔案或 Passkey。"));
      }
    } finally {
      setBusy(false);
      top.current?.scrollIntoView({ block: "start" });
    }
  }, []);
  const refresh = useCallback(async () => {
    try {
      const fresh = await adminCall<BorgDashboard>(endpoint);
      setSafety(undefined); setLogin(false); setData(fresh);
    } catch (e) {
      if ((e as { status?: number }).status === 401) throw e;
      setSafety(await adminCall<BorgSafety>(endpoint + "?safety=1"));
      setLogin(false); setData(undefined);
    }
    setReview(undefined); setDraft(undefined);
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => void run(refresh), 0);
    return () => clearTimeout(timer);
  }, [refresh, run]);

  // Info: (20270102 - Luphia) 只在唯讀頁追蹤歷史進度與收據，不干擾填表、下載及兩把 Passkey 核准。
  useEffect(() => {
    if (!data || draft || review || busy || error || login || (tab !== "overview" && tab !== "log")) return;
    const loading = data.scanned < data.height;
    const pending = data.payments.some(row => row.status === "pending" || row.status === "review");
    const delay = loading ? 2_000 : pending ? 15_000 : 60_000;
    let obsolete = false;
    const timer = setTimeout(async () => {
      try {
        const next = await adminCall<BorgDashboard>(endpoint);
        if (!obsolete) setData(next);
      } catch (e) {
        if (obsolete) return;
        if ((e as { status?: number }).status === 401) setLogin(true);
        else setError("暫時無法讀取最新狀態，畫面保留上次資料，請重新整理。");
      }
    }, delay);
    return () => { obsolete = true; clearTimeout(timer); };
  }, [data, draft, review, busy, error, login, tab]);

  if (login) return <AdminLogin title="BORG 節點收益與代理" onDone={() => run(refresh)} />;
  if (!data && !error && !safety) return <AdminLoading variant="cards" />;
  const preview = (change: BorgChange) => run(async () => {
    const { digest } = await previewCall<{ digest: string }>({ type: "preview", base: data!.revision, change });
    setReview({ change, digest });
  });
  const approve = (r: Review) => run(async () => {
    const action = r.proposal ? "confirm" : "propose";
    const response = await authorizedCall<Review & { tx?: string }>(endpoint, scope, { action, base: data!.revision,
      change: r.change, proposal: r.proposal ?? null });
    if (response.digest !== r.digest) throw Error("BORG_PAYMENT_CHANGED");
    if (action === "propose") {
      setReview({ ...r, proposal: response.proposal, expires: response.expires });
      return;
    }
    setReview(undefined);
    await refresh();
    if (response.tx) select("log");
    if (r.change.type === "install") setFingerprint("");
    setNotice(response.tx ? "已記錄交易。系統會自動核對收據，請勿重送。" : "設定已儲存");
  });
  const stop = (action: Stop) => run(async () => {
    if (!window.confirm(`確認${stopNames[action]}？已送出的交易無法取消。`)) return;
    await authorizedCall(endpoint, scope, { action, base: data?.revision ?? safety!.revision });
    await refresh(); setNotice(stopNames[action] + "已生效");
  });

  return <AdminPage title="節點收益與代理" compact description={<Link className="text-brand" href="/admin/borg">← 返回代理設定</Link>}
    actions={<Button size="sm" variant="secondary" disabled={busy} onClick={() => run(refresh)}>重新整理</Button>}>
    <div ref={top} className="scroll-mt-24 space-y-3">
      {error && <div role="alert"><Notice tone="danger">{error}</Notice></div>}
      {notice && <div role="status"><Notice tone="ok">{notice}</Notice></div>}
      {data && <div className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
        <Badge tone={data.active ? "ok" : "neutral"}>{data.status}</Badge>
        <span>試辦 BORG {data.binding.chainId}</span><span>· 第 {data.height.toLocaleString()} 塊</span>
        <span>· {date(data.checkedAt)}</span></div>}
      {data?.issue && <Notice tone="warn">{errors[data.issue] ?? data.issue}</Notice>}
      {data?.payments.some(row => row.status === "pending" || row.status === "review") && <Notice tone="warn">已有交易等待確認。保留原交易雜湊，本站不會自動重送。</Notice>}
    </div>
    {safety && <Panel title="暫停新增操作">
      <div className="space-y-4 text-sm leading-6">
        <Notice tone="warn">{safety.ready ? "尚無法核對合約或完整交易紀錄。請稍後重新整理。" :
          `節點尚未完成同步查核，連續穩定 ${safety.stableSeconds} / 300 秒。請稍後重新整理。`}</Notice>
        {safety.canRevoke && <>
          <p>收益與餘額暫時無法查證。可先用一把管理員 Passkey 停用服務。已送出的交易仍需等待收據。</p>
          <div className="flex flex-wrap gap-2">
            {safety.automatic && <Button disabled={busy} variant="danger" onClick={() => stop("pause")}>{stopNames.pause}</Button>}
            {safety.agents && <Button disabled={busy} variant="danger" onClick={() => stop("disable")}>{stopNames.disable}</Button>}
            <Button disabled={busy} variant="danger" onClick={() => stop("revoke")}>{stopNames.revoke}</Button>
          </div>
        </>}
      </div>
    </Panel>}
    {data && !review && !draft && <>
      <nav aria-label="營運項目" className="flex flex-wrap gap-1 rounded-2xl border border-line bg-surface p-1.5">
        {(Object.keys(labels) as Tab[]).map(k => <button key={k} disabled={busy} aria-current={tab === k ? "page" : undefined}
          className={cx("rounded-xl px-3 py-2 text-sm font-medium", tab === k ? "bg-brand-bg text-brand" : "text-ink-2 hover:bg-surface-2")}
          onClick={() => { select(k); setError(""); setNotice(""); }}>{labels[k]}</button>)}
      </nav>
      {tab === "overview" && <Overview data={data} busy={busy} preview={preview} edit={() => select("income")} />}
      {tab === "log" && <Records data={data} />}
      {tab === "income" && <Settings key={data.revision} data={data} busy={busy} preview={preview}
        makeDraft={(seat: SeatId) => run(async () => setDraft(await previewCall<RecipientDraft>({ type: "draft", seat })))} />}
      {tab === "agents" && <Agents key={data.revision} data={data} busy={busy} preview={preview} stop={() => stop("disable")} />}
      {tab === "policy" && <>
        {data.grant && <Panel title="目前的授權">
          <Grant permit={data.grant} />
          {data.status !== "已撤銷" && <Button className="mt-3" variant="danger" disabled={busy} onClick={() => stop("revoke")}>撤銷營運授權</Button>}
        </Panel>}
        <Panel title={data.grant ? "更新授權" : "首次授權"}>
          <div className="space-y-4 text-sm leading-6">
            <p>先下載本次站台和收件公鑰，請兩位保管鑰持有人分別簽署。請另行核對完整指紋，30 分鐘內匯入雙簽加密封套。</p>
            <Button variant="secondary" disabled={busy} onClick={() => run(async () => {
              const out = await previewCall<{ request: PublicRequest; fingerprint: string }>({ type: "request" });
              download("borg-request.json", out.request); setFingerprint(out.fingerprint);
            })}>下載授權請求</Button>
            {fingerprint && <div>本次收件指紋<CopyValue value={fingerprint} /></div>}
            <Field label="選取已簽署的 borg-package.json" hint="不要選擇任何金鑰、錢包或未加密檔案。">
              <input className="block w-full max-w-full cursor-pointer text-sm" type="file" disabled={busy} accept="application/json,.json"
                onChange={e => {
                  const file = e.target.files?.[0]; e.target.value = "";
                  if (!file) return;
                  void run(async () => {
                    if (file.size > 24576) throw Error("BORG_PACKAGE_MISMATCH");
                    const packet = JSON.parse(await file.text()) as BorgPackage;
                    if (!packet?.permit?.proofs || !packet.request?.key || !("encrypted" in packet) ||
                        (packet.encrypted !== null && !/^[\w-]+\.\.[\w-]+\.[\w-]+\.[\w-]+$/.test(packet.encrypted)) ||
                        /"(?:d|secret|seed|privateKey|private_key|mnemonic|crypto|password)"\s*:/i.test(JSON.stringify(packet)))
                      throw Error("BORG_PACKAGE_MISMATCH");
                    const change: BorgChange = { type: "install", packet };
                    const response = await previewCall<{ digest: string }>({ type: "preview", base: data.revision, change });
                    setReview({ change, digest: response.digest });
                  });
                }} />
            </Field>
          </div>
        </Panel>
      </>}
      {data.active && data.settings?.rules.some(r => r.automatic) &&
        <div><Button size="sm" variant="danger" disabled={busy} onClick={() => stop("pause")}>暫停全部自動領獎</Button></div>}
    </>}
    {draft && data && !review && <OwnerSign draft={draft} busy={busy} preview={preview} cancel={() => setDraft(undefined)} />}
    {data && review && <Panel title={titles[review.change.type]}>
      <div className="space-y-4 break-all text-sm leading-6">
        <Summary change={review.change} data={data} />
        <div>本次核准摘要<CopyValue value={review.digest} /></div>
        {review.proposal && <Notice tone="brand">第一把已驗證。請在 {date(review.expires!)} 前用同一帳號的另一把 Passkey 確認。</Notice>}
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => approve(review)}>{review.proposal ? "用另一把 Passkey 確認" : "以 Passkey 提案"}</Button>
          <Button disabled={busy} variant="ghost" onClick={() => setReview(undefined)}>返回</Button>
        </div>
      </div>
    </Panel>}
  </AdminPage>;
}
