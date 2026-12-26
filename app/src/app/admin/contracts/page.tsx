"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AdminLogin, adminCall } from "@/components/admin-login";
import { AdminLoading, AdminPage, useConfirm } from "@/components/admin-ui";
import { Badge, Button, Field, Notice, Panel, Spinner, cx, inputCls } from "@/components/ui";
import { NETWORK, type Deployment } from "@/lib/config";
import { changedFields, contractGroups, contractKeys, importDeployment, parseDeployment } from "@/lib/deployment";
import type { ContractPreview, ContractSettings } from "@/server/contract-settings";
import type { NodeStatus } from "@/server/borg-node";

const api = "/api/admin/contracts";
const fmt = (at: number) => new Date(at).toLocaleString("zh-TW", { hour12: false });
const message = (e: unknown) => e instanceof Error ? e.message : "無法取得合約設定";
const count = (d: Deployment) => contractKeys.filter((key) => d[key]).length;

export default function ContractsPage() {
  const [data, setData] = useState<ContractSettings>();
  const [login, setLogin] = useState(false);
  const [error, setError] = useState("");
  const [target, setTarget] = useState<number>();
  const [complete, setComplete] = useState(false);

  const load = useCallback(() => {
    return adminCall<ContractSettings>(api).then((result) => {
      setData(result);
      setLogin(false);
      setError("");
      if (result.current && result.current.revision !== result.revision) setTarget(result.current.revision);
    }).catch((e) => {
      if ((e as { status?: number }).status === 401) setLogin(true);
      else setError(message(e));
    });
  }, []);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!target) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let tries = 0;
    const check = async () => {
      const result = await adminCall<ContractSettings>(api).catch(() => null);
      if (stopped) return;
      if (result && result.revision >= target && result.current?.revision === result.revision) {
        setTarget(undefined);
        setData(result);
        setComplete(true);
        setError("");
      } else if (++tries < 45) timer = setTimeout(check, 1500);
      else setError("尚未確認新版本生效。請檢查服務是否已重新啟動，再重新整理核對版本。");
    };
    timer = setTimeout(check, 1500);
    return () => { stopped = true; clearTimeout(timer); };
  }, [target]);

  if (login) return <AdminLogin title="合約地址" onDone={load} />;
  return (
    <AdminPage title="合約地址" description="管理錢包、身分與存證服務使用的公開合約。驗證與儲存設定不會部署合約或送出交易。" width="wide"
      actions={<Link className="text-brand" href="/admin/chain">鏈重置復原 →</Link>}>
      {error && <Notice tone="danger">{error} <button className="underline" onClick={() => window.location.reload()}>重新整理</button></Notice>}
      {!data && !error && <AdminLoading variant="form" rows={2} />}
      {data && <NodeHealth />}
      {data && <Current data={data} />}
      {target && <Notice tone="warn">
        <span className="flex items-center gap-2">{!error && <Spinner />}已儲存第 {target} 版，尚未生效</span>
        {data?.automatic ? "正在重新啟動應用程式。請稍候，畫面會自動確認使用中的版本。" : "請重新啟動此環境的 Next.js 服務，再回到這裡確認版本。"}
      </Notice>}
      {complete && <Notice tone="ok">第 {data?.revision} 版已生效。請重新載入已開啟的錢包頁面。若本次為鏈重置，請前往<Link className="underline" href="/admin/chain">鏈重置復原</Link>檢查待處理項目。</Notice>}
      {data?.managed && <Notice tone="brand">
        <Link href="/admin/activation#contracts" className="font-semibold underline">前往開站檢查</Link>
        <p className="mt-1">核對現有合約或建立部署工單，經站外簽署、收據核對和讀回後生效。正式站採雙人覆核，已授權試辦站採同一人兩把 Passkey。</p>
      </Notice>}
      {data && !data.managed && !target && <Editor key={data.revision} data={data} onSaved={(revision) => { setComplete(false); setTarget(revision); window.scrollTo(0, 0); }} />}
    </AdminPage>
  );
}

