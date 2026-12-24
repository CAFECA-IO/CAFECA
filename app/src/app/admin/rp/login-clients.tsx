"use client";

import { useEffect, useState } from "react";
import { adminCall } from "@/components/admin-login";
import { useConfirm } from "@/components/admin-ui";
import { Badge, Button, Field, Notice, Panel, inputCls } from "@/components/ui";
import type { registeredClients } from "@/server/federation/clients";

const endpoint = "/api/admin/federation";
type Data = Awaited<ReturnType<typeof registeredClients>>;
type Challenge = { host: string; value: string; proof: string };
const empty = { name: "", redirect: "", login: "A", evidence: "", history: "existing", disclosureRp: "" };
const errors: Record<string, string> = {
  origin_reserved: "這個來源已有登記。請核對舊機構的歸屬，不會自動轉讓。",
  history_conflict: "這個來源有歷史紀錄，請重新核對原機構的歸屬與接續證據。",
  domain_unverified: "尚未查到指定的 DNS TXT 紀錄。請檢查設定，等候生效後重試。",
  invalid_redirect: "請輸入完整的 HTTPS 回呼網址，只使用固定路徑，不含參數或片段。",
  rp_mismatch: "請確認調閱機構的狀態、DPA 與來源網址。",
  missing_evidence: "請輸入 6 至 80 字的審查編號，限英文、數字、點、底線和連字號。",
  challenge_expired: "驗證已逾時，請重新產生 TXT 紀錄。",
};

export function LoginClients() {
  const [data, setData] = useState<Data>();
  const [form, setForm] = useState(empty);
  const [record, setRecord] = useState<Challenge>();
  const [result, setResult] = useState<{ id: string; secret: string }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  useEffect(() => {
    adminCall<Data>(endpoint).then(setData).catch(() => setError("無法開啟身分對照，請核對資料卷和機密設定。"));
  }, []);
  async function act(action: string, id?: string) {
    if (busy) return;
    if (action === "disable" && await confirm({ title: "停用這個網站？", body: "現有查核及收據都將失效。日後需重新核對歸屬及驗證網域。", confirmLabel: "停用", tone: "danger" }) === false) return;
    if (action === "renew" && await confirm({ title: "確認機構與原登記者相同？", body: "請先核對原始審查資料。完成 DNS 驗證後將換發密鑰，舊密鑰會失效。", confirmLabel: "已確認歸屬" }) === false) return;
    setBusy(true);
    setError("");
    setResult(undefined);
    try {
      if (action === "challenge" || action === "renew") {
        setRecord(await adminCall<Challenge>(endpoint, action === "challenge" ? { action, ...form } : { action, id }));
      } else {
        if (action === "confirm") {
          setResult(await adminCall(endpoint, { action, proof: record?.proof }));
          setRecord(undefined);
          setForm(empty);
        } else await adminCall(endpoint, { action, id });
        setData(await adminCall<Data>(endpoint));
      }
    } catch (e) {
      setError(errors[e instanceof Error ? e.message : ""] ?? "操作未完成，請檢查登記資料或重新登入。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel title="網站隱私登入" action={<Badge>{data?.mode === "private" ? "已啟用" : data?.mode === "capture" ? "保存舊代號" : "尚未啟用"}</Badge>}>
      <div className="space-y-4 text-sm">
        {error && <Notice tone="danger">{error}</Notice>}
        {data?.mode === "off" && <p className="text-ink-2">請先離線初始化加密對照。網站登入與資料調閱分開登記。</p>}
        {result && <Notice tone="ok">
          <p>請透過安全管道交付客戶端代號與密鑰。密鑰只顯示一次。</p>
          <code className="my-2 block break-all">{result.id}<br />{result.secret}</code>
          <Button variant="secondary" size="sm" onClick={() => setResult(undefined)}>已保存，隱藏密鑰</Button>
        </Notice>}
        {data?.clients.map((c) => (
          <div key={c.id} className="space-y-2 border-b border-line pb-3">
            <p className="font-medium">{c.name} · {c.login === "B" ? "B 尚未開放" : "A 一般登入"} · {c.active ? "驗證到 " + new Date(c.expires).toLocaleDateString("zh-TW") : "已停用"}</p>
            <p className="break-all font-mono text-xs text-ink-2">{c.redirect}<br />{c.id}</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" disabled={busy || !!record} onClick={() => act("renew", c.id)}>重新驗證並換鑰</Button>
              {c.active && <Button size="sm" variant="danger" disabled={busy} onClick={() => act("disable", c.id)}>停用</Button>}
            </div>
          </div>
        ))}
        {record ? (
          <div className="space-y-3 break-all">
            <p>請在 30 分鐘內新增下列 DNS TXT 紀錄，生效後再確認。</p>
            <code className="block rounded-lg bg-surface-2 p-3">{record.host}<br />{record.value}</code>
            <Button busy={busy} onClick={() => act("confirm")}>核對網域並換發密鑰</Button>
            <Button variant="ghost" disabled={busy} onClick={() => setRecord(undefined)}>取消</Button>
          </div>
        ) : data && data.mode !== "off" && !result && (
          <details>
            <summary className="cursor-pointer font-medium text-brand">登記網站</summary>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {([["name", "機構名稱"], ["redirect", "完整 HTTPS 回呼網址"], ["evidence", "歸屬與歷史審查編號"], ["disclosureRp", "調閱機構代號（選填）"]] as const).map(([key, title]) =>
                <Field key={key} label={title}><input className={inputCls} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} /></Field>)}
              <Field label="一般登入最低要求">
                <select className={inputCls} value={form.login} onChange={(e) => setForm({ ...form, login: e.target.value })}>
                  <option value="A">A 由 CAFECA 查驗</option><option value="B">B 獨立查驗（暫停登入）</option>
                </select>
              </Field>
              <Field label="歷史關係">
                <select className={inputCls} value={form.history} onChange={(e) => setForm({ ...form, history: e.target.value })}>
                  <option value="existing">沿用舊值，無法確認時停止</option>
                  <option value="new" disabled={data.mode !== "private"}>已查證從未發過同人識別碼</option>
                </select>
              </Field>
              {data.mode === "capture" && <p className="text-xs text-ink-2 sm:col-span-2">舊版登入仍開放期間只登記既有機構。新機構請等到舊版入口關閉後再登記。</p>}
              <p className="text-xs leading-relaxed text-ink-2 sm:col-span-2">敏感操作一律要求 B，驗收前停止。若網域曾由不同機構使用，先停止登記並人工查核。</p>
              <Button busy={busy} onClick={() => act("challenge")}>產生網域驗證紀錄</Button>
            </div>
          </details>
        )}
      </div>
    </Panel>
  );
}
