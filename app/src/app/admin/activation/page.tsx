"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AdminLogin, adminCall, authorizedCall } from "@/components/admin-login";
import { AdminPage, AdminSection, AdminLoading, AdminStat, useConfirm } from "@/components/admin-ui";
import { Badge, Button, Notice, Panel, errMsg } from "@/components/ui";
import type { activationStatus } from "@/server/activation/console";
import { requiredChecks } from "@/lib/acceptance";
import { Approval } from "./approval";
import { DeploymentPanel, PilotPanel, TrialPanel } from "./pilot";

export type Status = Awaited<ReturnType<typeof activationStatus>>;
const endpoint = "/api/admin/activation";
const date = (at?: number) => at ? new Date(at).toLocaleString("zh-TW", { hour12: false }) : "—";
const states: Record<string, string> = {
  unconfigured: "尚未配置", loading: "等待重啟", stale: "需重新核准", paused: "已暫停", scanning: "重掃中",
  readback: "待讀回確認", enabled: "已讀回", closed: "未開放", trial: "僅驗收", approved: "已核准",
};

function Detail({ label, value }: { label: string; value?: string | number | null }) {
  return <div className="grid min-w-0 gap-1 border-b border-line py-2 last:border-0 sm:grid-cols-[9rem_minmax(0,1fr)]">
    <dt className="text-sm text-ink-2">{label}</dt>
    <dd className="break-all font-mono text-xs leading-5">{value ?? "尚缺資料"}</dd>
  </div>;
}

