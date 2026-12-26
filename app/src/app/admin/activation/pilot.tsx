"use client";

import Link from "next/link";
import { useState } from "react";
import { Badge, Button, Field, Notice, Panel, errMsg, inputCls } from "@/components/ui";
import { requiredChecks } from "@/lib/acceptance";
import { registerPasskey, rpIdHash } from "@/lib/webauthn";
import type { Status } from "./page";

const format = (wei: string) => {
  const digits = wei.padStart(19, "0");
  const fraction = digits.slice(-18).replace(/0+$/, "");
  return digits.slice(0, -18) + (fraction ? "." + fraction : "");
};
function download(name: string, value: unknown) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  a.download = name + ".json";
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function PilotPanel({ data: d }: { data: Status }) {
  const p = d.pilot;
  const steps = [
    { name: "備援憑證", ok: p.credentials.length >= 2, note: p.credentials.length + " 把已驗證" },
    { name: "限時授權", ok: p.ready, note: p.ready ? "本版名冊相符" : !p.signers ? "待登記三把核准公鑰" : "待保管人雙簽" },
    { name: "私密目錄", ok: d.directory.installed, note: d.directory.installed ? "已載入" : d.directory.retry ? "需重新核准" : d.directory.operation ? "待還原核對" : "待初始化" },
    { name: "錢包與存證", ok: d.contracts.status === "enabled", note: d.contracts.status === "enabled" ? "已讀回" : "須比對鏈上設定" },
    { name: "主人合約", ok: d.ownerReady, note: d.ownerReady ? "已匯入" : d.owner ? "待重新核准" : "獨立工單" },
    { name: "登入驗收", ok: d.clients.length === 2 && d.clients.every(c => !c.expired && c.options.some(o =>
      o.scope === "openid" && o.status === "trial" && o.passed === requiredChecks("openid").length)),
      note: d.clients.length + " / 2 家登記" },
  ];
  return <Panel className="min-w-0" title="單人試辦" action={<Badge tone={p.ready ? "ok" : "warn"}>
    {p.ready ? "已授權" : p.active ? "名冊需更新" : "尚未授權"}</Badge>}>
    <ol className="grid gap-2 sm:grid-cols-3 xl:grid-cols-6" data-testid="pilot-progress">
      {steps.map((s, i) => <li key={s.name} className="rounded-xl bg-surface-2 p-3 text-sm">
        <div className="flex items-center gap-2 font-medium"><Badge tone={s.ok ? "ok" : "neutral"}>{s.ok ? "✓" : i + 1}</Badge>{s.name}</div>
        <div className="mt-2 text-xs leading-5 text-ink-2">{s.note}</div>
      </li>)}
    </ol>
    <p className="mt-3 text-sm leading-6 text-ink-2">限本站、測試鏈與指定驗收身分。用第一把 Passkey 提案，五分鐘內用另一把確認。同機保管無法證明兩人分權。</p>
    <div className="mt-3 flex flex-wrap items-center gap-3">
      {p.credentials.length < 2 && <Link className="text-sm font-semibold text-brand underline" href="/admin/staff">為自己新增備援 Passkey</Link>}
      {p.request && <Button size="sm" variant="secondary" testId="pilot-export" onClick={() => download("roster", p.request)}>匯出名冊摘要</Button>}
      <Link href="#contracts" className="text-sm text-brand underline">查看 BORG 工單</Link>
      <Link href="#acceptance" className="text-sm text-brand underline">查看登入驗收</Link>
    </div>
    {!p.ready && <div className="mt-3"><Notice tone="warn">
      {!d.setupRemoved ? "請先移除已使用的認領設定。" : !p.signers ? "請由維運人員登記合約、派送及驗收的三把獨立公鑰。" :
        p.request ? "將名冊摘要交給保管人，核對還原報告與兩張部署計畫，再簽署限時授權。" :
          "僅限原認領人。請確認只有一位管理員、角色僅管理、備援憑證均已驗證及稽核正常。"}
    </Notice></div>}
    {!!p.credentials.length && <details className="mt-3 text-sm">
      <summary className="cursor-pointer text-brand">核對已驗證的憑證摘要</summary>
      {p.credentials.map(pin => <p key={pin} className="mt-2 break-all font-mono text-xs">{pin}</p>)}
    </details>}
  </Panel>;
}

