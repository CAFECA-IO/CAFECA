"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { adminCall, authorizedCall } from "@/components/admin-login";
import { useConfirm } from "@/components/admin-ui";
import { Badge, Button, Field, Notice, Panel, inputCls } from "@/components/ui";
import type { registeredClients } from "@/server/federation/clients";

const endpoint = "/api/admin/federation";
type Data = Awaited<ReturnType<typeof registeredClients>>;
type Challenge = { secondKey?: boolean; host: string; value: string; proof: string };
const empty = { name: "", redirect: "", login: "A", evidence: "", disclosureRp: "" };
const errors: Record<string, string> = {
  origin_reserved: "這個來源已有登記。請核對舊機構的歸屬，不會自動轉讓。",
  domain_unverified: "尚未查到指定的 DNS TXT 紀錄。請檢查設定，等候生效後重試。",
  PILOT_CLIENT_NOT_ALLOWED: "回呼網址須與試辦授權一致，不可附加調閱或其他登入模式。",
  invalid_redirect: "請輸入完整的 HTTPS 回呼網址，只使用固定路徑，不含參數或片段。",
  rp_mismatch: "請確認調閱機構的狀態、DPA 與來源網址。",
  missing_evidence: "請輸入 6 至 80 字的審查編號，限英文、數字、點、底線和連字號。",
  second_key_required: "請回到原提案人的帳號，用另一把已驗證的 Passkey 確認。",
  pilot_second_key_required: "請在同一版授權下，改用另一把已驗證的 Passkey 確認。",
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
  const allowed = data?.pilot?.callbacks;
  const remaining = allowed?.filter(uri => !data?.clients.some(c => c.redirect === uri));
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
        setRecord(await authorizedCall<Challenge>(endpoint, "client", action === "challenge" ? { action, ...form } : { action, id }));
      } else {
        if (action === "confirm") {
          setResult(await authorizedCall(endpoint, "client", { action, proof: record?.proof }));
          setRecord(undefined);
          setForm(empty);
        } else await authorizedCall(endpoint, "client", { action, id });
        setData(await adminCall<Data>(endpoint));
      }
    } catch (e) {
      setError(errors[e instanceof Error ? e.message : ""] ?? "操作未完成，請檢查登記資料或重新登入。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel title="網站隱私登入" action={<Badge>{data?.mode === "private" ? "已啟用" : "尚未啟用"}</Badge>}>
      <div className="space-y-4 text-sm">
        {error && <Notice tone="danger">{error}</Notice>}
        {data?.mode === "off" && <p className="text-ink-2">請先離線初始化加密對照。網站登入與資料調閱分開登記。</p>}
        {allowed && <Notice>登記前須有有效的發布授權。{allowed.length ?
          "本次限兩個核准回呼，需分別完成 DNS 驗證，僅開放指定身分驗收。" : "目前沒有可登記的回呼。"}
          <Link className="ml-2 text-brand underline" href="/admin/activation#acceptance">檢視驗收狀態</Link>
        </Notice>}
        {result && <Notice tone="ok">
          <p>請透過安全管道交付客戶端代號與密鑰。密鑰只顯示一次。</p>
          <code className="my-2 block break-all">{result.id}<br />{result.secret}</code>
          <Button variant="secondary" size="sm" onClick={() => setResult(undefined)}>已保存，隱藏密鑰</Button>
        </Notice>}
        {data?.clients.map((c) => (
          <div key={c.id} className="space-y-2 border-b border-line pb-3">
            <p className="font-medium">{c.name} · 第 {c.revision} 版 · {c.active ? "驗證到 " + new Date(c.expires).toLocaleDateString("zh-TW") : "已停用"}</p>
            <Link className="text-sm text-brand underline" href="/admin/activation">檢查各登入範圍的驗收結果</Link>
            <p className="break-all font-mono text-xs text-ink-2">{c.redirect}<br />{c.id}</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" disabled={busy || !!record || (allowed && !allowed.includes(c.redirect))} onClick={() => act("renew", c.id)}>重新驗證並換鑰</Button>
              {c.active && <Button size="sm" variant="danger" disabled={busy} onClick={() => act("disable", c.id)}>停用</Button>}
            </div>
          </div>
        ))}
        {record ? (
          <div className="space-y-3 break-all">
            <p>請在 30 分鐘內新增下列 DNS TXT 紀錄，生效後再確認。{record.secondKey && "請改用另一把已驗證的 Passkey。"}</p>
            <code className="block rounded-lg bg-surface-2 p-3">{record.host}<br />{record.value}</code>
            <Button busy={busy} onClick={() => act("confirm")}>核對網域並換發密鑰</Button>
            <Button variant="ghost" disabled={busy} onClick={() => setRecord(undefined)}>取消</Button>
          </div>
        ) : data && data.mode !== "off" && !result && (!remaining || remaining.length > 0) && (
          <details>
            <summary className="cursor-pointer font-medium text-brand">登記網站</summary>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {([["name", "機構名稱"], ["redirect", "完整 HTTPS 回呼網址"], ["evidence", "網域歸屬審查編號"], ["disclosureRp", "調閱機構代號（選填）"]] as const).map(([key, title]) =>
                allowed && key === "disclosureRp" ? null : remaining && key === "redirect" ?
                  <Field key={key} label={title}>
                    <select className={inputCls} value={form.redirect} onChange={e => setForm({ ...form, redirect: e.target.value })}>
                      <option value="">選擇已核准的回呼</option>
                      {remaining.map(uri => <option key={uri} value={uri}>{uri}</option>)}
                    </select>
                  </Field> :
                <Field key={key} label={title}><input className={inputCls} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} /></Field>)}
              <p className="text-xs leading-relaxed text-ink-2 sm:col-span-2">登入只提供本站專屬代號。請先核對網域歸屬，登入不授權簽章或付款。</p>
              <Button disabled={!!remaining && !remaining.includes(form.redirect)} busy={busy} onClick={() => act("challenge")}>產生網域驗證紀錄</Button>
            </div>
          </details>
        )}
      </div>
    </Panel>
  );
}
