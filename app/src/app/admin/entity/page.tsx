"use client";

import { CheckIcon, XIcon } from "@/components/icons";
import { useCallback, useEffect, useState } from "react";
import { AdminLogin, adminCall, passkeyAssertion } from "@/components/admin-login";
import { AdminEmpty, AdminLoading, AdminPage, useConfirm, useToast } from "@/components/admin-ui";
import { Badge, Button, Notice, Panel, cx, inputCls, short } from "@/components/ui";

import { hexToBytes } from "viem";
import { b64urlEncode } from "@/lib/webauthn";
import { reviewDigest, reviewEvidence, type CorporateCheck, type CorporateDecision } from "@/lib/enterprise";

type Rec = {
  entity: string;
  displayName?: string;
  applicantHandle: string | null;
  application: {
    id: string;
    ubn: string;
    applicant: string;
    applicantName: string | null;
    at: number;
    path: string;
    status: string;
    moeaca?: { ubn: string; companyName: string; cardRank: string; serial: string; notAfter: string; testPki: boolean };
    gcis: { name: string; status: string; responsible: string; changeDate: string; setupDate: string; location: string; capital: number } | null;
    checks: Record<string, { ok: boolean; detail: string }>;
    letter?: string;
    evidenceHash?: string;
    authority?: { digest: string; expiresAt: number; documentLimit: number; manageAgents: boolean; revokedAt?: number };
    review?: { by: string; at: number; decision: string; note?: string };
    result?: { txHash?: string; error?: string };
  };
  verified?: { ubn: string; name: string };
  monitor?: { status: string; detail?: string };
};

const TONE: Record<string, "warn" | "ok" | "danger" | "neutral"> = { review: "warn", approved: "ok", rejected: "danger", pending: "neutral" };