export function DeploymentPanel({ data: d }: { data: Status }) {
  const limits = d.pilot.limits;
  return <section id="contracts" className="min-w-0 scroll-mt-6">
    <Panel title="BORG 部署與配置" action={<Badge tone={d.stable.ready ? "ok" : "warn"}>{d.stable.ready ? "節點就緒" : "等待連續同步"}</Badge>}>
      <ol className="grid gap-3 text-sm leading-6 text-ink-2 md:grid-cols-3">
        <li><strong className="block text-ink">01　檢查與估算</strong>先核對現有地址、部署者 nonce 和測試網 BOLT。已有相符合約時匯入，避免重複部署。</li>
        <li><strong className="block text-ink">02　工單與派送</strong>在下方預覽並核准工單。匯出後由隔離執行器檢查簽章、治理多簽和預算，另行確認廣播。</li>
        <li><strong className="block text-ink">03　收據與讀回</strong>逐筆確認終局收據，再匯入簽署的地址清單。重啟、重掃並讀回錢包後，才處理主人合約工廠。</li>
      </ol>
      {limits && <div className="mt-4 grid min-w-0 gap-3 text-sm">
        <div className="rounded-xl bg-surface-2 p-4">
          <p className="font-semibold tabular-nums">總上限 {format(limits.limit)} BOLT · 計畫最多 {format(limits.maximum)} BOLT</p>
          <p className="mt-1 text-xs leading-5 text-ink-2">含 Paymaster 存款 {format(limits.deposit)} 和質押 {format(limits.stake)} BOLT。未分配 {format(limits.remaining)} BOLT，不自動加碼。治理採三把金鑰中兩把同意。</p>
        </div>
        {limits.orders.map(o => <details key={o.kind} className="min-w-0">
          <summary className="cursor-pointer font-medium text-brand">{o.kind === "wallet" ? "錢包與存證" : "主人合約工廠"} · {o.count} 筆 · {format(o.maximum)} BOLT</summary>
          <p className="mt-2 text-xs">nonce {o.nonce}–{o.nonce + o.count - 1} · 本金 {format(o.principal)} · 手續費上限 {format(o.fee)} BOLT</p>
          <p className="mt-1 break-all font-mono text-xs text-ink-2">{o.digest}</p>
        </details>)}
        <Notice>簽發或代送前另查營運額度。Paymaster 存款低於核准門檻時，鏈上複查會暫停服務。中斷後先查收據，禁止直接重送。</Notice>
      </div>}
    </Panel>
  </section>;
}

