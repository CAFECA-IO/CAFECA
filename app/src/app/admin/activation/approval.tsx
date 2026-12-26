"use client";

import { useState } from "react";
import { adminCall, authorizedCall } from "@/components/admin-login";
import { Button, Field, Notice, Panel, errMsg, inputCls } from "@/components/ui";
import type { Topic } from "@/server/activation/approval";
import type { previewOperation } from "@/server/activation/console";
import type { Status } from "./page";

const options: Record<Topic, [string, string]> = {
  import: ["匯入錢包與錨定合約", "先查核既有部署。比對已確認區塊、合約程式、治理角色與預測地址。"],
  deploy: ["建立部署工單", "僅供缺少合約的站台。核准後匯出工單，由隔離的簽署及部署程序執行。此操作不會廣播交易。"],
  borg: ["匯入主人合約工廠", "單獨核對主人合約、協定及前一個工廠，既有主人不會自動換址。"],
  directory: ["初始化私密目錄", "只接受維運端產生的 64 字元版本摘要。核准後仍須停寫、備份、還原查核和兩名保管人簽署。"],
  pilot: ["啟動雙站測試", "核對兩家機構、驗收身分及範圍。測試期限內僅限核定身分。"],
  private: ["核准單一機構與範圍", "核對驗收報告、機構與範圍。臨時網域只能維持試辦。"],
};
const endpoint = "/api/admin/activation";
type Preview = Awaited<ReturnType<typeof previewOperation>>;
type Result = { approved: boolean; automatic: boolean; revision?: number };
const expired = (deadline: number) => Date.now() >= deadline;
const date = (n: number) => new Date(n).toLocaleString("zh-TW", { hour12: false });

