"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AdminLogin, adminCall, authorizedCall } from "@/components/admin-login";
import { AdminPage, AdminLoading, useConfirm } from "@/components/admin-ui";
import { CheckIcon } from "@/components/icons";
import { Badge, Button, Notice, cx, errMsg } from "@/components/ui";
import { deliverySlot } from "@/lib/activation-delivery";
import type { Topic } from "@/server/activation/approval";
import { Approval } from "./approval";
import { Rehearsal } from "./rehearsal";
import { ClientStatus, SiteDetails } from "./details";
import { download, TrialPanel } from "./pilot";
import { contentDigest, explain } from "./proof";
import { alternatives, approvalTask, canReview, date, nextTask, single, stages, topics, type Phase, type Status, type Task } from "./workflow";

const endpoint = "/api/admin/activation";
const linkStyle = "inline-flex min-h-11 items-center rounded-xl bg-brand px-4 py-2 font-medium text-white";
const smallLink = "cursor-pointer py-2 text-sm font-medium text-ink-2 hover:text-brand disabled:opacity-50";
const compactStages: Record<Phase, string> = { access: "授權", directory: "目錄", wallet: "錢包", owner: "工廠", acceptance: "登入" };

function Progress({ data: d, task }: { data: Status; task: Task }) {
  const complete: Record<Phase, boolean> = {
    access: canReview(d), directory: d.directory.installed, wallet: d.contracts.status === "enabled",
    owner: d.ownerReady, acceptance: task.action === "done",
  };
  return <ol className="flex gap-1.5 sm:gap-3" aria-label="開站進度" data-testid="pilot-progress">
    {(Object.keys(stages) as Phase[]).filter(phase => phase !== "owner" || d.web || d.pilot.active || d.owner ||
      d.lastOrderKind === "owner" || task.phase === "owner").map((phase, i) => {
      const here = phase === task.phase;
      const done = complete[phase];
      return <li key={phase} className="min-w-0 flex-1" aria-current={here ? "step" : undefined}>
        <div className={cx("h-1 rounded-full", here ? "bg-brand" : done ? "bg-ok" : "bg-line")} />
        <div className={cx("mt-2 flex items-center justify-center gap-0.5 text-sm sm:justify-start sm:gap-1.5", here ? "font-semibold text-brand" : "text-ink-2")}>
          {done ? <CheckIcon className="size-3.5 shrink-0 sm:size-4" /> : <span className="hidden text-xs tabular-nums sm:inline">0{i + 1}</span>}
          <span className="hidden sm:inline">{stages[phase]}</span>
          <span className="sm:hidden" aria-hidden>{compactStages[phase]}</span>
          <span className="sr-only sm:hidden">{stages[phase]}</span>
          <span className="sr-only">{done ? "已完成" : here ? "目前步驟" : "尚未完成"}</span>
        </div>
      </li>;
    })}
  </ol>;
}

function Current({ data, task, busy, refresh, readback }: {
  data: Status; task: Exclude<Task, { action: "approve" }>; busy: boolean; refresh: () => void; readback: () => void;
}) {
  const { action, title, hint } = task;
  const live = data.web && (action === "service" || action === "scan" || action === "sync" || action === "reload");
  const batch = data.web && data.web.kind === task.phase && action === "service" ? data.web : null;
  return <div className="grid gap-4">
    <div>
      <h2 className="text-xl font-semibold sm:text-2xl" data-testid="current-task">{title}</h2>
      <p className="mt-2 text-sm leading-6 text-ink-2">{hint}</p>
    </div>
    {batch && (batch.confirmed > 0 || batch.phase === "sending") && <div role="status" className="grid gap-2">
      <div className="flex items-baseline justify-between text-sm"><span>鏈上已確認</span>
        <span className="font-semibold tabular-nums">{batch.confirmed} / {batch.total} 筆</span></div>
      <div aria-label="已確認的交易" role="progressbar" aria-valuemin={0} aria-valuenow={batch.confirmed} aria-valuemax={batch.total}
        className="h-2 w-full overflow-hidden rounded-full bg-line">
        <div className="h-full rounded-full bg-brand" style={{ width: (100 * batch.confirmed / batch.total) + "%" }} />
      </div>
    </div>}
    {live ? <p className="text-sm text-ink-2" role="status">進度會自動更新</p> : <div>
      {action === "staff" ? <Link href="/admin/staff" className={linkStyle}>前往人員管理</Link> :
        action === "grant" ? <Button testId="pilot-export" onClick={() => download("roster", data.individual?.request ?? data.pilot.request)}>匯出名冊摘要</Button> :
        action === "clients" ? <Link href="/admin/rp" className={linkStyle}>前往機構登記</Link> :
        action === "readback" ? <Button testId="activation-readback" busy={busy} onClick={readback}>用 Passkey 核對並啟用</Button> :
        action === "reload" ? <Button onClick={() => window.location.reload()}>重新載入頁面</Button> :
        <Button busy={busy} onClick={refresh}>重新檢查進度</Button>}
    </div>}
  </div>;
}

