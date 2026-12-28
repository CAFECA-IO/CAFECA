"use client";

import { useEffect, useRef, useState } from "react";
import { adminCall, authorizedCall } from "@/components/admin-login";
import { useConfirm } from "@/components/admin-ui";
import { CheckIcon, PasskeyIcon } from "@/components/icons";
import { Button, Field, Notice, cx, errMsg, inputCls } from "@/components/ui";
import { deliverySlot } from "@/lib/activation-delivery";
import { PILOT_CHAIN } from "@/lib/config";
import { Available, FundingStep } from "./funding";
import type { Topic } from "@/server/activation/approval";
import { checkPreview, contentDigest, example, explain, readProof } from "./proof";
import { bolt, canReview, date, stages, topics, type Preview, type Status, type Task } from "./workflow";

const endpoint = "/api/admin/activation";
type Result = { approved: boolean; automatic: boolean; revision?: number; pending?: Status["pending"][number] };
type Selection = { name: string; candidate: unknown };
type Checked = Selection & { view: Preview; proposal?: string };
type RequestTask = Extract<Task, { action: "approve" }>;

const guidance: Record<Topic, string> = {
  directory: "請填入維運人員提供的 64 碼金鑰版本摘要。核准後由維運人員備份並安裝。",
  deploy: "CAFECA 已備妥部署工單。請先核對交易與費用，再用 Passkey 核准。",
  import: "已收到錢包部署結果。請核對鏈上合約、地址和治理權限。",
  borg: "已收到工廠部署結果。請核對地址和權限，再確認匯入。",
  pilot: "選取驗收人員簽署的雙站測試證明。只允許指定測試身分登入。",
  private: "選取一家機構的簽署報告。請核對機構、範圍及期限。",
};

function Countdown({ until }: { until: number }) {
  const [seconds, setSeconds] = useState<number>();
  useEffect(() => {
    function tick() { setSeconds(Math.max(0, Math.ceil((until - Date.now()) / 1000))); }
    tick();
    const interval = window.setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [until]);
  return <span role="timer" className="font-semibold tabular-nums">
    {seconds === 0 ? "提案已過期" : seconds === undefined ? "等候確認" :
      "剩餘 " + Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0")}
  </span>;
}

function Upload({ name, expected, busy, onFile }: {
  name?: string; expected: string; busy: boolean; onFile: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return <div className="grid min-w-0 gap-3">
    <input type="file" aria-label="選擇公開證明" ref={input} accept=".json,application/json" disabled={busy} hidden
      onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFile(f); }} />
    <div onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); setOver(false); if (!busy && e.dataTransfer.files.length === 1) onFile(e.dataTransfer.files[0]); }}
      className={cx("flex min-w-0 flex-col items-center gap-3 rounded-2xl border border-dashed p-6 text-center",
        over ? "border-brand bg-brand-bg" : "border-brand/35 bg-surface-2")}>
      <div className="grid size-11 place-items-center rounded-xl bg-brand-bg text-brand">
        {name ? <CheckIcon className="size-6" /> : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"
          strokeLinecap="round" strokeLinejoin="round" className="size-6" aria-hidden>
          <path d="M5 20h14a1 1 0 0 0 1-1v-5M4 14v5a1 1 0 0 0 1 1M12 15V3m-5 5 5-5 5 5" />
        </svg>}
      </div>
      <div className="max-w-full">
        <div className="break-all font-mono text-base font-semibold">{name || expected}</div>
        <p className="mt-1 text-sm text-ink-2">{name ? "已在本機選取，尚未送出" : "將公開 JSON 檔拖到這裡，或從裝置選取"}</p>
      </div>
      <Button testId="choose-proof" variant={name ? "secondary" : "primary"} disabled={busy} onClick={() => input.current?.click()}>
        {name ? "更換檔案" : "選擇檔案"}
      </Button>
    </div>
    {!name && <details className="text-sm text-ink-2">
      <summary className="cursor-pointer">找不到檔案？</summary>
      <p className="mt-2 leading-6">請向維運人員取得已簽署的公開證明。在 Mac 選檔視窗按 ⇧⌘G，可貼上工具顯示的完整路徑。只憑檔名無法確認內容，請勿提供密鑰或備份。</p>
    </details>}
  </div>;
}