function download(order: NonNullable<Status["order"]>) {
  const file = new Blob([JSON.stringify(order, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = "cafeca-order-" + order.decision.id + ".json";
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Info: (20261225 - Luphia) 在本機先排除誤選的金鑰檔。伺服器另行核對簽章、憑證用途及欄位，不信任前端判斷。
async function publicFile(file?: File) {
  if (!file || file.size > 480_000 || !file.name.toLowerCase().endsWith(".json")) throw new Error("請選擇 480 KB 以內的公開 JSON 證明檔。");
  let value;
  try { value = JSON.parse(await file.text()); } catch { throw new Error("檔案格式錯誤，請重新匯出 JSON。"); }
  if (!value?.body || typeof value.body !== "object" || Object.keys(value).length !== 2 ||
    !Array.isArray(value.proofs) || value.proofs.length !== 1 || !/^[\w-]{86}$/.test(value.proofs[0]) ||
    /"(?:d|k|seed|password|token|private[_-]?key|secret|mnemonic|rawTransaction|accessToken)"\s*:|BEGIN [\w ]*PRIVATE KEY/i.test(JSON.stringify(value))) {
    throw new Error("僅接受已簽署的公開證明，請勿上傳密鑰或憑證檔。");
  }
  return value;
}

export function Approval({ data, refresh }: { data: Status; refresh: () => Promise<void> }) {
  const [topic, setTopic] = useState<Topic>("import");
  const [keys, setKeys] = useState("");
  const [file, setFile] = useState<File>();
  const [reason, setReason] = useState("");
  const [checked, setChecked] = useState<{ view: Preview; candidate: unknown }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [reload, setReload] = useState(false);
  const p = data.pending.find(item => item.topic === topic);
  const pending = p && (!checked || p.base === checked.view.base) ? p : undefined;
  const solo = data.pilot.active && data.pilot.ready;
  const own = pending?.author === data.me && !solo;
  const mismatched = !!pending && !!checked && pending.candidate !== checked.view.digest;
  const ready = data.release && (!data.pilot.active || solo) && data.audit.ok && data.claimed && data.setupRemoved && !data.locked &&
    data.roster.some(a => a.id === data.me && a.approved && a.devices >= 2);
  const reset = () => { setChecked(undefined); setMessage(""); setError(""); setReason(""); };
  const preview = async () => {
    setBusy(true);
    reset();
    try {
      if (topic === "directory" && !/^[\da-f]{64}$/.test(keys)) throw new Error("版本摘要應為 64 個小寫十六進位字元。");
      const candidate = topic === "directory" ? { keys } : await publicFile(file);
      const view = await adminCall<Preview>(endpoint + "/preview", { scope: "activation", payload: { topic, candidate } });
      setChecked({ view, candidate });
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };

  const apply = async () => {
    if (!checked || !ready || busy || own || mismatched) return;
    if (expired(Math.min(checked.view.expires, pending?.expires ?? Infinity, data.release!.expires))) {
      reset();
      setError("期限已過，請重新檢查並預覽。");
      await refresh();
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await authorizedCall<Result>(endpoint, "activation", {
        topic, candidate: checked.candidate, base: checked.view.base, reason: pending?.reason ?? reason.trim(), proposal: pending?.id ?? null,
      });
      if (res.approved || !solo) reset();
      setMessage(!res.approved ? solo ? "已提案。請在五分鐘內核對摘要，再使用另一把已驗證的 Passkey。"
        : "已提案。請另一位管理員於五分鐘內從獨立管道取得相同證明、核對並簽署。" :
        res.revision ? "已儲存 v" + res.revision + "，請等程序重啟後重新載入並核對版本。" :
          topic === "deploy" ? "工單已核准，請將匯出檔交給部署人員。" : "已核准，請核對目前開站狀態。");
      setReload(!!res.revision);
      if (!res.automatic) await refresh();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };

  return <Panel title={solo ? "試辦提案與第二把 Passkey 確認" : "提案與覆核"} className="min-w-0">
    <div className="grid min-w-0 gap-4">
      {!!data.pending.length && <ul className="divide-y divide-line rounded-xl border border-line px-4">
        {data.pending.map(item => <li key={item.id} className="py-3 text-sm">
          <strong>{options[item.topic][0]}</strong> · {data.roster.find(a => a.id === item.author)?.label} 提案 · {date(item.expires)} 前有效
          <p className="my-1 break-all">{item.summary} · {item.reason}</p>
          <p className="break-all font-mono text-xs text-ink-3">檔案內容摘要 {item.candidate}</p>
        </li>)}
      </ul>}
      <Field label="操作" hint={options[topic][1]}>
        <select className={inputCls} value={topic} disabled={busy} onChange={e => {
          reset(); setFile(undefined); setKeys(""); setTopic(e.target.value as Topic);
        }}>
          {Object.entries(options).map(([id, item]) => <option value={id} key={id}>{item[0]}</option>)}
        </select>
      </Field>
      {!ready ? <Notice>須完成站台認領、移除啟用設定、確認稽核及核准名冊後，才能提交與覆核。</Notice> : <>
        {topic === "directory" ? <Field label="金鑰版本摘要">
          <input data-testid="key-version" autoComplete="off" spellCheck={false} className={inputCls} value={keys} disabled={busy}
            onChange={e => { reset(); setKeys(e.target.value.trim()); }} maxLength={64} />
        </Field> : <Field label="經獨立簽署的公開證明" hint="只接受 JSON。請勿選擇密鑰、備份或使用者資料。">
          <input type="file" key={topic} accept=".json,application/json" disabled={busy} className="block max-w-full text-sm"
            onChange={e => { reset(); setFile(e.target.files?.[0]); }} />
        </Field>}
        <div><Button variant="secondary" testId="activation-preview" disabled={topic === "directory" ? !keys : !file} busy={busy} onClick={preview}>查核並預覽</Button></div>
        {checked && <div className="grid min-w-0 gap-3">
          <p className="break-all font-medium">{checked.view.summary}</p>
          {pending && solo && <Notice>提案憑證 {pending.key.slice(0, 10)}… 已排除。再次確認前請核對原因及完整內容摘要。</Notice>}
          <p className="break-all font-mono text-xs text-ink-2">檔案內容摘要 {checked.view.digest}</p>
          <p className="text-sm">證據期限 {date(checked.view.expires)}</p>
          {checked.view.details !== undefined && <details open>
            <summary className="cursor-pointer text-sm font-medium text-brand">核對變更與鏈上資料</summary>
            <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-surface-2 p-3 font-mono text-xs">
              {JSON.stringify(checked.view.details, null, 2)}
            </pre>
          </details>}
          {mismatched ? <Notice tone="danger">證明與待覆核內容不符，請重新核對。</Notice> :
            own ? <Notice>這是你的提案，須由另一位已核准的管理員覆核。</Notice> : <>
              <Field label="操作原因" hint="請使用簡短摘要，避免個資及金鑰。">
                <input className={inputCls} disabled={!!pending || busy} autoComplete="off" value={pending?.reason ?? reason}
                  maxLength={120} onChange={e => setReason(e.target.value)} />
              </Field>
              <div><Button testId="activation-approve" busy={busy} disabled={!pending && !reason.trim()} onClick={apply}>
                {pending ? solo ? "用另一把 Passkey 確認" : "以 Passkey 覆核並核准" : "以 Passkey 提案"}
              </Button></div>
            </>}
        </div>}
      </>}
      {error && <Notice tone="danger">{error}</Notice>}
      {message && <Notice tone="ok">{message}</Notice>}
      {reload && <div><Button variant="secondary" onClick={() => window.location.reload()}>重新載入頁面</Button></div>}
      {data.order && <div>
        <Button onClick={() => data.order && download(data.order)}>匯出已核准工單</Button>
        <p className="mt-2 text-xs text-ink-2">須於 {date(data.order.decision.expires)} 前交付複核。匯出不會執行交易。</p>
      </div>}
    </div>
  </Panel>;
}
