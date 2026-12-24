"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { getAddress } from "viem";
import { AppShell } from "@/components/app-shell";
import { DocumentEditor } from "@/components/document-editor";
import { useConfirm } from "@/components/admin-ui";
import { Badge, Button, errMsg, Notice, Panel, short } from "@/components/ui";
import { useWallet } from "@/components/wallet-provider";
import { api, type LocalWallet } from "@/lib/client";
import { approve } from "@/lib/approve";
import { categories } from "@/lib/mandate";
import {
  documentFields, documentHash, signatureLabels, signingOrder, type DocumentIndex, type DocumentView, type Step,
  authorityLabels, type AuthorityStatus,
} from "@/lib/document";

const states = { pending: "簽署中", expired: "逾期", stopped: "授權已變更", superseded: "已有新版", cancelled: "已停止", completed: "簽署完成" };
const date = (v: number) => new Date(v).toLocaleString("zh-TW");

export default function DocumentsPage() {
  return <AppShell title="文件簽署"><Workspace /></AppShell>;
}

function Workspace() {
  const { wallet } = useWallet();
  const [index, setIndex] = useState<DocumentIndex>();
  const [view, setView] = useState<DocumentView>();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(() => {
    api<DocumentIndex>("/api/documents").then(d => { setIndex(d); setError(""); }).catch(e => setError(errMsg(e)));
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  async function open(id: string) {
    setBusy(true);
    try { setView(await api<DocumentView>("/api/documents?id=" + id)); setError(""); }
    catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  }
  const done = (v: DocumentView) => { setView(v); setEditing(false); refresh(); };
  const close = () => { setEditing(false); setView(undefined); refresh(); };
  if (!wallet) return null;
  const me = getAddress(wallet.address);
  if (index && editing) return <DocumentEditor index={index} original={view?.manifest} close={() => setEditing(false)} done={done} />;
  if (view) return <Reader key={view.digest + view.prior + view.status} wallet={wallet} view={view} edit={() => setEditing(true)} close={close} done={done} />;
  return <div className="space-y-4">
    <Panel title="我的文件" action={<Button size="sm" disabled={!index?.available || busy} onClick={() => setEditing(true)}>新增文件</Button>}>
      <p className="text-sm leading-6 text-ink-2">個人合約由雙方確認。企業件須由受任人簽署、代表人覆核，再由另一位已實名的相對人確認。每次簽署都會綁定本版全文與附件，付款另行辦理。</p>
      <div className="mt-3 flex gap-5 text-sm text-brand"><Link href="/company">管理企業委任</Link><Link href="/security">裝置與撤權</Link></div>
    </Panel>
    {error && <Notice tone="danger">{error}</Notice>}
    {index && !index.available && <Notice tone="warn">這個站點尚未設定文件保管和簽發金鑰，暫停建立新文件。</Notice>}
    {index && !index.rows.length && <Notice>還沒有文件。建立定稿前，先到<Link href="/chat" className="underline">聊天</Link>邀請相對人成為聯絡人。</Notice>}
    {index?.rows.map(row => <button key={row.id} disabled={busy} onClick={() => open(row.id)}
      className="w-full rounded-2xl border border-line bg-surface p-4 text-left hover:border-brand">
      <div className="flex items-start justify-between gap-2"><strong className="min-w-0 break-all">{row.title}</strong>
        <Badge tone={row.next?.actor === me ? "warn" : row.status === "completed" ? "ok" : "neutral"}>
          {row.next?.actor === me ? "待我確認" : states[row.status]}</Badge></div>
      <p className="mt-2 text-xs text-ink-3">第 {row.version} 版 · {row.author === me ? "我發起" : short(row.author)} · 截止 {date(row.deadline)}</p>
    </button>)}
    <Button variant="secondary" disabled={busy} onClick={refresh}>重新整理</Button>
  </div>;
}

function download(text: string, name: string) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Reader({ wallet, view, edit, close, done }: {
  wallet: LocalWallet; view: DocumentView; edit: () => void; close: () => void; done: (v: DocumentView) => void;
}) {
  const confirm = useConfirm();
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const m = view.manifest, me = getAddress(wallet.address);
  const [authority, setAuthority] = useState<{ when: number; status: AuthorityStatus } | null>(null);
  const checkToday = async () => {
    setBusy(true);
    setAuthority(null);
    try { setAuthority(await api("/api/documents?id=" + m.id + "&authority=1")); }
    catch { setAuthority({ when: Date.now(), status: "unknown" }); }
    finally { setBusy(false); }
  };
  const next = signingOrder(m)[view.progress.length];
  const mine = view.next?.actor === me && next?.actor === me && view.next?.step === next.step;
  const current = view.status === "pending" || view.status === "stopped";
  const content = [{ name: "合約全文.txt", text: m.text }, ...m.attachments];
  const amount = "NT$ " + Number(m.amount).toLocaleString("zh-TW");
  if (documentHash(m) !== view.digest) return <Notice tone="danger">定稿摘要不符，請停止簽署。<Button onClick={close}>回清單</Button></Notice>;
  async function act(op: Step) {
    if (busy) return;
    const cancel = op === "document.cancel";
    const answer = await confirm({
      title: signatureLabels[op] + "？",
      body: <span className="block break-all">{m.title} · 第 {m.version} 版 · {amount}<br />
        {cancel ? "這一版將停止，已交付的副本不會收回。可與對方另約紙本或其他方式。" :
          <>{m.company?.name ?? "個人合約"} · {m.attachments.length} 份附件<br />相對人 {m.counterparty}<br />
            摘要 {view.digest}<br />{op === "document.accept" ? "確認後雙方完成簽約。" : "送出後等待下一位確認。"}不授權扣款。</>}
      </span>, tone: cancel ? "danger" : "default", confirmLabel: cancel ? "停止本版" : "以 Passkey 確認",
    });
    if (answer === false) return;
    setBusy(true); setError("");
    try {
      const proof = await approve(wallet, op, documentFields(m, op, me, view.prior));
      done(await api<DocumentView>("/api/documents", { id: m.id, op, proof }));
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  }
  return <div className="space-y-4">
    <div className="flex items-center justify-between"><Button variant="ghost" size="sm" disabled={busy} onClick={close}>← 文件清單</Button>
      <Badge tone={view.status === "completed" ? "ok" : "neutral"}>{states[view.status]}</Badge></div>
    <Panel title={<span className="break-all">{m.title}</span>}>
      <div className="space-y-2 text-sm leading-6">
        <div className="flex flex-wrap items-center justify-between gap-2"><b>{categories[m.category]} · 第 {m.version} 版</b><b className="text-lg">{amount}</b></div>
        <p>簽約方　{m.company?.name ?? "本人"}{m.company && "（統編 " + m.company.ubn + "）"}</p>
        {m.company && <p>每份授權上限 NT$ {m.company.limit}，至 {date(Number(m.company.expiresAt))}</p>}
        <p>簽署期限　{date(m.deadline)}</p>
        <ol className="space-y-2 border-t border-line pt-3">
          {signingOrder(m).map(({ step, actor }, i) => <li key={step}>
            <div className="flex flex-wrap gap-2 text-sm"><span>{i + 1}. {signatureLabels[step]}{actor === me && "（我）"}</span>
              <span className="text-ink-2">{view.progress[i] ? date(view.progress[i].at) : view.next?.step === step ? "待確認" : "未簽署"}</span></div>
            <div className="break-all font-mono text-xs text-ink-3">{actor}</div>
          </li>)}
        </ol>
        <p className="break-all text-xs text-ink-3">定稿摘要　{view.digest}</p>
        {m.parent && <p className="break-all text-xs text-ink-3">前版摘要　{m.parent}</p>}
      </div>
    </Panel>
    {view.changed && <Notice tone="warn">聯絡關係、委任或裝置狀態有變動。未完成的版本須重新確認，已完成文件保留當時的證據。</Notice>}
    {content.map((part, i) => <Panel key={i} title={<span className="break-all">{i ? "附件 " + i + " · " + part.name : "合約全文"}</span>}
      action={<Button variant="ghost" size="sm" onClick={() => download(part.text, part.name)}>下載原文</Button>}>
      <pre dir="auto" className="whitespace-pre-wrap break-words font-sans text-sm leading-7 [overflow-wrap:anywhere]">{part.text}</pre>
    </Panel>)}
    {view.status === "completed" ? <Panel title="簽署完成">
      <p className="mb-3 text-sm text-ink-2">{date(view.completedAt!)} · 站方紀錄時間。證據包含全文、附件與簽署公鑰，請妥善保存。離線驗章需另行核對站方公鑰。</p>
      <a className="inline-block rounded-xl bg-brand px-4 py-3 text-sm font-bold text-white" href={"/api/documents?id=" + m.id + "&download=1"}>下載簽署證據包</a>
      {m.company && <div className="mt-4 space-y-2 border-t border-line pt-4">
        <p className="text-sm">文件記錄簽署當時的企業授權。後續異動不會改寫封存證據。</p>
        <Button variant="secondary" busy={busy} onClick={checkToday}>查詢目前代表權與委任</Button>
        {authority && <Notice tone={authority.status === "current" ? "ok" : "warn"}>{date(authority.when)} · {authorityLabels[authority.status]}</Notice>}
      </div>}
    </Panel> : <>
      {mine && <Panel title="確認本次簽署">
        <div className="space-y-3 text-sm leading-6">
          <Notice>簽約方會取得本版全文、簽署帳戶與公鑰。Passkey 可證明本次核准，個人件不另證明法定姓名。此操作不包含付款。</Notice>
          <label className="flex gap-2"><input type="checkbox" checked={understood} onChange={e => setUnderstood(e.target.checked)} />
            <span>我已閱讀本版全文及 {m.attachments.length} 份附件，核對雙方身分及 {amount}，同意以電子方式簽訂此合約。</span></label>
          <Button className="w-full" disabled={!understood} busy={busy} onClick={() => act(next.step)}>{signatureLabels[next.step]} · 第 {m.version} 版</Button>
        </div>
      </Panel>}
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="flex flex-wrap justify-between gap-2">
        {me === m.author && (current || view.status === "expired") && <Button variant="secondary" disabled={busy} onClick={edit}>建立新版</Button>}
        {current && <Button variant="ghost" disabled={busy} onClick={() => act("document.cancel")}>{m.author === me ? "撤回本版" : "拒簽或改用紙本"}</Button>}
      </div>
    </>}
  </div>;
}