function Review({ view, pending, hosted }: { view: Preview; pending: boolean; hosted: boolean }) {
  const x = view.execution;
  return <div className="grid min-w-0 gap-3">
    {x ? <div className="min-w-0 rounded-xl bg-surface-2 p-3 sm:p-4">
      <p className="text-sm font-medium text-ink-2">BORG {x.chainId} · 本次 {x.count} 筆交易{x.completed > 0 && " · 另有 " + x.completed + " 筆已確認"}</p>
      <p className="my-1 break-words text-xl font-semibold tabular-nums">最多 {bolt(x.maximum)} BOLT</p>
      <p className="text-xs text-ink-2 sm:text-sm">本金 {bolt(x.principal)} ＋ 手續費上限 {bolt(x.fees)} BOLT</p>
      <p className="mt-2 break-all text-xs leading-5 text-ink-2">付款帳戶 <span className="font-mono">{x.payer}</span></p>
    </div> : <p className="break-all font-medium">{view.summary}</p>}
    <div>
      <p className="text-sm font-medium">核准內容摘要 <span className="font-normal text-ink-2">· {pending ? "已與提案比對" : hosted ? "已與本站授權比對" : "請與簽署端核對"}</span></p>
      <p className="mt-1 select-all break-all font-mono text-sm leading-5" data-testid="proof-digest">{view.digest}</p>
    </div>
    {view.details !== undefined && <details className="min-w-0 text-sm">
      <summary className="cursor-pointer text-brand">{x ? "逐筆交易與預測地址" : "核對變更與鏈上資料"}</summary>
      {x && <p className="mt-2 break-all">{view.summary}</p>}
      <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-surface-2 p-3 font-mono text-xs">
        {JSON.stringify(view.details, null, 2)}
      </pre>
    </details>}
  </div>;
}

