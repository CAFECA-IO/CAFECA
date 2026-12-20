"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AdminLogin, adminCall } from "@/components/admin-login";
import { AdminLoading, AdminPage, AdminSection, AdminStat, StatusDot, useConfirm, useToast } from "@/components/admin-ui";
import { Badge, Button, Panel } from "@/components/ui";

type Anchor = { seqType: string; localLast: number; chainHead: number; pending: number; action: "none" | "checkpoint" | "blocked"; problem?: string };
type Item = { account: string; kind: "person" | "entity"; why: string; level?: number; expiry?: number };
type Res = {
  deployment: string;
  startBlock: number;
  genesis: { ok: boolean; expected?: string; actual?: string; error?: string };
  anchors: Anchor[] | { error: string };
  accounts: { todo: { account: string; kind: string; why: string }[]; done: number; skipped: { account: string; why: string }[] } | { error: string };
  reattest: { todo: Item[]; done: Item[]; skipped: Item[] } | { error: string };
};

const short = (a: string) => `${a.slice(0, 8)}…${a.slice(-6)}`;
const KIND = { person: "自然人", entity: "法人" } as const;

/**
 * Info: (20261220 - Luphia)
 * 鏈重置復原（admin）：重新部署合約、更新後台合約地址之後，
 * 新合約上的存證序列接續本機歷史、依資料庫的核准結果重新簽發實名證明。
 * 金鑰目錄與恢復處理的同步進度會自動從頭同步，不需要操作。
 */