function Overview({ data: d }: { data: Status }) {
  const n = d.node.source === "project" ? d.node : null;
  const signed = d.roster.filter(p => p.approved && p.devices >= 2).length;
  const ready = d.stable.ready;
  const single = d.pilot.eligible && (d.pilot.active || (!d.release && d.roster.length === 1));
  const unready = single && d.pilot.credentials.length < 2 ? "先在本人名下新增並驗證備援 Passkey" :
    single && !d.pilot.ready ? "請完成下方單人試辦授權" : !single && d.roster.length < 2 ? "邀請另一位管理員" : !single && d.roster.filter(p => p.devices >= 2).length < 2 ?
    "請兩位管理員各自完成備援裝置驗證" : !d.setupRemoved ? "請維運人員移除已使用的認領碼設定" :
    !d.release || signed < (single ? 1 : 2) ? "請保管人核准本版發布紀錄和人員名冊" : !d.directory.installed ?
      d.directory.retry ? "請以原金鑰版本摘要重新核准未安裝的目錄" :
      d.directory.operation ? "等待停機核對備份並建立目錄" : "備妥私密目錄金鑰的版本摘要" :
      !ready ? "等待專案節點持續同步五分鐘" : d.contracts.status !== "enabled" ?
        "核對合約地址、權限和載入版本" : d.clients.length < 2 ? "登記兩個獨立驗收來源" : "檢視各機構的驗收範圍";
  return <>
    <Panel>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="break-all text-lg font-semibold">{d.rpId}</h2><Badge tone="brand">{d.environment}</Badge>
        <Badge tone={d.purpose === "pilot" ? "warn" : "neutral"}>{d.purpose === "pilot" ? "隔離試辦" : "正式用途"}</Badge>
        <Badge>{single ? d.pilot.ready ? "單人雙憑證" : "單人待授權" : "雙人核准"}</Badge>
      </div>
      <p className="mt-2 text-sm leading-6 text-ink-2">{d.purpose === "pilot" && "此來源僅限指定驗收身分，Passkey 綁定目前完整網域。"}{unready}。</p>
      <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm font-medium text-brand">
        <Link href="/admin/staff">人員與裝置 →</Link><Link href="/admin/contracts">合約地址 →</Link>
        <Link href="/admin/rp">登記機構 →</Link><Link href="/admin/borg">主人合約 →</Link>
      </div>
    </Panel>
    <div className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4">
      <AdminStat compact label="管理名冊" value={signed + " 人"} sub="已核准並備援" />
      <AdminStat compact label="BORG" value={ready ? "同步正常" : "待確認"} sub={n?.height ? "高度 " + n.height : "缺少專案節點佐證"} />
      <AdminStat compact label="私密目錄" value={d.directory.installed ? "已載入" : d.directory.retry ? "需重新核准" : d.directory.operation ? "待安裝" : "未建立"} sub={d.clients.length + " 家登記機構"} />
      <AdminStat compact label="合約設定" value={states[d.contracts.status]} sub={"儲存 v" + d.contracts.revision + " · 程序 v" + d.contracts.active} />
    </div>
    {single && <PilotPanel data={d} />}
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      <Panel title="管理員與備援" className="min-w-0">
        <ul className="divide-y divide-line">
          {d.roster.map(p => <li className="py-2 text-sm" key={p.id}>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <strong className="break-all">{p.label}{p.id === d.me && "（我）"}</strong>
              <Badge tone={p.devices > 1 && p.approved ? "ok" : "warn"}>{p.devices} 把已驗證 · {p.approved ? "名冊相符" : "待列入名冊"}</Badge>
            </div>
            <div className="mt-1 break-all font-mono text-xs text-ink-3">{p.fingerprint}</div>
          </li>)}
        </ul>
        <p className="mt-2 text-xs text-ink-2">保管人應分別核對本人及裝置指紋。變更角色或裝置後須重新確認名冊。</p>
      </Panel>
      <Panel title="自有節點與合約" className="min-w-0">
        <dl>
          <Detail label="連續同鏈比對" value={d.stable.checkedAt ? d.stable.seconds + " 秒 · " + date(d.stable.checkedAt) : "缺少佐證，需連續 300 秒"} />
          <Detail label="最終高度 / 歷史基底" value={n?.finalized ? n.finalized + " / " + n.historyBase : null} />
          <Detail label="同儕 / 區塊年齡" value={n?.peers ? n.peers + " / " + n.ageSeconds + " 秒" : null} />
          <Detail label="金鑰重掃高度" value={d.contracts.height} />
          <Detail label="錢包核心" value={d.contracts.wallet ? "已載入" : "尚未載入"} />
          <Detail label="主人合約工廠" value={d.owner} />
        </dl>
      </Panel>
    </div>
    <Panel>
      <details>
        <summary className="cursor-pointer font-medium text-brand">站台、備份及版本證據</summary>
        <dl className="mt-3">
          <Detail label="站台來源" value={d.origin} /><Detail label="專案" value={d.project} />
          <Detail label="掛載 / 世代" value={d.volume + " / " + d.generation} />
          <Detail label="站台指紋" value={d.anchor} /><Detail label="信任設定摘要" value={d.trust} />
          <Detail label="提交" value={d.commit} /><Detail label="映像摘要" value={d.release?.image} />
          <Detail label="Compose 摘要" value={d.release?.compose} /><Detail label="Runner 摘要" value={d.release?.runner} />
          <Detail label="發布摘要" value={d.release?.digest} /><Detail label="核准截止" value={date(d.release?.expires)} />
          <Detail label="還原報告摘要" value={d.release?.restore} />
          <Detail label="目前快照" value={d.snapshot} /><Detail label={"稽核鏈 · " + d.audit.count + " 筆"} value={d.audit.ok ? d.audit.head : "驗證失敗"} />
          <Detail label="驗收序號" value={d.epoch ?? 0} />
          <Detail label="目錄操作" value={d.directory.operation} /><Detail label="金鑰版本摘要" value={d.directory.keys} />
          <Detail label="合約證據" value={d.contracts.evidence} />
          {d.contracts.history.map(h => <Detail key={h.revision} label={"合約歷史 v" + h.revision} value={h.digest} />)}
        </dl>
        <p className="mt-3 text-sm text-ink-2">快照與稽核會隨操作變動。安裝前需在停止所有寫入後重新核對。歷史版本須另行查核及提案。</p>
      </details>
    </Panel>
  </>;
}

