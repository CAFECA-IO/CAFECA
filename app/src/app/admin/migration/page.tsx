"use client";

import { useCallback, useEffect, useState } from "react";
import { AdminLogin, adminCall, passkeyAssertion } from "@/components/admin-login";
import { AdminLoading, AdminPage, useConfirm } from "@/components/admin-ui";
import { Badge, Button, Notice, Panel, cx } from "@/components/ui";
import type { Proof } from "@/server/migration/approval";
import type { Readiness } from "@/server/migration/readiness";
import { explain, stages, steps } from "./messages";

const api = "/api/admin/migrations";
type Status = Readiness & { canManage: boolean };
const fmt = (at?: number) => (at ? new Date(at).toLocaleString("zh-TW", { hour12: false }) : "尚未執行");
const message = (e: unknown) =>
  e instanceof DOMException
    ? "Passkey 驗證已取消或逾時。"
    : e instanceof Error
      ? explain(e.message)
      : "連線中斷，請重新整理確認結果。";
const operations = {
  connect: ["核准演練配對", "核對作業編號、維運端提供的公開指紋與目標網址。配對只允許演練，原站持續服務。"],
  preflight: ["執行預檢", "比對兩端設定與金鑰摘要。重新預檢會使原演練結果失效。"],
  rehearse: ["開始隔離演練", "來源繼續提供服務。經核准的資料將加密傳送至 production 隔離卷，請確認兩端已完成備份。"],
  freeze: ["停止來源寫入", "cafeca.io 將暫停登入、交易與排程。維運人員需確認排空並接續移交。交出寫入權之後不可回切。"],
  retry: ["重試中斷作業", "將按目前版本重試。已核對的分段可以重用。"],
  cancel: ["中止本次作業", "來源繼續提供服務。保留控制紀錄與隔離資料，供維運人員安全清理。"],
};
type Action = keyof typeof operations;
const running = ["EXPORTING", "REHEARSING", "FREEZING", "FROZEN", "TRANSFERRING", "VERIFYING", "OPENING"];

export default function Migration() {
  const [data, setData] = useState<Status>();
  const [login, setLogin] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<Action>();
  const [note, setNote] = useState("");
  const confirm = useConfirm();
  const load = useCallback(() => {
    return adminCall<Status>(api)
      .then((report) => {
        setData(report);
        setLogin(false);
        setError("");
      })
      .catch((e) => {
        const status = (e as { status?: number }).status;
        if (status === 401 || status === 403) setData(undefined);
        if (status === 401) setLogin(true);
        else setError(status === 403 ? "僅管理員與稽核人員可查看移交狀態。" : message(e));
      });
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!data || busy || !running.includes(data.phase) || data.error) return;
    const timer = setInterval(load, 10_000);
    return () => clearInterval(timer);
  }, [load, busy, data]);

  async function act(action: Action) {
    if (busy || !data) return;
    const [title, body] = operations[action];
    const summary = action === "retry" ? (data.report?.summary ?? data.summary) : data.summary;
    const notice =
      data.rehearsalOnly && ["preflight", "rehearse", "retry"].includes(action)
        ? " 這次操作會把資料密鑰與指定的本機服務簽署金鑰加密送至 production 做記憶體內驗證。" +
          (data.usesLegacySecret ? " 原站沿用登入密鑰保護既有資料，該密鑰也會送驗。" : "") +
          (summary?.sourceOnlyBorgKeys
            ? " BORG 推導、發行者、代送金鑰與密文只留原站。目標僅驗證公開參照與主人合約地址，無法驗證簽發或代送能力。"
            : "") +
          (summary?.sourceOnlyOperators
            ? ` 舊版付款代理共 ${summary.sourceOnlyOperators} 筆，私鑰留在原站。演練只核對代理紀錄和公開地址參照，無法驗證付款能力。`
            : "")
        : "";
    const reason = await confirm({
      title,
      body: body + notice,
      confirmLabel: "用 Passkey 確認",
      tone: ["freeze", "cancel"].includes(action) ? "danger" : "default",
      requireText: action === "freeze" ? "cafeca.io" : action === "connect" ? data.pendingPin?.slice(0, 8) : undefined,
      input: { label: "操作原因（最多 200 字，請勿填入敏感資訊）", minLength: 1 },
    });
    if (reason === false) return;
    setBusy(action);
    setNote("");
    try {
      const payload = {
        id: data.id,
        revision: data.revision,
        action,
        reason,
        confirm: action === "freeze" ? "cafeca.io" : action === "connect" ? data.pendingPin : undefined,
      };
      const proof = await adminCall<Proof>(api, { ...payload, step: "challenge" });
      const credential = await passkeyAssertion(proof.challenge);
      await adminCall(api, { ...payload, step: "approve", proof, credential });
      setNote(title + "已受理。");
      await load();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(undefined);
    }
  }

  if (login) return <AdminLogin title="環境遷移" onDone={load} migration />;
  return (
    <AdminPage
      title="環境遷移"
      description="保留 cafeca.io 網域與既有帳號，將服務和資料移交至 Caloud production。"
      width="wide"
      actions={
        <Button variant="secondary" onClick={load} disabled={!!busy}>
          重新檢查
        </Button>
      }
    >
      {error && <Notice tone="danger">{error}</Notice>}
      {!error && note && <Notice tone="ok">{note}</Notice>}
      {!data && !error && <AdminLoading variant="form" rows={3} />}
      {data && <Dashboard data={data} busy={busy} act={act} />}
    </AdminPage>
  );
}

