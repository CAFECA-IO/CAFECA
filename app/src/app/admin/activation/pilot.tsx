"use client";

import { useState } from "react";
import { Badge, Button, Field, Notice, Panel, errMsg, inputCls } from "@/components/ui";
import { requiredChecks } from "@/lib/acceptance";
import { registerPasskey, rpIdHash } from "@/lib/webauthn";
import { bolt, type Status } from "./workflow";


export function download(name: string, value: unknown) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  a.download = name + ".json";
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function DeploymentPanel({ data: d }: { data: Status }) {
  const limits = d.pilot.limits;
  return <section className="min-w-0 scroll-mt-6">
    <Panel title="BORG 部署與配置" action={<Badge tone={d.stable.ready ? "ok" : "warn"}>{d.stable.ready ? "節點就緒" : "等待連續同步"}</Badge>}>
      {limits && <div className="mt-4 grid min-w-0 gap-3 text-sm">
        <div className="rounded-xl bg-surface-2 p-4">
          <p className="font-semibold tabular-nums">總上限 {bolt(limits.limit)} BOLT · 計畫最多 {bolt(limits.maximum)} BOLT</p>
          <p className="mt-1 text-xs leading-5 text-ink-2">含 Paymaster 存款 {bolt(limits.deposit)} 和質押 {bolt(limits.stake)} BOLT。{limits.claimFee && <>另預留一次領獎費 {bolt(limits.claimFee)} BOLT。</>}未分配 {bolt(limits.remaining)} BOLT，不自動加碼。治理採三把金鑰中兩把同意。</p>
        </div>
        {limits.orders.map(o => <details key={o.kind} className="min-w-0">
          <summary className="cursor-pointer font-medium text-brand">{o.kind === "wallet" ? "錢包與存證" : "主人合約工廠"} · {o.count} 筆 · {bolt(o.maximum)} BOLT</summary>
          <p className="mt-2 text-xs">nonce {o.nonce}–{o.nonce + o.count - 1} · 本金 {bolt(o.principal)} · 手續費上限 {bolt(o.fee)} BOLT</p>
          <p className="mt-1 break-all font-mono text-xs text-ink-2">計畫摘要 {o.digest}</p>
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
  const [selected, setSelected] = useState(() => d.pilot.scopes.find(s => !d.clients.every(c => c.options.some(o =>
    o.scope === s && o.status === "trial" && o.passed === requiredChecks(s).length))) ?? "openid");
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
      {d.pilot.scopes.length > 1 && <Field label="驗收範圍">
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