export default function AdminChainPage() {
  const [data, setData] = useState<Res | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();
  const confirm = useConfirm();

  const load = useCallback(async () => {
    try {
      setData(await adminCall<Res>("/api/admin/chain"));
      setNeedLogin(false);
    } catch (e) {
      if ((e as { status?: number }).status === 401) setNeedLogin(true);
      else toast.error(e);
    }
  }, [toast]);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const act = async (action: "checkpoint" | "redeploy" | "reattest", body: string) => {
    const ok = await confirm({ title: action === "checkpoint" ? "接續存證歷史？" : action === "redeploy" ? "重新部署錢包合約？" : "重新簽發實名證明？", body, confirmLabel: "執行" });
    if (ok === false) return;
    setBusy(action);
    try {
      const r = await adminCall<{ results: { tx?: string; txHash?: string; error?: string }[] }>("/api/admin/chain", { action });
      const ok = r.results.filter((x) => x.tx || x.txHash).length;
      const failed = r.results.filter((x) => x.error).length;
      if (failed) toast.error(`完成 ${ok} 筆，失敗 ${failed} 筆：${r.results.find((x) => x.error)?.error}`);
      else toast.ok(`完成 ${ok} 筆`);
      await load();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };

  if (needLogin) return <AdminLogin title="鏈重置復原" onDone={load} />;

  const anchors = data && Array.isArray(data.anchors) ? data.anchors : [];
  const ra = data && "todo" in data.reattest ? data.reattest : null;
  const acc = data && "todo" in data.accounts ? data.accounts : null;
  const needCp = anchors.filter((a) => a.action === "checkpoint").length;

  return (
    <AdminPage
      title="鏈重置復原"
      description="區塊鏈重置或換到新部署後：新合約是空的，資料庫仍是唯一真實來源。這裡讓存證序列接續既有歷史，並依資料庫的核准結果重新簽發實名證明。"
      actions={<Button variant="secondary" size="sm" onClick={load}>重新檢查</Button>}
      width="wide"
    >
      {!data ? (
        <AdminLoading variant="cards" />
      ) : (
        <div className="space-y-5">
          <Panel title="部署與鏈" action={<Link href="/admin/contracts" className="text-sm text-brand">管理合約地址 →</Link>}>
            <div className="flex items-start gap-3 text-sm">
              <StatusDot ok={data.genesis.ok} />
              <div className="min-w-0 space-y-1">
                <p>{data.genesis.ok ? (data.genesis.expected ? "創世區塊與部署檔相符" : "部署檔沒有記錄創世區塊（舊部署），不檢查") : data.genesis.error}</p>
                <p className="break-all font-mono text-xs text-ink-3">部署識別 {data.deployment} · startBlock {data.startBlock}</p>
              </div>
            </div>
          </Panel>

          <AdminSection
            title="存證序列（CafecaAnchor）"
            description="新合約會以 checkpoint 接續本機已驗證的歷史；背景工作遇到時也會自動執行。"
            action={
              needCp > 0 && (
                <Button size="sm" busy={busy === "checkpoint"} onClick={() => act("checkpoint", `在新合約上接續 ${needCp} 個序列的既有歷史（每個序列一筆交易，由上鏈錢包付手續費）。`)}>
                  接續 {needCp} 個序列
                </Button>
              )
            }
          >
            {"error" in (data.anchors as object) && !Array.isArray(data.anchors) ? (
              <p className="text-sm text-danger">{(data.anchors as { error: string }).error}</p>
            ) : anchors.length === 0 ? (
              <p className="text-sm text-ink-3">沒有存證紀錄</p>
            ) : (
              <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
                {anchors.map((a) => (
                  <div key={a.seqType} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                    <div className="min-w-0">
                      <span className="font-mono">{a.seqType}</span>
                      <span className="ml-2 text-ink-3">本機 {a.localLast} 筆 · 合約第 {a.chainHead} 筆 · 待送 {a.pending}</span>
                      {a.problem && <p className="text-xs text-danger">{a.problem}</p>}
                    </div>
                    <Badge tone={a.action === "none" ? "ok" : a.action === "checkpoint" ? "warn" : "danger"}>{a.action === "none" ? "正常" : a.action === "checkpoint" ? "需要接續" : "需人工確認"}</Badge>
                  </div>
                ))}
              </div>
            )}
          </AdminSection>

          <AdminSection
            title="錢包合約"
            description="第三方網站以錢包合約的 isValidSignature 驗證登入，錢包合約不在鏈上時一定驗不過。平台代為部署（不需要使用者簽章），鏈上只會有根金鑰；其他裝置由使用者在「安全」頁同步。使用者登入第三方網站前，錢包也會自動部署。"
            action={
              acc && acc.todo.length > 0 && (
                <Button size="sm" busy={busy === "redeploy"} onClick={() => act("redeploy", `部署 ${acc.todo.length} 個身分的錢包合約（每個 1 筆交易，由營運錢包付手續費）。`)}>
                  部署 {acc.todo.length} 個
                </Button>
              )
            }
          >
            {!acc ? (
              <p className="text-sm text-danger">{(data.accounts as { error: string }).error}</p>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-2">
                  <AdminStat compact label="待部署" value={acc.todo.length} />
                  <AdminStat compact label="已部署" value={acc.done} />
                  <AdminStat compact label="無法代為部署" value={acc.skipped.length} />
                </div>
                {[
                  { title: "待部署", list: acc.todo },
                  { title: "無法代為部署", list: acc.skipped },
                ].map(
                  (g) =>
                    g.list.length > 0 && (
                      <Panel key={g.title} title={g.title}>
                        <ul className="divide-y divide-line text-sm">
                          {g.list.slice(0, 200).map((i) => (
                            <li key={i.account} className="flex flex-wrap justify-between gap-2 py-1.5">
                              <span className="font-mono">{short(i.account)}</span>
                              <span className="text-ink-3">{i.why}</span>
                            </li>
                          ))}
                        </ul>
                      </Panel>
                    ),
                )}
              </div>
            )}
          </AdminSection>

          <AdminSection
            title="實名證明（IdentityRegistry）"
            description="只重現資料庫中仍有效的核准結果：等級相同、到期日＝核准時間＋365 天；需要重新驗證、已過期、暫停或撤銷的不簽。可以重跑，已簽發的會略過。"
            action={
              ra && ra.todo.length > 0 && (
                <Button size="sm" busy={busy === "reattest"} onClick={() => act("reattest", `以目前的 KYC 簽章者重新簽發 ${ra.todo.length} 個帳戶的證明（每個帳戶 1～2 筆交易，由營運錢包付手續費）。`)}>
                  重新簽發 {ra.todo.length} 個
                </Button>
              )
            }
          >
            {!ra ? (
              <p className="text-sm text-danger">{(data.reattest as { error: string }).error}</p>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-2">
                  <AdminStat compact label="待簽發" value={ra.todo.length} />
                  <AdminStat compact label="已有證明" value={ra.done.length} />
                  <AdminStat compact label="不簽發" value={ra.skipped.length} />
                </div>
                {[
                  { title: "待簽發", list: ra.todo },
                  { title: "不簽發（需要使用者重新驗證）", list: ra.skipped },
                ].map(
                  (g) =>
                    g.list.length > 0 && (
                      <Panel key={g.title} title={g.title}>
                        <ul className="divide-y divide-line text-sm">
                          {g.list.slice(0, 200).map((i) => (
                            <li key={i.account + i.kind} className="flex flex-wrap justify-between gap-2 py-1.5">
                              <span className="font-mono">{short(i.account)}</span>
                              <span className="text-ink-3">
                                {KIND[i.kind]} · {i.why}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </Panel>
                    ),
                )}
              </div>
            )}
          </AdminSection>
        </div>
      )}
    </AdminPage>
  );
}