function Dashboard({ data: d, busy, act }: { data: Status; busy?: Action; act: (a: Action) => void }) {
  const [step, label, help] = stages[d.phase];
  const source = d.side === "source";
  const node = d.node.source === "project" ? d.node : undefined;
  const report = d.report ?? d.rehearsal;
  const summary = report?.summary ?? d.summary;
  const chain = report?.chain;
  const open = ["ACTIVE", "COMPLETE"].includes(d.phase);
  const writable = open
    ? "production 可寫"
    : source && (step <= 1 || d.phase === "ABORTED")
      ? "來源可寫"
      : d.phase === "RELEASED"
        ? "來源永久停寫"
        : d.side === "other"
          ? "僅供查閱"
          : d.paired || d.revision
            ? "本站停寫"
            : "尚未配對";
  const ready = d.paired && d.canManage && source;
  const initial = d.phase === "PREFLIGHT" || d.phase === "PREPARED";
  const failures = Array.from(new Set(d.error ? [d.error, ...d.errors] : d.errors));
  const button = (a: Action, variant: "secondary" | "danger" | "primary" | "ghost" = "primary") => (
    <Button testId={"migration-" + a} variant={variant} busy={busy === a} disabled={!!busy} onClick={() => act(a)}>
      {operations[a][0]}
    </Button>
  );

  return (
    <>
      <Panel title={label} action={<Badge tone={open ? "ok" : step >= 2 ? "warn" : "brand"}>{writable}</Badge>}>
        <ol className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {steps.map((name, i) => (
            <li
              key={name}
              aria-current={step === i ? "step" : undefined}
              className={cx(
                "border-t-2 pt-2 text-sm",
                i <= step ? "border-brand font-medium text-brand" : "border-line text-ink-3",
              )}
            >
              <span className="mr-1.5 text-xs tabular-nums">{String(i + 1).padStart(2, "0")}</span>
              {name}
            </li>
          ))}
        </ol>
        <p className="text-sm leading-relaxed text-ink-2" aria-live="polite">
          {help}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {!d.canManage && <Badge>稽核唯讀</Badge>}
          {source && d.canManage && d.pendingPin && button("connect")}
          {ready && initial && !d.errors.length && button("preflight", d.preflight ? "secondary" : "primary")}
          {ready && initial && d.preflight && !d.errors.length && button("rehearse")}
          {ready &&
            !d.rehearsalOnly &&
            d.rotation?.ready &&
            d.phase === "PREPARED" &&
            d.fresh &&
            d.targetCheck?.ready &&
            !d.errors.length &&
            button("freeze", "danger")}
          {ready && d.phase === "PREPARED" && !d.fresh && <Badge tone="warn">演練已過期，請重新執行</Badge>}
          {ready && d.retryable && ["EXPORTING", "REHEARSING"].includes(d.phase) && button("retry", "secondary")}
          {ready &&
            d.revision > 0 &&
            (initial || ["EXPORTING", "REHEARSING"].includes(d.phase)) &&
            button("cancel", "ghost")}
          <span className="text-xs text-ink-3">
            版本 {d.revision} · {fmt(d.updated)}
          </span>
        </div>
      </Panel>
      {source && d.rehearsalOnly && (
        <Notice tone="warn">
          <strong>僅限演練</strong> · {d.target}　原站維持寫入，這組配對無法停寫或切換。
          {d.pendingPin && <div className="mt-2 break-all font-mono text-xs">公開指紋 {d.pendingPin}</div>}
          <div className="mt-2">
            預檢與演練會分別要求 Passkey 核准，僅在目標的記憶體中核驗指定的服務簽署金鑰與資料密鑰。
          </div>
          {d.usesLegacySecret && (
            <div>原站使用登入密鑰保護舊資料。核准送驗時也會包含此密鑰，目標登入仍使用獨立密鑰。</div>
          )}
        </Notice>
      )}
      {!!failures.length && (
        <Notice tone={d.error ? "danger" : "warn"}>
          <ul className="space-y-1">
            {failures.map((code) => (
              <li key={code}>{explain(code)}</li>
            ))}
          </ul>
        </Notice>
      )}
      {source && !d.rehearsalOnly && d.targetCheck && !d.targetCheck.ready && initial && (
        <Notice tone="warn">目前只可演練。請先完成目標的正式模式、HSM 和網域設定，再重新預檢。</Notice>
      )}
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel
          title="移交對象"
          action={<Badge tone={d.paired ? "ok" : "neutral"}>{d.paired ? "已配對" : "未配對"}</Badge>}
        >
          <dl className="space-y-3">
            <Row name="來源" value={d.source} />
            <Row name="目標" value={d.target} />
            <Row
              name="本站"
              value={`${source ? "來源" : d.side === "target" ? "目標" : "其他環境"} · ${d.environment}`}
            />
            <Row name="目標專案" value={d.project} />
            {d.id && <Row name="作業編號" value={d.id} />}
            {d.expires && <Row name="配對期限" value={fmt(d.expires)} />}
            <Row name="本站正式模式與 HSM" value={d.readyForProduction ? "已配置" : "待確認"} />
            {d.targetCheck && (
              <>
                <Row name="目標預檢" value={fmt(d.targetCheck.at)} />
                <Row name="可接收容量" value={`${(d.targetCheck.available / 1024 ** 3).toFixed(2)} GiB`} />
              </>
            )}
          </dl>
        </Panel>
        <Panel
          title="BorgChain 歷史"
          action={
            <Badge tone={chain || node?.status === "ready" ? "ok" : "neutral"}>
              {chain ? "已核對" : (node?.status ?? "外部節點")}
            </Badge>
          }
        >
          <dl className="space-y-3">
            <Row name="部署起點" value="235" />
            <Row name="本站歷史基準" value={node?.historyBase} />
            <Row name="本站確認高度" value={node?.finalized} />
            <Row name="目標預檢高度" value={d.targetCheck?.height} />
            <Row name="目標驗收高度" value={chain?.height} />
            <Row
              name="合約 / 相依關係"
              value={
                chain
                  ? `${chain.codes} / ${chain.links}`
                  : d.targetCheck && `${d.targetCheck.codes} / ${d.targetCheck.links}`
              }
            />
            <Row name="可索引事件" value={chain?.events} />
          </dl>
        </Panel>
      </div>
      {source && (
        <Panel title="換鑰與身分延續" action={<Badge tone="warn">正式移交暫停</Badge>}>
          {d.rotation ? (
            <>
              <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
                {([
                  ["帳戶", d.rotation.accounts], ["後台人員", d.rotation.staff],
                  ["已知舊來源", d.rotation.origins], ["未登記來源", d.rotation.unknownOrigins],
                  ["登入代號", d.rotation.subjects], ["機構同人代號", d.rotation.aliases],
                  ["過渡期簽發紀錄", d.rotation.witnessed], ["已接續舊客戶", d.rotation.linked],
                  ["待核對舊代號", d.rotation.missing], ["證件索引", d.rotation.indexes],
                  ["智能代理代號", d.rotation.agentSubjects], ["代號衝突", d.rotation.agentConflicts],
                  ["BORG 主人", d.rotation.borgOwners], ["BORG 本人參照", d.rotation.borgReferences],
                  ["外部服務連結", d.rotation.externalLinks],
                  ["舊代號補建截止", d.rotation.legacyUntil ? fmt(d.rotation.legacyUntil) : "未啟用"],
                ] as const).map(([name, value]) => (
                  <div key={name}><dt className="text-xs text-ink-2">{name}</dt><dd className="font-semibold">{value ?? "無法確定"}</dd></div>
                ))}
              </dl>
              <ul className="mt-4 list-disc space-y-1 pl-5 text-sm text-ink-2">
                {d.rotation.blockers.map((code) => <li key={code}>{explain(code)}</li>)}
              </ul>
            </>
          ) : <Notice tone="warn">尚無法確認原站的身分清冊及舊權撤除狀態。</Notice>}
          <p className="mt-4 text-xs text-ink-2">以上為唯讀盤點。同鑰演練結果無法證明已換鑰，正式移交仍須通過全部驗收。</p>
        </Panel>
      )}
      {summary && (
        <Panel title={report ? (report.kind === "final" ? "最終清單" : "演練清單") : "來源盤點"}>
          <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
            {(
              [
                ["身分", summary.accounts],
                ["管理員", summary.admins],
                ["身分金鑰", summary.keys],
                ["已撤銷", summary.revoked],
                ["KYC 帳戶", summary.kyc],
                ["法人", summary.entities],
                ["票券", summary.tickets],
                ["待上鏈", summary.pending],
                ["稽核紀錄", summary.audit],
                ["舊版聊天訊息", summary.legacyMessages ?? 0],
                ["舊版聊天附件", summary.legacyAttachments ?? 0],
                ["私鑰留在原站的付款代理", summary.sourceOnlyOperators ?? 0],
                ["留在原站的 BORG 金鑰", summary.sourceOnlyBorgKeys ?? 0],
                ["已核對的 BORG 主人合約", summary.verifiedBorgOwners ?? 0],
                ["失效項目", summary.invalidated],
                ["檔案", summary.files],
                ["容量（MiB）", (summary.bytes / 1048576).toFixed(2)],
              ] as const
            ).map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs text-ink-3">{k}</dt>
                <dd className="mt-1 text-lg font-semibold tabular-nums">{v.toLocaleString("zh-TW")}</dd>
              </div>
            ))}
          </dl>
          {!!summary.sourceOnlyBorgKeys && (
            <p className="mt-4 text-sm text-ink-2">
              原站已核對 BORG
              主人合約的推導金鑰、發行者與代送地址。三把金鑰和密文只留原站。目標只核對公開參照和主人合約地址，無法驗證簽發或代送能力。正式移交前仍須完成
              HSM 驗收。
            </p>
          )}
          {!!summary.sourceOnlyOperators && (
            <p className="mt-4 text-sm text-ink-2">
              舊版付款代理已在原站核對私鑰和登記地址。隔離卷僅保存代理紀錄與公開地址參照。這次演練無法驗證付款能力，正式移交仍須另行完成金鑰保管與驗收。
            </p>
          )}
          {!!(summary.legacyMessages || summary.legacyAttachments) && (
            <p className="mt-4 text-sm text-ink-3">
              舊版訊息與附件密文會原樣保存。演練核對附件索引、大小與傳輸摘要，不解密或匯入 DropHere。
            </p>
          )}
          {report && <p className="mt-4 break-all font-mono text-xs text-ink-3">SHA-256 · {report.digest}</p>}
        </Panel>
      )}
      {!!d.audit.length && (
        <Panel title="近期移交紀錄">
          <ol className="divide-y divide-line text-sm">
            {d.audit
              .slice()
              .reverse()
              .map((e, i) => (
                <li className="flex flex-wrap justify-between gap-2 py-2" key={i}>
                  <span>
                    {stages[e.phase][1]} · {e.action}
                  </span>
                  <time className="text-ink-3">{fmt(e.at)}</time>
                </li>
              ))}
          </ol>
        </Panel>
      )}
    </>
  );
}
function Row({ name, value }: { name: string; value?: string | number }) {
  return (
    <div className="flex items-start justify-between gap-4 text-sm">
      <dt className="shrink-0 text-ink-3">{name}</dt>
      <dd className="break-all text-right font-medium tabular-nums">{value?.toLocaleString("zh-TW") ?? "—"}</dd>
    </div>
  );
}