/** Info: (20260929 - Luphia) 法人驗證人工複核：代理人申請（申請人不是登記代表人）需核對授權書 */
export default function EntityReviewPage() {
  const [data, setData] = useState<{ reviewer: string; entities: Rec[] } | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [status, setStatus] = useState("review");
  const [sel, setSel] = useState<Rec | null>(null);
  const [note, setNote] = useState("");
  const [reference, setReference] = useState("");
  const [expires, setExpires] = useState("");
  const [limit, setLimit] = useState("0");
  const [manage, setManage] = useState(false);
  const resetDecision = () => { setReference(""); setExpires(""); setLimit("0"); setManage(false); setNote(""); };
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();

  const load = useCallback(async () => {
    try {
      setData(await adminCall<{ reviewer: string; entities: Rec[] }>(`/api/admin/entity?status=${status}`));
      setNeedLogin(false);
    } catch (e) {
      if ((e as { status?: number }).status === 401) setNeedLogin(true);
      else toast.error(e);
    }
  }, [status, toast]);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  if (needLogin) return <AdminLogin title="法人驗證複核" onDone={load} />;

  const decide = async (decision: CorporateDecision["decision"]) => {
    if (!sel) return;
    const reject = decision !== "approved", revoke = decision === "revoked";
    const request: CorporateDecision = {
      decision, id: sel.application.id, entity: sel.entity, note: note.trim(),
      reference: reject ? "" : reference.trim(), expiresAt: reject ? 0 : Date.parse(expires),
      documentLimit: reject ? 0 : Number(limit), manageAgents: !reject && manage,
    };
    const ok = await confirm({
      title: revoke ? "立即撤回本站代表權？" : reject ? "退件這件法人驗證？" : "核准並簽發法人證明？",
      body: revoke ? `${sel.application.gcis?.name} 的 ${sel.application.applicantName} 將失去代表權。停止相關委任、待簽文件與企業代理授權。已簽署證據及鏈上法人證明保留。撤回原因為「${request.note}」。`
        : reject ? `退件原因會顯示給申請人：${note.trim() || "（未填寫）"}` : `已獨立回查 ${request.reference}。${sel.application.gcis?.name} 授權 ${sel.application.applicantName} 至 ${expires.replace("T", " ")}，每份文件委任及覆核上限 NT$ ${limit}，${manage ? "允許" : "不允許"}管理企業 AI。核准將簽發法人證明。`,
      confirmLabel: revoke ? "撤回代表權" : reject ? "退件" : "核准並簽發",
      tone: reject ? "danger" : "default",
    });
    if (ok === false) return;
    setBusy(decision);
    try {
      const check = await adminCall<CorporateCheck>("/api/admin/entity", { ...request, prepare: true });
      if (check.digest !== reviewDigest(request, check) || check.evidence !== reviewEvidence(sel.application) || check.origin !== location.origin) throw new Error("案件內容已變更，請重新查詢");
      const credential = await passkeyAssertion(b64urlEncode(hexToBytes(reviewDigest(request, check))));
      await adminCall("/api/admin/entity", { ...request, nonce: check.nonce, credential });
      setSel(null);
      setNote("");
      await load();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };

  const a = sel?.application;
  return (
    <AdminPage
      title="法人驗證複核"
      description="公司以工商登記與負責人實名申請法人驗證；核准後在鏈上簽發法人證明。"
      meta={data && <>複核人：{data.reviewer}</>}
      actions={
        <>
          <select className={cx(inputCls, "h-9 w-auto")} value={status} onChange={(e) => { setSel(null); setStatus(e.target.value); }}>
            <option value="review">待複核</option>
            <option value="approved">已核准</option>
            <option value="revoked">代表權已撤回</option>
            <option value="rejected">已退件</option>
            <option value="all">全部</option>
          </select>
          <Button size="sm" variant="secondary" onClick={load}>重新整理</Button>
        </>
      }
      width="wide"
    >
      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        <Panel>
          {!data ? (
            <AdminLoading />
          ) : data.entities.length === 0 ? (
            <AdminEmpty art="done">沒有申請</AdminEmpty>
          ) : (
            <ul className="divide-y divide-line" data-testid="entity-review-list">
              {data.entities.map((r) => (
                <li key={r.entity}>
                  <button className={cx("w-full py-2.5 text-left", sel?.entity === r.entity && "text-brand")} onClick={() => { resetDecision(); setSel(r); }} data-testid={`entity-case-${r.application.id}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm">{r.application.gcis?.name ?? r.displayName ?? short(r.entity, 6)}</span>
                      {r.application.authority?.revokedAt ? <Badge tone="danger">已撤回</Badge> :
                        <Badge tone={TONE[r.application.status] ?? "neutral"}>{r.application.status}</Badge>}
                    </div>
                    <div className="text-xs text-ink-3">統編 {r.application.ubn} · {r.application.path === "agent" ? "代理人" : "代表人"} · {new Date(r.application.at).toLocaleString("zh-TW")}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        {!sel || !a ? (
          <Panel><AdminEmpty art="search">選擇左側申請</AdminEmpty></Panel>
        ) : (
          <Panel title={a.gcis?.name ?? "查無登記"}>
            <div className="space-y-4 text-sm" data-testid="entity-review-detail">
              <div className="font-mono text-xs text-ink-3">法人帳戶 {sel.entity}</div>
              <table className="w-full text-left text-sm">
                <tbody className="[&_td]:py-1 [&_th]:w-32 [&_th]:py-1 [&_th]:font-normal [&_th]:text-ink-3">
                  <tr><th>統一編號</th><td className="font-mono">{a.ubn}</td></tr>
                  <tr><th>驗證方式</th><td>{a.path === "moeaca" ? "工商憑證簽署" : a.path === "agent" ? "代理人（授權書）" : "代表人同名，仍需獨立回查"}</td></tr>
                  <tr><th>公司狀況</th><td>{a.gcis?.status ?? "—"}</td></tr>
                  <tr><th>登記代表人</th><td>{a.gcis?.responsible ?? "—"}</td></tr>
                  <tr><th>申請人證件姓名</th><td>{a.applicantName ?? "—"}{sel.applicantHandle ? `（@${sel.applicantHandle}）` : ""} <span className="font-mono text-xs text-ink-3">{short(a.applicant, 6)}</span></td></tr>
                  <tr><th>所在地</th><td>{a.gcis?.location ?? "—"}</td></tr>
                  <tr><th>核准設立／變更</th><td>{a.gcis ? `${a.gcis.setupDate}／${a.gcis.changeDate}` : "—"}</td></tr>
                  <tr><th>資本額</th><td>{a.gcis ? a.gcis.capital.toLocaleString("zh-TW") : "—"}</td></tr>
                </tbody>
              </table>
              <ul className="space-y-1">
                {Object.entries(a.checks).map(([k, c]) => (
                  <li key={k} className={c.ok ? "text-ok" : "text-danger"}>{c.ok ? <CheckIcon className="inline size-4 align-[-3px]" /> : <XIcon className="inline size-4 align-[-3px]" />} {c.detail}</li>
                ))}
              </ul>
              {a.letter && (
                <div>
                  <div className="mb-1 text-xs text-ink-3">代表人授權書（請核對代表人姓名、簽章或公司大小章、授權對象為申請人、日期）</div>
                  {a.letter.endsWith("pdf") ? (
                    <a className="text-brand underline" href={`/api/admin/entity/file?entity=${sel.entity}&id=${a.id}`} target="_blank" rel="noreferrer">開啟授權書（PDF）</a>
                  ) : (
                    // Deprecated: (20261220 - Luphia) remove eslint-disable
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/admin/entity/file?entity=${sel.entity}&id=${a.id}`} alt="授權書" className="max-h-[480px] rounded-lg border border-line" data-testid="entity-letter-img" />
                  )}
                </div>
              )}
              {a.review && <Notice>已由 {a.review.by} {a.review.decision === "approved" ? "核准" : "退件"}{a.review.note ? `：${a.review.note}` : ""}</Notice>}
              {a.result?.error && <Notice tone="danger">鏈上簽發失敗：{a.result.error}</Notice>}
              {a.authority && (a.authority.revokedAt
                ? <Notice tone="danger">本站代表權已於 {new Date(a.authority.revokedAt).toLocaleString("zh-TW")} 撤回。鏈上資格請另行查詢。</Notice>
                : <div className="space-y-3">
                  <p>代表權至 {new Date(a.authority.expiresAt).toLocaleString("zh-TW")}，每件上限 NT$ {a.authority.documentLimit.toLocaleString()}，{a.authority.manageAgents ? "可" : "不可"}管理代理。</p>
                  <label className="block">撤回原因<input className={inputCls} value={note} maxLength={300} onChange={e => setNote(e.target.value)} placeholder="必填，勿填個資" /></label>
                  <Button variant="secondary" disabled={!note.trim() || !!busy} busy={busy === "revoked"} onClick={() => decide("revoked")}>以 Passkey 撤回本站代表權</Button>
                </div>)}
              {a.status === "review" && (
                <div className="space-y-2">
                  <Notice tone="warn">請從獨立來源查證本人、公司與具體授權。僅同名或持有憑證不足以代表公司。無權委任和覆核文件時維持零額度。</Notice>
                  <label className="block">外部回查紀錄編號<input className={inputCls} value={reference} maxLength={64} onChange={e => setReference(e.target.value)} placeholder="限案件代碼，勿填個資" /></label>
                  <label className="block">授權到期（本機時間，最長一年）<input type="datetime-local" className={inputCls} value={expires} onChange={e => setExpires(e.target.value)} /></label>
                  <label className="block">每份文件委任與覆核上限（新臺幣整元）<input className={inputCls} inputMode="numeric" value={limit} onChange={e => setLimit(e.target.value.replace(/\D/g, "").slice(0, 10))} /></label>
                  <label className="flex items-center gap-2"><input type="checkbox" checked={manage} onChange={e => setManage(e.target.checked)} />已確認可管理企業 AI</label>
                  <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="備註（退件必填，會顯示給申請人）" data-testid="entity-review-note" />
                  <div className="grid grid-cols-2 gap-2">
                    <Button variant="secondary" onClick={() => decide("rejected")} busy={busy === "rejected"} testId="entity-review-reject">退件</Button>
                    <Button disabled={!expires || !reference.trim() || !limit || !!busy} onClick={() => decide("approved")} busy={busy === "approved"} testId="entity-review-approve">核准並簽發法人證明</Button>
                  </div>
                  <p className="text-xs text-ink-3">核准前會再查詢一次商工登記。核准後以 IdentityRegistry v2 簽發 subjectType = 1 的 L2 證明，這個統編不能再綁定其他法人帳戶。</p>
                </div>
              )}
            </div>
          </Panel>
        )}
      </div>
    </AdminPage>
  );
}
