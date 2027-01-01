import { useState } from "react";
import { formatEther, type Address, type Hex } from "viem";
import { CopyValue } from "@/components/admin-ui";
import { Badge, Button, Field, Notice, Panel, cx, inputCls } from "@/components/ui";
import { rewardGas, type BorgChange, type BorgDashboard, type IncomeSettings, type RecipientDraft, type SeatRule } from "@/lib/borg-operations";

export type Controls = { data: BorgDashboard; busy: boolean; preview: (change: BorgChange) => void };
export const bolt = (wei: string | bigint) => formatEther(BigInt(wei)) + " BOLT";
export const date = (ms: number) => new Date(ms).toLocaleString("zh-TW", { hour12: false });
const money = "break-all text-lg font-semibold tabular-nums tracking-tight text-ink md:text-xl";
const dim = "text-sm leading-6 text-ink-2";
const kinds = { claim: "領獎", recipient: "調整收款人", deploy: "建立主人合約", execute: "主人操作" };
const states = { pending: "等待收據", confirmed: "已確認", reverted: "已回復", review: "待核對" };

export function download(name: string, content: unknown) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: "application/json" }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

export function Overview({ data: d, busy, preview, edit }: Controls & { edit: () => void }) {
  const pending = d.seats.reduce((n, s) => n + BigInt(s.pendingWei), 0n);
  const earned = Object.values(d.totals).reduce((n, v) => n + BigInt(v.receivedWei), 0n);
  const fees = Object.values(d.totals).reduce((n, v) => n + BigInt(v.feeWei), 0n);
  const summary = [
    ["待領獎勵", pending, "已結算，尚未領取"],
    ["已領獎勵", earned, "所有收款帳戶的入帳總額"],
    ["領獎手續費", fees, "包含其他付款人觸發的領獎"],
  ] as const;
  return <>
    <div className="grid gap-3 md:grid-cols-3">{summary.map(([title, amount, desc]) =>
      <Panel key={title}>
        <div className="mb-2 text-sm text-ink-2">{title}</div>
        <div className={money}>{bolt(amount)}</div>
        <div className="mt-1 text-xs text-ink-3">{desc}</div>
      </Panel>)}</div>
    <div className={dim}>入帳統計至第 {d.scanned.toLocaleString()} 塊，待領依最新確認區塊。只計有收據的領獎，不含出塊優先費。{d.scanned < d.height && "歷史仍在同步，累計金額尚未完整。"}</div>
    <Panel title="入帳趨勢" action={<Button variant="ghost" size="sm" disabled={busy || d.scanned !== d.height}
      onClick={() => download("borg-income-" + d.scanned + ".json", {
        chainId: d.binding.chainId, genesis: d.binding.genesis, height: d.height, hash: d.hash, checkedAt: d.checkedAt,
        timeZone: "Asia/Taipei", unit: "wei", totals: d.totals, periods: d.periods, seats: d.seats,
        recentPayouts: d.payouts, recentPayments: d.payments,
      })}>下載統計</Button>}>
      <div className="grid gap-3 sm:grid-cols-3">
        {d.periods.map(p => <div key={p.days} className="rounded-xl bg-surface-2 p-3">
          <h3 className={dim}>{p.days === 1 ? "今日" : `近 ${p.days} 日`} · {p.count} 次</h3>
          <div className={money}>{bolt(p.receivedWei)}</div>
          <p className="mt-1 break-all text-xs text-ink-2">領獎費 {bolt(p.feeWei)}</p>
        </div>)}
      </div>
      <p className="mt-2 text-xs leading-5 text-ink-3">依台灣時間統計，含今日。領獎費由交易發起人支付，與收款帳戶分開計算。</p>
    </Panel>
    <div className="grid gap-3 lg:grid-cols-2">{d.seats.map(row => {
      const id = row.seat, rule = d.settings?.rules.find(r => r.seat === id);
      const match = row.recipient === rule?.recipient;
      const canClaim = match && row.active && rule && BigInt(row.pendingWei) >= BigInt(rule.minimumWei) &&
        !d.disabled && d.payerNonce !== null && d.scanned === d.height;
      const label = !row.active ? "席位停用" : !rule ? "僅查看" : !match ? "待更新收款人" :
        d.automaticHeld && rule.automatic ? "自動領獎暫停" : rule.automatic ? "自動領獎" : "手動領獎";
      return <Panel key={id} title={`驗證席 ${id}`} action={<Badge tone={label === "自動領獎" ? "ok" : rule && !match ? "warn" : "neutral"}>{label}</Badge>}>
        <div className="mb-3 grid grid-cols-2 gap-3">
          <div><p className={dim}>待領</p><div className={money}>{bolt(row.pendingWei)}</div></div>
          <div><p className={dim}>累計已領 · {d.totals[id].count} 次</p><div className={money}>{bolt(d.totals[id].receivedWei)}</div></div>
        </div>
        <div className="border-t border-line pt-3">
          <p className={dim}>鏈上收款帳戶</p><CopyValue value={row.recipient} />
          {rule && !match && <><p className={dim}>指定帳戶，尚未生效</p><CopyValue value={rule.recipient} /></>}
          {rule && <p className="mt-2 break-all text-xs text-ink-3">領獎門檻 {bolt(rule.minimumWei)} · 累計領獎費 {bolt(d.totals[id].feeWei)}</p>}
        </div>
        {d.active && d.grant?.seats.includes(id) && <div className="mt-4 flex flex-wrap gap-2">
          {rule && match && <Button size="sm" disabled={busy || !canClaim}
            onClick={() => preview({ type: "claim", seat: id, recipient: row.recipient, nonce: d.payerNonce! })}>核對第 {id} 席領獎</Button>}
          <Button variant="secondary" size="sm" onClick={edit}>設定收款與門檻</Button>
        </div>}
      </Panel>;
    })}</div>
  </>;
}