/** Info: (20261220 - Luphia) 狀態讀取獨立於編輯中的草稿。節點失聯時保留輸入，伺服器會阻擋驗證與套用。 */
function NodeHealth() {
  const [node, setNode] = useState<NodeStatus>();
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const result: NodeStatus = await fetch("/api/rpc/health", { cache: "no-store", signal: controller.signal })
        .then((res) => res.json()).catch(() => ({ source: "project", status: "unavailable" }));
      if (controller.signal.aborted) return;
      setNode(result);
      if (result.source === "project") timer = setTimeout(refresh, 12_000);
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, []);
  if (!node || node.source !== "project") return null;
  const label = {
    ready: "同步正常", syncing: "同步中", disconnected: "尚未連上其他節點",
    unavailable: "暫時無法連線", "wrong-chain": "鏈 ID 或創世區塊不符",
  }[node.status];
  return (
    <Panel title="BorgChain 自有節點" action={<Badge tone={node.status === "ready" ? "ok" : node.status === "syncing" ? "warn" : "danger"}>{label}</Badge>}>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        {[
          ["目前區塊", node.height?.toLocaleString("zh-TW")], ["已確認區塊", node.finalized?.toLocaleString("zh-TW")],
          ["對等連線", node.peers], ["最新區塊時間", node.ageSeconds === undefined || !node.height ? undefined : `${node.ageSeconds} 秒前`],
        ].map(([key, value]) => <div key={key}><dt className="text-xs text-ink-3">{key}</dt><dd className="mt-1 font-semibold tabular-nums">{value ?? "—"}</dd></div>)}
      </dl>
      {node.historyBase !== undefined && <p className="mt-3 text-sm text-ink-2">
        {node.historyBase ? `可查詢第 ${(node.historyBase + 1).toLocaleString("zh-TW")} 塊起的事件。` : "保留自創世以來的事件。"}
      </p>}
      {node.status !== "ready" && <p className="mt-3 text-sm text-ink-2">
        鏈上操作已暫停。{node.status === "wrong-chain" ? "請部署者核對節點的網路設定與資料卷。" : "節點就緒後會自動恢復，無須重新填寫合約。"}
      </p>}
    </Panel>
  );
}

function Current({ data: { active, revision, current } }: { data: ContractSettings }) {
  const total = count(active);
  return (
    <Panel title={<span className="flex flex-wrap items-center gap-2">{NETWORK.name} <Badge tone={active.deployed ? "ok" : "warn"}>{active.deployed ? "錢包已設定" : total ? "僅獨立合約" : "尚未設定"}</Badge></span>}
      action={total > 0 && <a className="text-sm text-brand" href={"data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify(active, null, 2))} download={NETWORK.key + "-v" + revision + ".json"}>匯出使用中版本</a>}>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        {[
          ["鏈 ID", NETWORK.chainId], ["使用中版本", revision ? "後台 · 第 " + revision + " 版" : total ? "環境設定" : "—"],
          ["合約數量", total], ["起始區塊", active.startBlock ?? "—"],
        ].map(([label, value]) => <div key={label}><dt className="text-xs text-ink-3">{label}</dt><dd className="mt-1 font-semibold tabular-nums">{value}</dd></div>)}
      </dl>
      {current && current.revision === revision && <p className="mt-3 break-words text-xs text-ink-2">{fmt(current.at)} · {current.who} · {current.reason}</p>}
      {total > 0 && <details className="mt-4 border-t border-line pt-3 text-sm">
        <summary className="cursor-pointer text-brand">查看目前地址與創世區塊</summary>
        <dl className="mt-3 divide-y divide-line font-mono text-xs">
          {(["genesisHash", ...contractKeys] as const).map((k) => active[k] && <div key={k} className="grid gap-1 py-2 sm:grid-cols-[11rem_1fr]">
            <dt className="text-ink-2">{k}</dt><dd className="select-all break-all">{active[k]}</dd>
          </div>)}
        </dl>
      </details>}
    </Panel>
  );
}

type Draft = Record<string, string>;
function toDraft(d: Deployment): Draft {
  return Object.fromEntries(Object.entries(d).map(([k, v]) => [k, String(v)]));
}

