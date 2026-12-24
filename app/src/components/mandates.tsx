"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { getAddress, type Address } from "viem";
import { approve } from "@/lib/approve";
import { api, type LocalWallet } from "@/lib/client";
import { categories, type Category, type Mandates, type MandateFields } from "@/lib/mandate";
import { useConfirm } from "./admin-ui";
import { Button, Field, Notice, errMsg, short, inputCls } from "./ui";

export function MandatePanel({ wallet, entity, members }: {
  wallet: LocalWallet; entity: Address; members: { member: Address; role: number; handle: string | null }[];
}) {
  const [data, setData] = useState<Mandates>();
  const [error, setError] = useState("");
  const [member, setMember] = useState("");
  const [category, setCategory] = useState<Category>("service");
  const [limit, setLimit] = useState("");
  const [until, setUntil] = useState("");
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  const company = getAddress(entity);
  const refresh = useCallback(() => {
    api<Mandates>("/api/entity/mandates?company=" + company).then(d => { setData(d); setError(""); }).catch(e => setError(errMsg(e)));
  }, [company]);
  useEffect(() => { refresh(); }, [refresh]);
  const run = async (id?: string) => {
    if (!data || busy) return;
    const grant = data.grants.find(g => g.id === id);
    const fields: MandateFields | undefined = id ? undefined : {
      company, member: getAddress(member), category, application: data.application, limit, expiresAt: String(Date.parse(until)), basis: "",
    };
    const selected = grant ?? fields;
    if (!selected) return;
    const answer = await confirm({
      title: id ? "撤銷文件委任？" : "授予文件簽署權？",
      body: data.name + " · " + categories[selected.category] + " · 每份上限 NT$ " + selected.limit + " · " +
        selected.member + " · 至 " + new Date(Number(selected.expiresAt)).toLocaleString("zh-TW") +
        (id ? "。尚未完成的簽核將停止。" : "。文件須再由代表人覆核，不含付款權。"),
      confirmLabel: id ? "撤銷委任" : "確認委任", tone: id ? "danger" : "default",
    });
    if (answer === false) return;
    setBusy(true);
    try {
      if (fields) fields.basis = (await api<{ basis: string }>("/api/entity/mandates", { op: "preview", fields })).basis;
      const proof = id ? await approve(wallet, "company.revoke", { company, id }) : await approve(wallet, "company.delegate", fields!);
      await api("/api/entity/mandates", id ? { op: "revoke", company, id, proof } : { op: "delegate", fields, proof });
      setLimit(""); setUntil(""); setMember("");
      refresh();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return <section className="space-y-3 rounded-xl border border-line p-3">
    <div className="flex items-center justify-between"><h3 className="text-sm font-semibold">文件代表權</h3>
      <Link href="/documents" className="text-sm text-brand underline">待簽文件</Link></div>
    {error && <Notice tone="warn">{error}</Notice>}
    {data && <>
      <p className="text-xs text-ink-2">代表人 {short(data.representative, 6)} · 每份上限 NT$ {data.maximum} · 至 {new Date(data.expiresAt).toLocaleString("zh-TW")}</p>
      {!data.available && <Notice tone="warn">公司核驗或委任已失效，請先重新查核。</Notice>}
      {data.grants.map(g => <div key={g.id} className="space-y-1 border-t border-line pt-3 text-sm">
        <div>{categories[g.category]} · NT$ {g.limit} · {g.revokedAt ? "已撤銷" : g.current ? "待簽時重查" : "已失效"}</div>
        <p className="text-xs text-ink-2">{short(g.member, 8)} · 至 {new Date(Number(g.expiresAt)).toLocaleString("zh-TW")}</p>
        {!g.revokedAt && <Button variant="secondary" size="sm" disabled={busy} onClick={() => run(g.id)}>撤銷委任</Button>}
      </div>)}
      {data.available && data.representative === getAddress(wallet.address) && data.maximum > 0 && <>
        <Field label="受任成員"><select className={inputCls} value={member} onChange={e => setMember(e.target.value)}>
          <option value="">選擇另一位成員</option>
          {members.filter(m => m.role !== 0 && getAddress(m.member) !== data.representative).map(m =>
            <option key={m.member} value={m.member}>{m.handle ?? "成員"} · {short(m.member, 8)}</option>)}
        </select></Field>
        <Field label="文件類別"><select className={inputCls} value={category} onChange={e => setCategory(e.target.value as Category)}>
          {Object.entries(categories).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select></Field>
        <Field label="每份上限（新臺幣整元）"><input className={inputCls} inputMode="numeric" value={limit}
          onChange={e => setLimit(e.target.value.replace(/\D/g, "").slice(0, 10))} /></Field>
        <Field label="委任到期（本機時間）"><input className={inputCls} type="datetime-local" value={until} onChange={e => setUntil(e.target.value)} /></Field>
        <Button disabled={!member || !until || !Number(limit) || Number(limit) > data.maximum} busy={busy} onClick={() => run()}>檢查委任內容</Button>
      </>}
    </>}
  </section>;
}