export function Costs({ data: d }: { data: BorgDashboard }) {
  const g = d.grant;
  if (!g || !d.settings) return null;
  return <Panel title="手續費預算">
    <div className="grid gap-3 break-all text-sm leading-6 sm:grid-cols-2">
      <div>代付帳戶<CopyValue value={g.payer} /><p>可用餘額 {d.balanceWei === null ? "待查" : bolt(d.balanceWei)}</p></div>
      <div><p>近 24 小時 {bolt(d.paidTodayWei)} / {bolt(d.settings.dailyWei)}</p>
        <p>已付 {bolt(d.settledTodayWei)} · 預留 {bolt(d.reservedWei)}</p>
        <p>本期授權 {bolt(d.committedWei)} / {bolt(g.maxTotalWei)}</p>
        <p>單次領獎上限 {bolt(BigInt(d.settings.maxFeePerGasWei) * rewardGas)}</p></div>
    </div>
    {d.baseWei !== null && <p className="mt-2 break-all text-sm">區塊基礎費 {d.baseWei} wei / gas · 設定優先費 {d.settings.priorityWei} wei / gas
      {BigInt(d.baseWei) + BigInt(d.settings.priorityWei) > BigInt(d.settings.maxFeePerGasWei) && " · 合計超出費率上限，暫停送出"}</p>}
    <p className="mt-2 text-xs leading-5 text-ink-3">合計本站發起的代理代送、領獎與收款變更。未決交易按上限預留，確認後按實付計算。收款變更由驗證席擁有人付費。</p>
  </Panel>;
}

