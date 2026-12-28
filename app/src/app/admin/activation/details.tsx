import Link from "next/link";
import { Badge, Button, Panel } from "@/components/ui";
import { requiredChecks } from "@/lib/acceptance";
import { DeploymentPanel, download } from "./pilot";
import { date, type Status } from "./workflow";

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

export function SiteDetails({ data: d }: { data: Status }) {
  const n = d.node.source === "project" ? d.node : null;
  return <>
    <div className="flex flex-wrap gap-4 text-sm font-medium text-brand">
      <Link href="/admin/staff">人員與裝置 →</Link><Link href="/admin/contracts">合約地址 →</Link>
      <Link href="/admin/rp">登記機構 →</Link><Link href="/admin/borg">主人合約 →</Link>
    </div>
    {d.pilot.eligible && <Panel title="單人試辦">
      <p className="text-sm leading-6 text-ink-2">僅限本站、測試鏈與指定驗收身分。兩把 Passkey 由同一人使用，無法證明有兩人分權。</p>
      {d.pilot.credentials.map(pin => <p key={pin} className="mt-2 break-all font-mono text-xs">{pin}</p>)}
      {!d.web && d.pilot.request && d.pilot.ready && <Button className="mt-3" size="sm" variant="secondary"
        onClick={() => download("roster", d.pilot.request)}>匯出名冊摘要</Button>}
    </Panel>}
    <DeploymentPanel data={d} />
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
          <Detail label="BORG 鏈 ID" value={n?.chainId} />
          <Detail label="創世區塊" value={n?.genesisHash} />
          <Detail label="合約狀態" value={states[d.contracts.status]} />
          <Detail label="版本" value={"儲存 v" + d.contracts.revision + " · 程序 v" + d.contracts.active} />
          <Detail label="連續同鏈比對" value={d.stable.checkedAt ? d.stable.seconds + " 秒 · " + date(d.stable.checkedAt) : "缺少佐證，需連續 300 秒"} />
          <Detail label="最終高度 / 歷史基底" value={n?.finalized ? n.finalized + " / " + n.historyBase : null} />
          <Detail label="同儕 / 區塊年齡" value={n?.peers ? n.peers + " / " + n.ageSeconds + " 秒" : null} />
          <Detail label="金鑰重掃高度" value={d.contracts.height} />
          <Detail label="錢包核心" value={d.contracts.wallet ? "已載入" : "尚未載入"} />
          <Detail label="主人合約工廠" value={d.owner} />
        </dl>
      </Panel>
    </div>
    <Panel title="站台、備份及版本證據">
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
          <Detail label="私密目錄" value={d.directory.installed ? "已載入" : d.directory.operation ? "待安裝" : "尚未建立"} />
          <Detail label="目錄操作" value={d.directory.operation} /><Detail label="金鑰版本摘要" value={d.directory.keys} />
          <Detail label="合約證據" value={d.contracts.evidence} />
          {d.contracts.history.map(h => <Detail key={h.revision} label={"合約歷史 v" + h.revision} value={h.digest} />)}
        </dl>
        <p className="mt-3 text-sm text-ink-2">快照與稽核會隨操作變動。安裝前需在停止所有寫入後重新核對。歷史版本須另行查核及提案。</p>
    </Panel>
  </>;
}

export function ClientStatus({ data }: { data: Status }) {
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