function IssuedOrder({ data, refresh }: { data: Status; refresh: () => void }) {
  const order = data.order;
  if (data.web || !order || !canReview(data) || !data.stable.ready ||
    (order.request.body.plan.kind === "owner" ? data.ownerReady : data.contracts.revision > 0)) return null;
  return <details className="mt-4 border-t border-line pt-3 text-sm">
    <summary className="cursor-pointer font-medium text-brand">需要手動交付已核准的工單？</summary>
    <div className="mt-3 grid gap-2">
      <p>執行端已自動接收時，請勿再次交付。手動交付期限為 {date(order.decision.expires)}。</p>
      <p className="break-all font-mono text-xs text-ink-2">工單摘要 {order.decision.candidate}</p>
      <div><Button variant="secondary" onClick={() => {
        if (order.decision.expires <= Date.now()) return refresh();
        download("cafeca-order-" + order.decision.id, order);
      }}>匯出已核准工單</Button></div>
    </div>
  </details>;
}

export default function ActivationPage() {
  const [data, setData] = useState<Status>();
  const [login, setLogin] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState<Topic>();
  const focus = useRef<HTMLElement>(null);
  const confirm = useConfirm();
  const latest = useRef(0);
  const resume = useRef(false);
  const failures = useRef(0);
  const [retry, setRetry] = useState(0);
  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const state = await adminCall<Status>(endpoint);
      if (request !== latest.current) return;
      const digest = state.contracts.browser;
      if (state.web && digest && (state.contracts.status === "readback" || state.contracts.status === "scanning") &&
        (!window.__CAFECA_DEPLOYMENT__ || await contentDigest(window.__CAFECA_DEPLOYMENT__) !== digest)) {
        if (request !== latest.current) return;
        const once = "cafeca:activation:" + digest;
        if (!sessionStorage.getItem(once)) {
          sessionStorage.setItem(once, "1");
          window.location.reload();
          return;
        }
        resume.current = false;
        throw new Error("請重新載入頁面以取得本站最新的合約設定。");
      }
      if (request !== latest.current) return;
      resume.current = !!state.web && !state.ownerReady;
      failures.current = 0;
      setRetry(0);
      setData(state);
      setLogin(false);
      setError("");
    } catch (e) {
      if (request !== latest.current) return;
      const status = (e as { status?: number }).status;
      if (resume.current && (!status || status >= 500) && ++failures.current <= 6) {
        setRetry(failures.current);
        setError("正在重新連線，請稍候。系統只會重新查詢進度。");
        return;
      }
      setRetry(0);
      setData(undefined);
      if (status === 401) setLogin(true);
      else setError(failures.current > 6 ? "暫時無法連線。請重新檢查進度，先前的操作不會重送。" : errMsg(e));
    }
  }, []);
  useEffect(() => {
    const id = window.setTimeout(load, 0);
    return () => clearTimeout(id);
  }, [load]);
  useEffect(() => {
    if (!data?.web || data.websiteOnly || busy) return;
    const task = nextTask(data);
    const reviewing = (task.phase === "wallet" || task.phase === "owner") &&
      (task.action === "readback" || task.action === "approve" && data.web.phase !== "funds");
    if (!retry && !reviewing && !["service", "sync", "scan", "reload"].includes(task.action)) return;
    const check = () => { if (!document.hidden) void load(); };
    const timer = window.setTimeout(check, retry ? Math.min(retry * 1500, 10_000) : reviewing ? 12_000 : 4000);
    document.addEventListener("visibilitychange", check);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", check); };
  }, [data, busy, load, retry]);
  // Info: (20261228 - Luphia) 使用者已開啟 Passkey 提示時，稍早的背景查詢不得蓋過核准結果。
  const pendingApproval = (active: boolean) => {
    if (active) ++latest.current;
    setBusy(active);
  };
  if (login) return <AdminLogin title="開站檢查" onDone={load} />;
  if (!data) return <AdminPage title="開站檢查">{error ? <>
    <Notice tone="danger">{error}</Notice><Button onClick={load}>重新檢查</Button>
  </> : <AdminLoading variant="form" />}</AdminPage>;
  if (!data.managed) return <AdminPage title="開站檢查"><Notice>本機開發模式。請使用已核准的託管站台進行開站驗收。</Notice></AdminPage>;
  if (data.websiteOnly) return <AdminPage compact width="narrow" title="網站發布" description={data.rpId}>
    <Notice tone={data.locked || !data.audit.ok ? "danger" : undefined}>
      {data.locked || !data.audit.ok ? "網站已暫停寫入，請核對站台及稽核紀錄。" :
        "網站由 Caloud 自動發布，沿用已安裝的私密目錄。無須重新核准或上傳檔案。"}
    </Notice>
    <dl className="grid gap-3 text-sm">
      <div><dt>目前版本</dt><dd className="break-all font-mono">{data.commit}</dd></div>
      <div><dt>私密目錄</dt><dd>{data.directory.installed ? "已安裝" : "未安裝"}</dd></div>
      <div><dt>試辦身分註冊</dt><dd>{data.registration === "public-pilot" ? "開放一般訪客使用 Passkey 註冊" :
        data.registration === "syncing" ? "等待專用鏈與金鑰目錄同步" : "未開放"}</dd></div>
      <div><dt>合約設定</dt><dd>第 {data.contracts.active} 版 · 部署與交易派送已關閉</dd></div>
      <div><dt>機構登入驗收</dt><dd>已暫停</dd></div>
    </dl>
  </AdminPage>;

  const current = nextTask(data);
  const other = alternatives(data, current);
  const chosen = manual && other.includes(manual) ? manual : undefined;
  const task = chosen ? approvalTask(data, chosen) : current;
  const step = task.action === "approve" ? task.topic : task.action;
  const acceptance = task.phase === "acceptance";
  const slot = deliverySlot(step, task.phase, data.pilot.active || !!data.web);
  const proof = slot && data.deliveries?.[slot];
  const key = [data.me, data.release?.digest, step, task.phase, data.contracts.revision, data.lastOrderKind,
    proof?.state === "ready" ? proof.reference.digest : null].join("/");
  const select = (topic?: Topic) => {
    setManual(topic);
    setError("");
    focus.current?.focus();
    focus.current?.scrollIntoView({ block: "nearest" });
  };
  const refresh = async () => {
    if (busy) return;
    setBusy(true);
    try { await load(); } finally { setBusy(false); }
  };
  const verify = async (action: "readback" | "pause") => {
    if (busy) return;
    if (action === "pause" && await confirm({ title: "暫停所有機構登入？", body: "立即停止簽發與既有存取，恢復時須重做驗收。", confirmLabel: "暫停", tone: "danger" }) === false) return;
    pendingApproval(true);
    try {
      await authorizedCall(endpoint, "activation", action === "readback" ?
        { action, revision: data.contracts.revision, deployment: window.__CAFECA_DEPLOYMENT__ } : { action, epoch: data.epoch });
      setManual(undefined);
      await load();
    } catch (e) { setError(explain(errMsg(e))); } finally { setBusy(false); }
  };

  return <AdminPage compact width="narrow" title="開站檢查"
    actions={task.action === "approve" && <button type="button" disabled={busy} onClick={refresh} className={smallLink}>重新檢查</button>}
    description={<><span className="break-all">{data.rpId}</span> · {data.purpose === "pilot" ? "試辦站" : "正式站"} · {single(data) ? "一人用兩把 Passkey" : "雙人核准"}</>}>
    <Progress data={data} task={task} />
    <section ref={focus} tabIndex={-1} id={acceptance ? "acceptance" : "contracts"} aria-label="目前任務"
      className="min-w-0 scroll-mt-4 rounded-3xl border border-line bg-surface p-4 shadow-sm outline-none sm:p-7">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <Badge tone="brand">{chosen ? "其他操作" : "目前步驟"} · {stages[task.phase]}</Badge>
        {chosen ? <button className={smallLink} disabled={busy} onClick={() => select()}>返回建議步驟</button> :
          (task.phase === "wallet" || task.phase === "owner") && data.stable.ready && data.node.source === "project" &&
          <span className="flex items-center gap-1.5 text-xs text-ink-2"><span className="size-2 rounded-full bg-ok" />BORG {data.node.chainId} 已同步</span>}
      </div>
      {error && <div role="alert" className="mb-3"><Notice tone="danger">{error}</Notice></div>}
      {retry ? <p role="status" className="text-sm">先前送出的操作不會重送。</p> : task.action === "approve" ?
        <Approval key={key} poll={load} data={data} task={task} busy={busy} setBusy={pendingApproval}
          refresh={async () => { await load(); setManual(undefined); }} /> :
        task.action === "service" && data.rehearsal ?
        <Rehearsal data={data} title={task.title} hint={task.hint} busy={busy} setBusy={pendingApproval} refresh={load} /> :
        <Current data={data} task={task} busy={busy} refresh={refresh} readback={() => verify("readback")} />}
    </section>
    {acceptance && data.pilot.active && data.pilot.callbacks.length === 2 && task.action !== "done" &&
      <details className="text-sm" key={key} open={task.action === "trial"}>
        <summary className={smallLink}>{task.action === "clients" ? "核對已授權的回呼網址" : "驗收身分、活動紀錄與站外簽署草稿"}</summary>
        {task.action === "clients" ? data.pilot.callbacks.map(url => <p key={url} className="break-all font-mono text-xs">{url}</p>) :
          <TrialPanel data={data} />}
      </details>}
    <section aria-label="其他資訊" className="divide-y divide-line text-sm">
      {other.length > 0 && !chosen && <details key={key} className="group">
        <summary className={smallLink}>其他操作{data.pending.length > 1 && " · 另有待覆核提案"}</summary>
        <div className="grid justify-items-start pb-2">
          {other.map(t => <button key={t} type="button" className="py-2 text-left text-brand" disabled={busy}
            onClick={() => select(t)}>{data.pending.some(p => p.topic === t) ? "待覆核 · " : ""}
            {t === "deploy" && data.lastOrderKind ? "核對收據後續作部署工單" : topics[t]} →</button>)}
        </div>
      </details>}
      <details id={acceptance ? "contracts" : undefined}>
        <summary className={smallLink}>站台資料、部署計畫與稽核紀錄</summary>
        <div className="grid min-w-0 gap-4 py-4"><SiteDetails data={data} /><IssuedOrder data={data} refresh={refresh} /></div>
      </details>
      {(!acceptance || data.clients.length > 0) && <details id={acceptance ? undefined : "acceptance"}>
        <summary className={smallLink}>{acceptance ? "查看各機構驗收紀錄" : "私密登入驗收狀態"}</summary>
        <div className="grid min-w-0 gap-4 py-4">
          {data.pilot.active && !data.pilot.callbacks.length && <Notice>尚無獲准的 HTTPS 回呼。登記與試辦登入均關閉。</Notice>}
          {data.clients.length ? <ClientStatus data={data} /> : <p>尚未登記機構。請先完成目前的開站步驟。</p>}
        </div>
      </details>}
      {data.epoch !== undefined && <div className="flex flex-wrap items-center justify-between gap-2 pt-3">
        <span className="text-ink-2">機構登入</span>
        <Button variant="danger" size="sm" busy={busy} onClick={() => verify("pause")}>緊急停發</Button>
      </div>}
    </section>
  </AdminPage>;
}