export function Settings({ data: d, busy, preview, makeDraft }: Controls & { makeDraft: (seat: SeatRule["seat"]) => void }) {
  const [form, set] = useState<IncomeSettings>(d.settings!);
  if (!form || !d.grant) return <Notice>請先取得營運授權。</Notice>;
  const change = (id: SeatRule["seat"], next?: SeatRule) => set({
    ...form, rules: [...form.rules.filter(r => r.seat !== id), ...(next ? [next] : [])].sort((a,b) => a.seat - b.seat),
  });
  return <>
    <Costs data={d} />
    <Panel title="費率與檢查頻率">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="每 gas 總上限（wei）" hint={`授權上限 ${d.grant.maxFeePerGasWei}`}>
          <input inputMode="numeric" className={inputCls} value={form.maxFeePerGasWei} onChange={e => set({ ...form, maxFeePerGasWei: e.target.value })} />
        </Field>
        <Field label="每 gas 優先費（wei）" hint="包含在每 gas 總上限內">
          <input inputMode="numeric" className={inputCls} value={form.priorityWei} onChange={e => set({ ...form, priorityWei: e.target.value })} />
        </Field>
        <Field label="24 小時上限（wei）" hint={`授權上限 ${bolt(d.grant.maxDailyWei)}`}>
          <input inputMode="numeric" className={inputCls} value={form.dailyWei} onChange={e => set({ ...form, dailyWei: e.target.value })} />
        </Field>
        <Field label="檢查間隔（分鐘）" hint="1 至 1440 分鐘，每輪最多領一次">
          <input type="number" min="1" max="1440" className={inputCls} value={form.intervalMinutes || ""} onChange={e => set({ ...form, intervalMinutes: Number(e.target.value) })} />
        </Field>
      </div>
    </Panel>
    {d.grant.seats.length > 0 && <Notice>勾選席位並指定收款帳戶。若與鏈上不同，請先儲存設定，再取得擁有人的簽章。鏈上確認後才可領獎。</Notice>}
    {d.grant.seats.map(id => {
      const live = d.seats.find(r => r.seat === id)!;
      const rule = form.rules.find(r => r.seat === id);
      const target = d.settings?.rules.find(r => r.seat === id)?.recipient;
      const recipients = d.grant!.recipients;
      return <Panel key={id}>
        <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={!!rule}
          onChange={e => change(id, e.target.checked ? { seat: id, automatic: false,
            recipient: recipients.includes(live.recipient) ? live.recipient : recipients[0],
            minimumWei: String(BigInt(d.grant!.maxFeePerGasWei) * rewardGas + 1n) } : undefined)} />
          管理第 {id} 席</label>
        <p className="mt-3 text-xs text-ink-3">目前鏈上收款帳戶</p><CopyValue value={live.recipient} />
        {rule && <div className="mt-4 space-y-4">
          <Field label={`第 ${id} 席指定收款帳戶`}>
            <select className={cx(inputCls, "max-w-full font-mono text-xs")} value={rule.recipient}
              onChange={e => change(id, { ...rule, recipient: e.target.value as Address, automatic: false })}>
              {recipients.map(a => <option key={a}>{a}</option>)}
            </select>
          </Field>
          {live.recipient !== rule.recipient && <div><p className={dim}>指定收款帳戶全文</p><CopyValue value={rule.recipient} /></div>}
          <Field label="最低待領金額（wei）" hint={/^[1-9]\d{0,37}$/.test(rule.minimumWei) ? bolt(rule.minimumWei) : "請輸入正整數"}>
            <input inputMode="numeric" className={inputCls} value={rule.minimumWei} onChange={e => change(id, { ...rule, minimumWei: e.target.value })} />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={rule.automatic} disabled={live.recipient !== rule.recipient || !live.active}
              onChange={e => change(id, { ...rule, automatic: e.target.checked })} />第 {id} 席達標自動領獎
          </label>
          {live.recipient !== rule.recipient && <Notice tone="warn">變更會影響往後的獎勵及出塊優先費。核對完整地址後，再由驗證席擁有人簽署。</Notice>}
          {live.recipient !== rule.recipient && target === rule.recipient && <Button disabled={busy || d.disabled || JSON.stringify(form) !== JSON.stringify(d.settings)}
            variant="secondary" onClick={() => makeDraft(id)}>取得第 {id} 席收款變更單</Button>}
        </div>}
      </Panel>;
    })}
    <Button disabled={busy || d.disabled} onClick={() => preview({ type: "settings", settings: form })}>核對費用與領獎設定</Button>
  </>;
}

