"use client";

import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/client";
import { categories, type Category } from "@/lib/mandate";
import { documentHash, type Attachment, type DocumentIndex, type DocumentView, type Manifest } from "@/lib/document";
import { useConfirm } from "./admin-ui";
import { Button, errMsg, Field, inputCls, Notice, Panel, short } from "./ui";

function inputTime(time: number) {
  const d = new Date(time);
  return new Date(time - d.getTimezoneOffset() * 60000).toISOString().slice(0,16);
}

export function DocumentEditor({ index, original, close, done }: {
  index: DocumentIndex; original?: Manifest; close: () => void; done: (view: DocumentView) => void;
}) {
  const confirm = useConfirm();
  const [grant, setGrant] = useState(original?.grant ?? "");
  const [title, setTitle] = useState(original?.title ?? "");
  const [text, setText] = useState(original?.text ?? "");
  const [attachments, setAttachments] = useState<Attachment[]>(original?.attachments ?? []);
  const [amount, setAmount] = useState(original?.amount ?? "");
  const [party, setParty] = useState(original?.counterparty ?? "");
  const [category, setCategory] = useState<Category>(original?.category ?? "service");
  const [deadline, setDeadline] = useState(() => inputTime(original?.deadline ?? Date.now() + 7 * 86400_000));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const org = index.grants.find(g => g.id === grant);
  async function attach(file?: File) {
    if (!file) return;
    setError("");
    setBusy(true);
    try {
      if (file.size > 32 * 1024 || !/\.txt$/i.test(file.name)) throw new Error("請選 32 KiB 以內的 .txt 檔");
      const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
      setAttachments([...attachments, { name: file.name, text: content }]);
    } catch {
      setError("附件讀取失敗，請選擇 32 KiB 以內的 UTF-8 純文字檔。");
    } finally { setBusy(false); }
  }

  async function draft() {
    setBusy(true);
    setError("");
    try {
      if (original && await confirm({ title: "以新版取代目前定稿？",
        body: "舊版保留供查閱，未完成的簽核將停止。每一方都要重新閱讀和簽署。", confirmLabel: "建立新版" }) === false) return;
      const input = { title, text, attachments, counterparty: party, category: org?.category ?? category, amount, grant, deadline: Date.parse(deadline) };
      const result = await api<DocumentView>("/api/documents", { op: "draft", draft: input, previous: original?.id });
      const m = result.manifest;
      const copy = { title: m.title, text: m.text, attachments: m.attachments, counterparty: m.counterparty,
        category: m.category, amount: m.amount, grant: m.grant, deadline: m.deadline };
      if (documentHash(copy) !== documentHash(input) || result.digest !== documentHash(m)) throw new Error("定稿與草稿不符，請回清單重新確認");
      done(result);
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  }

  return <Panel title={original ? "建立第 " + (original.version + 1) + " 版" : "準備新文件"}>
    <form className="space-y-4" onSubmit={e => { e.preventDefault(); void draft(); }}>
      <Field label="我代表">
        <select className={inputCls} value={grant} onChange={e => setGrant(e.target.value)} required={!!original?.company}>
          {!original?.company && <option value="">我本人</option>}
          {index.grants.filter(g => !original || g.company === original.company?.company).map(g => <option key={g.id} value={g.id}>
            {g.name} · {categories[g.category]} · 上限 NT$ {g.limit}
          </option>)}
        </select>
      </Field>
      {org && <Notice>待 {short(org.representative, 6)} 代表公司覆核。委任至 {new Date(Number(org.expiresAt)).toLocaleString("zh-TW")}。</Notice>}
      <Field label="相對人" hint={party || "僅限雙方已接受邀請的聯絡人。"}>
        <select required className={inputCls} disabled={!!original} value={party} onChange={e => setParty(e.target.value)}>
          <option value="">選擇聯絡人</option>
          {index.peers.map(p => <option key={p.address} value={p.address}>{p.label || "聯絡人"} · {short(p.address, 7)}</option>)}
        </select>
      </Field>
      {!index.peers.length && <Link href="/chat" className="text-sm text-brand">前往聊天邀請聯絡人 →</Link>}
      {org && <Notice tone="warn">企業件需要受任人、代表人及實名相對人依序簽署，三人必須不同。</Notice>}
      <Field label="文件名稱"><input autoComplete="off" className={inputCls} required maxLength={80} value={title} onChange={e => setTitle(e.target.value)} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="合約類別">
          <select className={inputCls} disabled={!!org} value={org?.category ?? category} onChange={e => setCategory(e.target.value as Category)}>
            {Object.entries(categories).map(([v, name]) => <option key={v} value={v}>{name}</option>)}
          </select>
        </Field>
        <Field label="總額（新臺幣元）"><input inputMode="numeric" required pattern="0|[1-9][0-9]{0,9}" value={amount} className={inputCls} onChange={e => setAmount(e.target.value)} /></Field>
      </div>
      <Field label="簽署截止時間" hint="以此裝置的當地時間填寫，最長 30 天。">
        <input type="datetime-local" required value={deadline} className={inputCls + " min-w-0"} onChange={e => setDeadline(e.target.value)} />
      </Field>
      <Field label="合約全文" hint="純文字，最多 64 KiB。請逐條寫明約定，不要依賴外部連結。">
        <textarea rows={9} className="w-full resize-y rounded-xl border border-line bg-surface-2 p-3 text-sm leading-6" value={text} required onChange={e => setText(e.target.value)} />
      </Field>
      {attachments.map((a, i) => <div className="flex items-center justify-between gap-3 break-all text-sm" key={i}>{i + 1}. {a.name}
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => setAttachments(attachments.filter((_, j) => j !== i))}>移除</Button>
      </div>)}
      {attachments.length < 3 && <Field label="文字附件" hint="最多 3 份，每份 32 KiB。使用 UTF-8、LF 換行，不含 BOM。">
        <input className="w-full text-sm file:mr-3 file:rounded-lg file:bg-surface-2 file:px-3 file:py-2" type="file" accept=".txt,text/plain" disabled={busy}
          onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; void attach(file); }} />
      </Field>}
      <Notice>定稿由平台加密保管，服務端可處理原文。你簽署前，其他人看不到內容。簽約不會轉出 BOLT。</Notice>
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="flex justify-between gap-3"><Button variant="ghost" onClick={close} disabled={busy}>返回</Button>
        <Button type="submit" busy={busy} disabled={!index.peers.length || (!!grant && !org)}>建立定稿並閱讀</Button></div>
    </form>
  </Panel>;
}