// Info: (20261226 - Luphia) 本機預先產生可探索的測試憑證。只匯出座標，不上傳、不建立帳號、不持久化 credential ID。
function Participants({ data }: { data: Status }) {
  const [keys, setKeys] = useState<{ qx: string; qy: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const create = async () => {
    if (busy || keys.length >= 3 || window.location.origin !== data.origin || !window.isSecureContext) return;
    setBusy(true);
    setError("");
    try {
      const name = "CAFECA 試辦 " + "ABC"[keys.length] + " · " + crypto.randomUUID().slice(0, 6);
      const k = await registerPasskey(name, name, undefined, "required");
      if (k.rpIdHash !== await rpIdHash() || keys.some(x => x.qx === k.qx && x.qy === k.qy)) throw new Error("請使用不同的本站憑證。");
      setKeys([...keys, { qx: k.qx, qy: k.qy }]);
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  return <details className="rounded-xl border border-line p-4 text-sm">
    <summary className="cursor-pointer font-medium text-brand">準備三個驗收身分 · {keys.length} / 3</summary>
    <p className="my-3 leading-6 text-ink-2">僅在專用測試裝置上依序建立 A、B、C 三把全新 Passkey。下載前請勿離開此頁。座標檔僅供本站離線建立驗收名冊，不可交給機構。</p>
    {error && <Notice tone="danger">{error}</Notice>}
    {keys.length < 3 ? <Button variant="secondary" size="sm" busy={busy} onClick={create}>建立驗收 Passkey {"ABC"[keys.length]}</Button> :
      <Button size="sm" onClick={() => download("participants", keys)}>下載三把測試公鑰</Button>}
  </details>;
}

export function TrialPanel({ data: d }: { data: Status }) {
  const [selected, setSelected] = useState("openid");
  const scope = d.pilot.scopes.includes(selected) ? selected : "openid";
  const eligible = d.pilot.ready && d.contracts.status === "enabled" && d.directory.installed;
  const options = d.clients.map(c => c.options.find(p => p.scope === scope));
  const both = eligible && d.clients.length === 2 && d.clients.every(c => !c.expired) && options.every(p => p?.binding);
  const run = both && options.every(p => p?.pilot && p.pilot === options[0]?.pilot && p.status === "trial") ? options[0]?.pilot : null;
  const active = !!run && options.every(p => p?.progress?.ready);
  const save = (target: string | null) => {
    if (!both || !d.release || !d.pilot.deadline || (target && !active)) return;
    const expires = Math.min(d.pilot.deadline, ...(target ? options.map(p => p!.expires!) : []));
    download(target ? "result" : "trial", { epoch: d.epoch ?? 0, anchor: d.anchor, release: d.release.digest, issuer: d.origin,
      keys: d.directory.keys, scope, parties: d.clients.map((c, i) => ({ id: c.id, revision: c.revision, origin: c.origin, binding: options[i]!.binding })),
      contracts: d.contracts.evidence, expires, target, pilot: target ? options[0]!.pilot : null });
  };
  return <Panel title="雙站驗收" className="min-w-0">
    <div className="grid min-w-0 gap-3 text-sm">
      <p className="leading-6 text-ink-2">每站以 A、B、C、A 依序完成四次登入，再用 A 取消一次。兩站須得到六個相異的站內代號。只在本站顯示合計，機構不得取得帳戶地址。</p>
      {d.pilot.callbacks.length === 0 ? <Notice tone="warn">尚無獲准的 HTTPS 回呼。登記與試辦登入均關閉。</Notice> :
        d.pilot.callbacks.map(url => <p key={url} className="break-all font-mono text-xs">{url}</p>)}
      {eligible && !d.pilot.cohort && d.pilot.callbacks.length === 2 && <Participants data={d} />}
      {!!d.pilot.scopes.length && <Field label="驗收範圍">
        <select className={inputCls} value={scope} onChange={e => setSelected(e.target.value)}>
          {d.pilot.scopes.map(s => <option key={s} value={s}>{s} · {requiredChecks(s).length} 項</option>)}
        </select>
      </Field>}
      {run && <div className="rounded-xl bg-surface-2 p-3">
        <p className="font-medium">本輪代號 · 兩家機構使用相同的 run</p>
        <p className="mt-1 select-all break-all font-mono text-xs">{run}</p>
        <p className="mt-2 text-xs text-ink-2">至 {new Date(Math.min(...options.map(p => p!.expires!))).toLocaleString("zh-TW", { hour12: false })}。
          {active ? "兩站已達件數門檻，驗收人員仍須核對證據。" : "完成登入與取消後請按「重新檢查」。"}</p>
      </div>}
      {both && <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={() => save(null)}>匯出雙站測試草稿</Button>
        {active && d.clients.map((c, i) => !options[i]?.passed && <Button key={c.id} size="sm" onClick={() => save(c.id)}>匯出 {c.name} 驗收草稿</Button>)}
      </div>}
      <p className="text-xs leading-5 text-ink-2">名冊有效期最多一天。另由驗收人員核對 SDK 結果與失敗案例，逐站交回已簽署的證明。每核准一家後重新匯出下一家。</p>
    </div>
  </Panel>;
}