export function OwnerSign({ draft, preview, busy, cancel }: Pick<Controls, "preview" | "busy"> & { draft: RecipientDraft; cancel: () => void }) {
  const [raw, set] = useState("");
  return <Panel title={`第 ${draft.seat} 席收款變更`}>
    <div className="space-y-3 text-sm leading-6">
      <p>目前帳戶</p><CopyValue value={draft.previous} />
      <p>新收款帳戶</p><CopyValue value={draft.recipient} />
      <p>驗證席擁有人兼付款人</p><CopyValue value={draft.from} />
      <p>序號 {draft.nonce} · 零轉帳 · 手續費最多 {bolt(BigInt(draft.gas) * BigInt(draft.maxFeePerGasWei))}</p>
      <Button variant="secondary" onClick={() => download("borg-recipient.json", draft)}>下載公開變更單</Button>
      <p>請擁有人使用自己的簽署工具核對並簽名，保留私鑰。收到簽署結果後在下方貼入，勿提供密碼或金鑰。</p>
      <Field label="已簽署的 EIP-1559 交易"><textarea className={cx(inputCls, "h-24 py-2 font-mono text-xs")}
        autoComplete="off" value={raw} onChange={e => set(e.target.value.trim())} /></Field>
      <div className="flex flex-wrap gap-2"><Button disabled={busy || !/^0x02(?:[a-f0-9]{2}){60,512}$/.test(raw)}
        onClick={() => preview({ type: "recipient", draft, raw: raw as Hex })}>核對收款交易</Button>
        <Button variant="ghost" onClick={cancel}>返回設定</Button></div>
    </div>
  </Panel>;
}

export function Records({ data: d }: { data: BorgDashboard }) {
  return <>
    <Costs data={d} />
    <Panel title="本站最近 50 筆操作">
      {!d.payments.length && <p className={dim}>尚未由本站送出營運交易。</p>}
      {d.payments.map(p => <div key={p.tx} className="space-y-1 border-t border-line py-3 text-sm">
        <p>{kinds[p.kind]} {p.seat && `· 第 ${p.seat} 席`} · {states[p.status]} · {date(p.at)}</p>
        <p className="break-all">{p.feeWei ? "實付 " + bolt(p.feeWei) : "預留 " + bolt(p.limitWei)} · 序號 {p.nonce}</p>
        {p.block !== undefined && <p>確認區塊 {p.block}{p.amountWei && " · 領取 " + bolt(p.amountWei)}</p>}
        {p.recipient && <><p className={dim}>收款人</p><CopyValue value={p.recipient} /></>}
        <p className={dim}>付款人</p><CopyValue value={p.payer} />
        <p className={dim}>交易雜湊</p><CopyValue value={p.tx} />
      </div>)}
    </Panel>
    <Panel title="最近 50 筆獎勵入帳">
      {!d.payouts.length && <p className={dim}>已掃描的區塊內沒有領獎紀錄。</p>}
      {d.payouts.map((p, i) => <div key={p.tx + i} className="space-y-1 border-t border-line py-3 text-sm">
        <p>第 {p.seat} 席 · 區塊 {p.block} · {date(p.at)}</p>
        <p className="break-all">{bolt(p.amountWei)} · 領獎費 {bolt(p.feeWei)}</p>
        <p className={dim}>收款人</p><CopyValue value={p.recipient} />
        <p className={dim}>付款人</p><CopyValue value={p.payer} />
        <p className={dim}>交易雜湊</p><CopyValue value={p.tx} />
      </div>)}
    </Panel>
  </>;
}