function Editor({ data, onSaved }: { data: ContractSettings; onSaved: (revision: number) => void }) {
  const confirm = useConfirm();
  const [draft, setDraft] = useState(() => toDraft(data.active));
  const [raw, setRaw] = useState("");
  const [source, setSource] = useState("");
  const [preview, setPreview] = useState<ContractPreview>();
  const [confirming, setConfirming] = useState(false);
  const [edit, setEdit] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [independent, setIndependent] = useState(!data.active.deployed && !!count(data.active));
  const diff = preview ? changedFields(data.active, preview.deployment) : [];

  function stage(d: Deployment, label: string) {
    setDraft(toDraft(d));
    setIndependent(!d.deployed && !!count(d));
    setRaw("");
    setEdit(true);
    setSource(label);
    setPreview(undefined);
    setError("");
  }
  function ingest(text: string) {
    try {
      stage(importDeployment(text, NETWORK.chainId), "已匯入部署檔");
    } catch (e) {
      setRaw("");
      setError(message(e));
    }
  }
  async function validate() {
    setError("");
    setBusy(true);
    try {
      if (draft.startBlock && !/^\d+$/.test(draft.startBlock)) throw new Error("起始區塊只能使用十進位整數");
      const deployment = parseDeployment({
        ...(independent ? { cafecaAnchor: draft.cafecaAnchor, multisig: draft.multisig, sharedAccountImpl: draft.sharedAccountImpl,
          sharedAccountFactory: draft.sharedAccountFactory, genesisHash: draft.genesisHash } : draft),
        chainId: NETWORK.chainId, deployed: !independent,
        startBlock: draft.startBlock?.trim() ? Number(draft.startBlock) : undefined,
      }, NETWORK.chainId);
      const result = await adminCall<ContractPreview>(api, { action: "preview", revision: data.revision, deployment });
      setPreview(result);
      window.scrollTo(0, 0);
    } catch (e) {
      setPreview(undefined);
      setError(message(e));
    } finally { setBusy(false); }
  }
  async function apply() {
    if (!preview || (!diff.length && data.revision > 0)) return;
    setConfirming(true);
    const reason = await confirm({
      title: "套用第 " + (data.revision + 1) + " 版合約設定？",
      body: data.automatic ? "確認後會再次驗證並短暫重啟服務。請確認目前沒有進行中的簽章或上鏈工作。" : "確認後將儲存設定，須手動重新啟動服務才會生效。",
      requireText: String(NETWORK.chainId), input: { label: "變更原因（記入稽核，最多 200 字）", placeholder: "例如新增共同帳戶合約" },
      confirmLabel: data.automatic ? "套用並重啟" : "儲存設定",
    });
    if (reason === false) { setConfirming(false); return; }
    setBusy(true);
    setError("");
    try {
      const { revision } = await adminCall<{ revision: number }>(api, { action: "apply", revision: data.revision, reason,
        token: preview.token, expires: preview.expires, deployment: preview.deployment });
      onSaved(revision);
    } catch (e) {
      setError(message(e) + "。若連線中斷，請先重新整理確認版本。");
    } finally { setConfirming(false); setBusy(false); }
  }

  return (
    <div className="space-y-4">
      <ol className="flex gap-2 text-center text-sm font-medium">
        {["準備地址", "驗證與比對", "確認套用"].map((step, i) => (
          <li key={step} className={cx("flex-1 border-b-2 pb-2", i === (confirming ? 2 : preview ? 1 : 0) ? "border-brand text-brand" : "border-line text-ink-3")}>{i + 1} · {step}</li>
        ))}
      </ol>
      {!preview && <fieldset className="min-w-0 space-y-4" disabled={busy}>
        {!edit ? <Panel title="匯入公開部署檔">
          <p className="mb-3 text-sm text-ink-2">使用部署腳本產生的 JSON 或 CAFECA_DEPLOYMENT 整行。匯入會完整取代草稿，請勿貼上私鑰或 .env 檔案。</p>
          <textarea aria-label="部署 JSON" autoComplete="off" spellCheck={false} value={raw} onChange={(e) => setRaw(e.target.value)} maxLength={16384}
            placeholder={'{ "chainId": ' + NETWORK.chainId + ', "deployed": true, … }'} className="min-h-28 w-full rounded-xl border border-line bg-surface-2 p-3 font-mono text-xs outline-none focus:border-brand" />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={!raw.trim()} onClick={() => ingest(raw)}>載入 JSON</Button>
            <label className="cursor-pointer rounded-xl border border-line px-3 py-2 text-sm font-medium focus-within:ring-2">
              選擇檔案
              <input className="sr-only" type="file" accept=".json,application/json" onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                if (file.size > 16384) return setError("部署檔超過 16 KB，請確認檔案內容");
                try { ingest(await file.text()); } catch { setError("無法讀取檔案"); }
              }} />
            </label>
            <Button size="sm" variant="ghost" onClick={() => stage(data.active, "以目前設定為基礎")}>{count(data.active) ? "編輯目前設定" : "手動填寫"}</Button>
          </div>
        </Panel> : <>
          <Panel title="部署參數" action={<Button size="sm" variant="ghost" onClick={() => { setEdit(false); setError(""); }}>捨棄草稿</Button>}>
            <p className="mb-3 text-sm text-ink-2">{source}，尚未套用。僅填公開地址，選填欄位清空後會移除該項設定。</p>
            {!data.active.deployed && <label className="mb-3 flex gap-2 text-sm"><input type="checkbox" checked={independent} onChange={(e) => setIndependent(e.target.checked)} />僅設定獨立合約（存證、多簽、共同帳戶）</label>}
            <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
              <Field label="起始區塊"><input className={inputCls} inputMode="numeric" placeholder={independent ? "選填" : "必填"} value={draft.startBlock ?? ""} onChange={(e) => setDraft({ ...draft, startBlock: e.target.value })} /></Field>
              <Field label="創世區塊雜湊"><input className={cx(inputCls, "font-mono text-xs")} value={draft.genesisHash ?? ""} placeholder="留白由 RPC 驗證後帶入" onChange={(e) => setDraft({ ...draft, genesisHash: e.target.value.trim() })} /></Field>
            </div>
          </Panel>
          {contractGroups.map(({ title, keys }, index) => {
            const fields = keys.filter((k) => !independent || ["cafecaAnchor", "multisig", "sharedAccountImpl", "sharedAccountFactory"].includes(k));
            if (!fields.length) return null;
            return <details key={title} open={!index || fields.some((k) => draft[k]) || independent} className="rounded-2xl border border-line bg-surface p-4">
              <summary className="cursor-pointer text-sm font-semibold">{title} <Badge tone={index ? "neutral" : "brand"}>{index ? "選填" : "必填"} · {fields.filter((k) => draft[k]).length}/{fields.length}</Badge></summary>
              {index === 4 && <p className="mt-2 text-xs text-ink-2">停用第三版開戶時僅移除 factory3，保留既有身分的第二代驗證合約。</p>}
              <div className="mt-3 grid gap-3 lg:grid-cols-2">
                {fields.map((k) => <Field key={k} label={k}>
                  <input value={draft[k] ?? ""} className={cx(inputCls, "font-mono text-xs")} placeholder="0x…" spellCheck={false} autoComplete="off"
                    onChange={(e) => setDraft({ ...draft, [k]: e.target.value.trim() })} />
                </Field>)}
              </div>
            </details>;
          })}
        </>}
      </fieldset>}
      {preview && <Panel title="鏈上驗證通過" action={<Badge tone="ok">區塊 {preview.block}</Badge>}>
        <p className="mb-3 text-sm text-ink-2">已確認鏈 ID、創世區塊、{preview.count} 個地址的程式碼與 {preview.links} 項合約關聯。驗證有效至 {fmt(preview.expires)}。</p>
        {!diff.length ? <Notice tone="ok">{data.revision ? "與使用中版本相同，無需套用。" : "地址與環境設定一致。確認後將由後台管理，後續環境變數變更不會覆蓋這個版本。"}</Notice> : <>
          {(diff.some((k) => preview.deployment[k] === undefined) || (data.active.deployed && diff.some((k) => ["genesisHash", "factory", "accountImpl", "keyring", "keyring2", "startBlock"].includes(k)))) &&
            <Notice tone="warn">涉及移除合約、身分地址或同步範圍變更，可能影響既有帳戶。請先備份，核對原始部署紀錄與金鑰權限。</Notice>}
          <h3 className="my-3 text-sm font-semibold">變更 {diff.length} 項</h3>
          <div className="divide-y divide-line">
            {diff.map((k) => <div key={k} className="grid gap-1 py-3 text-xs md:grid-cols-[10rem_1fr]">
              <span className="font-mono font-semibold">{k}</span>
              <div className="min-w-0 space-y-1 break-all font-mono">
                <p className="text-ink-3">目前　{String(data.active[k] ?? "未設定")}</p>
                <p className={preview.deployment[k] === undefined ? "text-danger" : "text-brand"}>新版　{String(preview.deployment[k] ?? "移除")}</p>
              </div>
            </div>)}
          </div>
        </>}
      </Panel>}
      {error && <div role="alert"><Notice tone="danger">{error}</Notice></div>}
      {edit && <div className="flex flex-wrap items-center justify-end gap-2">
        {preview && <Button variant="ghost" disabled={busy} onClick={() => { setPreview(undefined); setError(""); }}>返回編輯</Button>}
        <Button busy={busy} variant={preview ? "secondary" : "primary"} onClick={validate}>{preview ? "重新驗證" : "驗證並預覽"}</Button>
        {preview && (diff.length > 0 || !data.revision) && <Button busy={busy} onClick={apply}>{diff.length ? "確認套用" : "轉由後台管理"}</Button>}
      </div>}
      {!edit && data.previous.length > 0 && <Panel title="歷史版本">
        <p className="text-xs text-ink-3">保留最近 10 版。載入歷史版本後仍須驗證並確認，套用時會建立新版本。</p>
        <div className="mt-2 divide-y divide-line">{data.previous.map((v) => <div key={v.revision} className="flex flex-wrap items-center justify-between gap-2 py-3">
          <div className="min-w-0 break-words text-sm"><strong>{v.revision ? "第 " + v.revision + " 版" : "環境設定"}</strong> · {v.reason}
            <p className="text-xs text-ink-3">{fmt(v.at)} · {v.who} · {count(v.deployment)} 個合約</p>
          </div>
          <Button size="sm" variant="secondary" onClick={() => stage(v.deployment, "已載入" + (v.revision ? "第 " + v.revision + " 版" : "環境設定"))}>載入為草稿</Button>
        </div>)}</div>
      </Panel>}
      <p className="text-xs text-ink-3">設定保存在本站資料卷，優先於環境變數。須由管理者核對合約來源及營運金鑰權限。主人合約工廠請至<Link href="/admin/borg" className="text-brand">區塊鏈智能代理</Link>管理。</p>
    </div>
  );
}