function Waiting({ reload, children }: { reload: () => Promise<void>; children: React.ReactNode }) {
  useEffect(() => {
    let stopped = false;
    let running = false;
    const check = async () => {
      if (document.hidden || running || stopped) return;
      running = true;
      try { await reload(); } finally { running = false; }
    };
    const id = window.setInterval(check, 12_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    return () => {
      stopped = true;
      clearInterval(id);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
    };
  }, [reload]);
  return <div className="grid min-w-0 gap-3" aria-live="polite">{children}</div>;
}

export function Approval({ data, task, poll, refresh, busy, setBusy }: {
  data: Status; task: RequestTask; poll: () => Promise<void>; refresh: () => Promise<void>; busy: boolean; setBusy: (v: boolean) => void;
}) {
  const { topic, phase } = task;
  const [keys, setKeys] = useState("");
  const [file, setFile] = useState<Selection>();
  const [reason, setReason] = useState("");
  const [checked, setChecked] = useState<Checked>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState("");
  const [expired, setExpired] = useState(false);
  const confirm = useConfirm();
  const pending = data.pending.find(item => item.topic === topic);
  const solo = (data.pilot.active && data.pilot.ready) || !!data.individual?.ready;
  const own = pending?.author === data.me && !solo;
  const slot = deliverySlot(topic, phase, data.pilot.active || !!data.web);
  const hosted = !!data.web && !!slot;
  const delivery = slot && data.deliveries?.[slot];
  const reference = delivery?.state === "ready" ? delivery.reference : null;
  const until = Math.min(checked?.view.expires ?? Infinity, pending?.expires ?? Infinity, data.release?.expires ?? Infinity,
    delivery?.state === "ready" ? delivery.expires : Infinity);
  const directory = topic === "directory";
  const expected = example(topic);
  const deploy = topic === "deploy";
  const batch = phase === "owner" ? "主人合約工廠" : stages.wallet;
  const last = (phase === "wallet" && ["wallet", "anchor"].includes(data.lastOrderKind ?? "")) ||
    (phase === "owner" && data.lastOrderKind === "owner");
  const needResult = last && !deploy && (topic === "import" ? !data.contracts.revision : !data.owner);
  const pilotWallet = deploy && data.pilot.active && data.node.source === "project" && data.node.chainId === PILOT_CHAIN;
  const funds = pilotWallet ? data.funding ?? (last ? null : { state: "blocked" as const }) : null;
  const budget = deploy && data.pilot.limits?.orders.find(o => o.kind === phase);
  const title = own ? "等待另一位管理員覆核" : pending ? solo ? "用第二把 Passkey 確認" : "覆核管理員提案" :
    checked ? hosted ? "核對" + batch + (deploy ? "部署費用" : "設定") :
      deploy ? (solo ? "核對" + batch + "工單" : "核對部署工單") : "核對提案內容" : needResult && !reference ? "等待" + batch + "部署結果" :
      hosted ? deploy ? (data.web?.phase === "resume" ? "繼續部署" : "部署") + batch : "確認" + batch + "設定" :
      deploy && data.pilot.active ? "準備部署" + batch + (phase === "owner" ? "" : "合約") : topics[topic];

  useEffect(() => {
    if (!Number.isFinite(until)) return;
    let id: number;
    const schedule = () => {
      const left = until - Date.now();
      id = window.setTimeout(left > 86_400_000 ? schedule : () => setExpired(true), Math.max(0, Math.min(left, 86_400_000)));
    };
    schedule();
    return () => clearTimeout(id);
  }, [until]);

  const clear = () => { setChecked(undefined); setFile(undefined); setReason(""); setError(""); setKeys(""); };
  const pick = async (f: File) => {
    if (busy) return;
    clear();
    setBusy(true);
    try { setFile({ name: f.name, candidate: await readProof(f, topic, data) }); }
    catch (e) { setError("未上傳。" + errMsg(e)); } finally { setBusy(false); }
  };
  const preview = async () => {
    if (busy || expired || !canReview(data)) return;
    setBusy(true);
    setError("");
    try {
      if (directory && !/^[\da-f]{64}$/.test(keys)) throw new Error("版本摘要應為 64 個小寫十六進位字元。");
      const selection = directory ? { name: "", candidate: { keys } } : reference ? { name: "", candidate: reference } : file;
      if (!selection) return;
      const hash = reference?.digest ?? await contentDigest(selection.candidate);
      if (pending && pending.candidate !== hash) throw new Error("內容與原提案不同，請先重新核對。");
      const view = await adminCall<Preview>(endpoint + "/preview", { scope: "activation", payload: { topic, candidate: selection.candidate } });
      checkPreview(view, topic, hash, pending);
      setChecked({ ...selection, view, proposal: pending?.id });
      if (!pending && hosted) setReason((deploy ? "部署" : "啟用") + batch + (phase === "wallet" ? "合約" : ""));
      else if (!pending && deploy && data.pilot.active) setReason(phase === "owner" ? "部署試辦站主人合約工廠" : "部署試辦站錢包與存證合約");
    } catch (e) { setError(explain(errMsg(e))); } finally { setBusy(false); }
  };
  const apply = async () => {
    if (!checked || checked.proposal !== pending?.id || !canReview(data) || busy || expired || own || (!pending && !reason.trim())) return;
    setBusy(true);
    setError("");
    try {
      checkPreview(checked.view, topic, reference?.digest ?? await contentDigest(checked.candidate), pending);
      const x = checked.view.execution;
      if (pending && deploy && x && await confirm({ title: "確認這批部署交易？",
        body: <><strong>BORG {x.chainId} · {x.count} 筆 · 最多 {bolt(x.maximum)} BOLT</strong><br />
          核准後，CAFECA 可立即送出這批交易。上鏈後無法撤回。</>,
        confirmLabel: solo ? "用第二把 Passkey 核准" : "用 Passkey 核准" }) === false) return;
      if (Date.now() >= until) { setExpired(true); return; }
      const result = await authorizedCall<Result>(endpoint, "activation", {
        topic, candidate: checked.candidate, base: checked.view.base, reason: pending?.reason ?? reason.trim(), proposal: pending?.id ?? null,
      });
      if (result.revision && hosted && result.automatic) {
        await refresh();
        return;
      }
      if (result.revision) {
        setReload("已儲存第 " + result.revision + " 版。" + (result.automatic ? "服務將自動重啟。" : "請由維運人員重啟服務。"));
        return;
      }
      if (result.approved || !solo) clear();
      else if (result.pending) setChecked({ ...checked, proposal: result.pending.id });
      await refresh();
    } catch (e) {
      if (e instanceof DOMException && e.name === "NotAllowedError") setError("Passkey 驗證已取消或逾時，未送出這次確認。");
      else { setError(explain(errMsg(e))); setReload("請重新讀取目前進度，確認上一次操作的結果後再繼續。"); }
    } finally { setBusy(false); }
  };

  if (reload) return <div className="grid gap-4">
    {error && <Notice tone="danger">{error}</Notice>}
    <h2 className="text-xl font-semibold">{reload}</h2>
    <div><Button onClick={() => window.location.reload()}>重新載入頁面</Button></div>
  </div>;
  if (expired || (!busy && checked && checked.proposal !== pending?.id)) return <div className="grid gap-4">
    <h2 className="text-xl font-semibold">{expired ? pending ? "提案期限已過" : "預覽或授權已到期" : "提案狀態已變更"}</h2>
    <p className="text-sm text-ink-2">請先重新檢查。原預覽已失效，系統不會自動重送。</p>
    <div><Button onClick={() => window.location.reload()}>重新檢查進度</Button></div>
  </div>;
  if (funds && funds.state !== "ready") return <Waiting reload={poll}>
    <FundingStep funds={funds} expires={until} />
  </Waiting>;
  if (pending && solo && pending.author !== data.me) return <Waiting reload={poll}>
    <h2 data-testid="current-task" className="text-xl font-semibold">等待原提案人確認</h2>
    <p>原提案人須用自己的備援 Passkey 確認。提案失效後才可重新提案。</p>
  </Waiting>;
  if (slot && !own && (!reference || (pending && pending.candidate !== reference.digest))) {
    const problem = delivery?.state === "invalid" || !!reference;
    const expiredProof = delivery?.state === "expired";
    return <Waiting reload={poll}>
      <h2 data-testid="current-task" className="text-xl font-semibold sm:text-2xl">
        {problem ? "簽署內容與本站不符" : expiredProof ? "簽署內容已到期" : needResult ? title : deploy ? "等待部署工單簽署" : "等待合約驗證結果"}
      </h2>
      <p className="text-sm leading-6 text-ink-2">
        {problem || expiredProof ? "已暫停核准。請由維運人員核對簽署端與原提案，系統會自動重新檢查。" :
          needResult ? "工單已核准。CAFECA 會自動讀取核對過的部署結果。請勿重複送出交易。" :
            "CAFECA 會自動讀取簽署端的核准內容。收到後就能核對，現在可以先離開。"}
      </p>
      {funds && <Available funds={funds} />}
    </Waiting>;
  }
  return <div className="grid min-w-0 gap-3 sm:gap-4" aria-busy={busy}>
    <div>
      <h2 className="text-xl font-semibold sm:text-2xl" data-testid="current-task" aria-live="polite">{title}</h2>
      {pending ? <div className="mt-2 space-y-1 text-sm leading-6">
        <p>{hosted ? (deploy ? "部署" : "設定") + batch : topics[topic]} · <Countdown until={until} /></p>
        {!hosted && <p className="break-words text-ink-2">{data.roster.find(a => a.id === pending.author)?.label} 提案 · {pending.reason}</p>}
        {hosted && <p className="break-words text-ink-2">操作原因 · {pending.reason}</p>}
        {!checked && !own && <p className="text-ink-2">{directory ? "請再次填入原金鑰版本摘要。" : slot ? "請核對原提案的完整內容。" : "請再次選取相同的公開證明。"}</p>}
        {solo && <p className="text-ink-2">已排除提案時使用的 Passkey。</p>}
        {!checked && <p className="break-all font-mono text-xs text-ink-2">{pending.candidate}</p>}
      </div> : <p className="mt-2 text-sm leading-6 text-ink-2">
        {checked ? (solo ? "用第一把 Passkey 提案後，請在倒數結束前用另一把確認。" : "由你提案，再交由另一位管理員覆核。") :
          hosted && deploy ? data.web?.phase === "resume" ? "先前的核准已結束。請核對剩餘交易與費用，已確認的交易不會重送。" :
            "CAFECA 已備妥部署內容。請核對費用，再用自己的兩把 Passkey 依序確認。" :
            hosted ? "合約已部署。核對結果後用兩把 Passkey 儲存設定，這一步不會送出新交易。" : guidance[topic]}
      </p>}
    </div>
    {own ? <Notice>請另一位管理員登入開站檢查，核對同一份提案。期限內不必重新提案。</Notice> :
      checked ? <>
        <Review view={checked.view} pending={!!pending} hosted={hosted} />
        {!pending && <Field label="操作原因" hint="會寫入稽核紀錄，請避免個資及金鑰。">
          <input className={inputCls} disabled={busy} autoComplete="off" value={reason} placeholder="請簡述這次操作的用途"
            maxLength={120} onChange={e => setReason(e.target.value)} />
        </Field>}
        {deploy && <p className="text-sm leading-5 text-ink-2">核准後可能立即送出交易，上鏈後無法撤回。</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button testId="activation-approve" className="w-full sm:w-auto" busy={busy} disabled={!pending && !reason.trim()} onClick={apply}>
            <PasskeyIcon className="size-5" />{pending ? solo ? "用另一把 Passkey 確認" : "以 Passkey 覆核並核准" : "以 Passkey 提案"}
          </Button>
          {!pending && <button type="button" disabled={busy} className="px-2 py-2 text-sm text-ink-2 hover:text-brand" onClick={clear}>取消預覽</button>}
        </div>
        {!pending && <p className="text-xs text-ink-2">證明有效至 {date(until)}，提案後最長五分鐘內完成覆核。</p>}
      </> : <>
        {funds && !pending && <Available funds={funds} />}
        {budget && !pending && data.web?.phase !== "resume" && <p className="text-sm font-medium">本批計畫 {budget.count} 筆 · 上限 {bolt(budget.maximum)} BOLT</p>}
        {directory ? <Field label="金鑰版本摘要">
          <input data-testid="key-version" autoComplete="off" spellCheck={false} className={inputCls} value={keys} disabled={busy}
            onChange={e => { setError(""); setKeys(e.target.value.trim()); }} maxLength={64} />
        </Field> : slot ? null : <Upload expected={expected} name={file?.name} busy={busy} onFile={pick} />}
        {(directory || file || reference) && <div><Button className="w-full sm:w-auto" testId="activation-preview" busy={busy} disabled={directory && !keys}
          onClick={preview}>{pending && slot ? "核對原提案" : deploy ? "核對部署內容" : slot ? "核對部署結果" : "查核並預覽"}</Button></div>}
      </>}
    {error && <div role="alert"><Notice tone="danger">{error}</Notice></div>}
  </div>;
}