function ClientStatus({ data }: { data: Status }) {
  return <div className="grid min-w-0 gap-4 lg:grid-cols-2">
    {data.clients.map(c => <Panel key={c.id} title={c.name} className="min-w-0">
      <p className="break-all text-sm">{c.origin} · v{c.revision}</p>
      <p className="mt-1 text-xs text-ink-3">網域效期至 {date(c.expires)}</p>
      <ul className="mt-3 divide-y divide-line">
        {c.options.map(p => <li key={p.scope} className="py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-xs">{p.scope}</span>
            <Badge tone={p.status === "approved" ? "ok" : p.status === "closed" ? "neutral" : "warn"}>
              {c.expired ? "網域已過期" : states[p.status]}
            </Badge>
          </div>
          {p.expires && <p className="mt-1 text-xs text-ink-2">通過 {p.passed} / {requiredChecks(p.scope).length} 項 · 至 {date(p.expires)}</p>}
          {data.pilot.active && p.progress && <p className="mt-2 text-xs leading-5 text-ink-2">
            兌換 {p.progress.total} / 4 · 身分 {p.progress.distinct} / 3 · 取消 {p.progress.cancelled} / 1
            {p.progress.ready && " · 流程件數足夠"}
          </p>}
          {p.report && <p className="mt-1 break-all font-mono text-xs text-ink-3">報告 {p.report}</p>}
        </li>)}
      </ul>
      <details className="mt-2">
        <summary className="cursor-pointer text-sm text-brand">驗收資料</summary>
        <dl><Detail label="客戶端代號" value={c.id} />{c.options.map(p =>
          <Detail key={p.scope} label={p.scope} value={p.binding ? [p.binding, p.pilot].filter(Boolean).join(" · ") : "需有效調閱協議"} />)}</dl>
      </details>
    </Panel>)}
  </div>;
}

export default function ActivationPage() {
  const [data, setData] = useState<Status>();
  const [login, setLogin] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const load = useCallback(async () => {
    try { setData(await adminCall<Status>(endpoint)); setLogin(false); setError(""); }
    catch (e) { if ((e as { status?: number }).status === 401) setLogin(true); else setError(errMsg(e)); }
  }, []);
  useEffect(() => {
    const id = window.setTimeout(load, 0);
    return () => clearTimeout(id);
  }, [load]);
  if (login) return <AdminLogin title="開站檢查" onDone={load} />;
  if (!data) return <AdminPage title="開站檢查">{error ? <Notice tone="danger">{error}</Notice> : <AdminLoading variant="cards" />}</AdminPage>;
  const verify = async (action: "readback" | "pause") => {
    if (action === "pause" && !await confirm({ title: "暫停所有機構登入？", body: "立即停止簽發與既有存取，恢復時須重做驗收。", confirmLabel: "暫停", tone: "danger" })) return;
    setBusy(true);
    try {
      await authorizedCall(endpoint, "activation", action === "readback" ?
        { action, revision: data.contracts.revision, deployment: window.__CAFECA_DEPLOYMENT__ } : { action, epoch: data.epoch });
      await load();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <AdminPage title="開站檢查" description="所有核准都只適用於目前站台、發布版本及指定用途。" width="wide"
      actions={<Button size="sm" variant="secondary" onClick={load}>重新檢查</Button>}>
      {error && <Notice tone="danger">{error}</Notice>}
      {!data.managed ? <Notice>本機開發模式。請使用已核准的託管站台進行開站驗收。</Notice> : <>
        <Overview data={data} />
        <DeploymentPanel data={data} />
        {data.contracts.status === "loading" && <Notice tone="warn">
          {data.contracts.automatic ? "設定已儲存，等待監督程序重啟。請重新載入整個頁面。" : "設定已儲存。請維運人員重啟單一服務後再重新載入此頁。"}
        </Notice>}
        {["scanning", "readback"].includes(data.contracts.status) && <Panel title="確認已載入的錢包版本">
          <p className="mb-3 text-sm text-ink-2">重新載入整個頁面後，用 Passkey 比對瀏覽器、執行程序和最新鏈上權限。</p>
          <Button busy={busy} onClick={() => verify("readback")}>核對並啟用已批准的設定</Button>
        </Panel>}
        <Approval data={data} refresh={load} />
        <div id="acceptance" className="scroll-mt-6">
          {data.pilot.eligible && !data.release && <Notice>取得試辦授權前，雙站登入僅可準備驗收流程。</Notice>}
          {data.pilot.active && <TrialPanel data={data} />}
        </div>
        <AdminSection title="私密登入驗收" description="逐機構、逐範圍判定。實名或收據未通過時，原請求會被拒絕。"
          action={data.epoch !== undefined && <Button variant="danger" size="sm" busy={busy} onClick={() => verify("pause")}>緊急停發</Button>}>
          {data.clients.length ? <ClientStatus data={data} /> : <Notice>尚無啟用中的機構。請先建立私密目錄，再登記兩個獨立的 HTTPS 來源。</Notice>}
        </AdminSection>
      </>}
    </AdminPage>
  );
}
