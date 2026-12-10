"use client";

import { useCallback, useEffect, useState } from "react";
import { AdminLogin, adminCall } from "@/components/admin-login";
import { AlertIcon, CheckIcon, XIcon } from "@/components/icons";
import { Badge, Button, Notice, Spinner, cx, errMsg, inputCls } from "@/components/ui";

type Action = "generate" | "rotate" | "edit" | "deploy" | "enable" | "disable";
type Step = { key: string; title: string; ok: boolean | null; value?: string; detail?: string; source?: string; actions?: Action[]; locked?: string; how: string[] };
type Setting = { value: string | number; source: "env" | "admin" | "default" };
type Res = {
  sections: { title: string; steps: Step[] }[];
  keyBackend: string;
  production: boolean;
  settings: Record<"rpcUrl" | "chainId" | "relayPerDay" | "credentialsPerDay", Setting>;
  stats: { owners: number; deployed: number; drones: { issued: number; active: number; unlinked: number }; relaysToday: number; messagesToday: number };
};

const SOURCE_LABEL = { env: "環境變數", admin: "後台設定", default: "預設值" } as const;

/**
 * Borg drone 設定（admin；ADR-15）
 * 左側為依序的設定步驟（狀態、公開值、可執行的操作與說明），右側為非機密設定、使用概況與金鑰原則。
 * 金鑰只能在伺服器或 HSM 內產生，畫面不提供貼上金鑰的欄位，也不顯示任何金鑰的值。
 */
export default function AdminBorgPage() {
  const [data, setData] = useState<Res | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await adminCall<Res>("/api/admin/borg"));
      setNeedLogin(false);
      setErr(null);
    } catch (e) {
      if ((e as { status?: number }).status === 401) setNeedLogin(true);
      else setErr(errMsg(e));
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const act = async (key: string, body: Record<string, unknown>, done: (r: Record<string, unknown>) => string) => {
    setBusy(key);
    setErr(null);
    setMsg(null);
    try {
      const r = await adminCall<Record<string, unknown>>("/api/admin/borg", body);
      setMsg(done(r));
      await load();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  const onAction = (s: Step, a: Action) => {
    if (a === "generate" || a === "rotate") {
      const rotate = a === "rotate";
      if (rotate) {
        const typed = window.prompt(`更換「${s.title}」：${s.key === "issuer" ? "新地址需要 Borg 平台重新認可。" : "舊錢包剩下的 nanite 請先轉回營運金庫。"}\n確認請輸入 ${s.key}`);
        if (typed !== s.key) return;
        return act(`${s.key}:${a}`, { action: "generate", key: s.key, confirm: typed }, (r) => (r.address ? `已更換，新地址 ${r.address}` : "已更換"));
      }
      if (!window.confirm(`產生「${s.title}」？金鑰在伺服器內產生，不會顯示在畫面上。`)) return;
      return act(`${s.key}:${a}`, { action: "generate", key: s.key }, (r) => (r.address ? `已產生，地址 ${r.address}` : "已產生"));
    }
    if (a === "deploy") {
      if (!window.confirm("由代送錢包部署主人合約工廠？部署後地址會自動記錄；有會員使用後就不能更換。")) return;
      return act("factory", { action: "deploy-factory" }, (r) => `工廠已部署：${r.factory}`);
    }
    if (a === "enable") {
      if (!window.confirm("對會員開放 Borg drone？請確認條款 2027-01 版已生效、法務確認已完成。")) return;
      return act("enabled", { action: "enable" }, () => "已對會員開放");
    }
    if (a === "disable") {
      if (!window.confirm("關閉 Borg drone？會員將看不到入口，drone 也無法來取訊息。")) return;
      return act("enabled", { action: "disable" }, () => "已關閉");
    }
  };

  if (needLogin) return <AdminLogin title="Borg drone 設定" onDone={load} />;

  const steps = data?.sections.flatMap((x) => x.steps) ?? [];
  const done = steps.filter((x) => x.ok === true).length;

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Borg drone 設定</h1>
          <p className="text-sm text-ink-2">讓會員成為 drone 主人、CAFECA 擔任主人身分發行者（ADR-15）。依序完成以下步驟後再開放。</p>
        </div>
        <Button variant="secondary" size="sm" onClick={load}>重新檢查</Button>
      </header>

      {data && (
        <div className="rounded-2xl border border-line bg-surface p-4">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium">完成 {done} / {steps.length} 項</span>
            <span className="text-xs text-ink-3">金鑰保存：{data.keyBackend}{data.production ? " · 正式模式" : ""}</span>
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-2">
            <div className="h-full rounded-full bg-ok transition-all" style={{ width: `${(done / Math.max(steps.length, 1)) * 100}%` }} />
          </div>
        </div>
      )}

      {err && <Notice tone="danger">{err}</Notice>}
      {msg && <Notice tone="ok">{msg}</Notice>}

      {!data ? (
        <Spinner className="size-6 text-brand" />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="space-y-5">
            {data.sections.map((sec) => (
              <section key={sec.title}>
                <h2 className="mb-2 text-xs font-medium tracking-wide text-ink-3">{sec.title}</h2>
                <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
                  {sec.steps.map((s) => (
                    <StepRow key={s.key} s={s} busy={busy} onAction={onAction} />
                  ))}
                </div>
              </section>
            ))}
          </div>

          <aside className="space-y-5">
            <SettingsCard settings={data.settings} busy={busy === "settings"} onSave={(patch) => act("settings", { action: "settings", ...patch }, () => "設定已儲存")} />

            <section className="rounded-2xl border border-line bg-surface p-4">
              <h2 className="text-sm font-semibold">使用概況</h2>
              <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
                <Stat label="主人合約" value={`${data.stats.deployed} / ${data.stats.owners}`} />
                <Stat label="drone 已上線" value={data.stats.drones.active} />
                <Stat label="等待上線" value={data.stats.drones.issued} />
                <Stat label="已停止" value={data.stats.drones.unlinked} />
                <Stat label="今日代送" value={data.stats.relaysToday} />
                <Stat label="今日訊息" value={data.stats.messagesToday} />
              </dl>
            </section>

            <section className="rounded-2xl border border-line bg-surface p-4 text-sm text-ink-2">
              <h2 className="text-sm font-semibold text-ink">金鑰原則</h2>
              <ul className="mt-2 list-disc space-y-1 pl-4">
                <li>金鑰只在伺服器或 HSM 內產生，畫面、API 與稽核紀錄都不會出現金鑰的值。</li>
                <li>不提供貼上金鑰：貼上會經過瀏覽器、剪貼簿與擴充功能，也會進入資料庫與備份。</li>
                <li>要沿用既有的金鑰，請在部署環境以環境變數或 HSM 標籤設定，環境變數優先於後台。</li>
                <li>正式模式只允許 HSM；開發與測試網才會加密保存在資料庫。</li>
              </ul>
            </section>
          </aside>
        </div>
      )}
    </div>
  );
}

function StepRow({ s, busy, onAction }: { s: Step; busy: string | null; onAction: (s: Step, a: Action) => void }) {
  const [open, setOpen] = useState(false);
  const buttons = (s.actions ?? []).filter((a) => a !== "edit");
  const LABEL: Record<Action, string> = { generate: "產生", rotate: "更換", edit: "編輯", deploy: "部署", enable: "開放", disable: "關閉" };
  return (
    <div className="px-4 py-3">
      <div className="flex items-start gap-3">
        <StatusDot ok={s.ok} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{s.title}</span>
            {s.source && <Badge>{s.source}</Badge>}
            {s.locked && <Badge tone="warn">已鎖定</Badge>}
          </div>
          {s.value && <CopyValue value={s.value} />}
          {s.detail && <div className={cx("mt-1 text-xs", s.ok === false ? "text-danger" : "text-ink-3")}>{s.detail}</div>}
          {s.locked && <div className="mt-1 text-xs text-ink-3">{s.locked}</div>}
          <button className="mt-1.5 text-xs text-brand" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            {open ? "收起說明" : "設定說明"}
          </button>
          {open && (
            <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-sm text-ink-2">
              {s.how.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          )}
        </div>
        {buttons.length > 0 && (
          <div className="flex shrink-0 gap-2">
            {buttons.map((a) => (
              <Button
                key={a}
                size="sm"
                variant={a === "disable" || a === "rotate" ? "secondary" : "primary"}
                busy={busy === `${s.key}:${a}` || (a === "deploy" && busy === "factory") || ((a === "enable" || a === "disable") && busy === "enabled")}
                disabled={!!busy}
                onClick={() => onAction(s, a)}
              >
                {LABEL[a]}
              </Button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function StatusDot({ ok }: { ok: boolean | null }) {
  return (
    <span
      className={cx(
        "mt-0.5 grid size-6 shrink-0 place-items-center rounded-full",
        ok === true ? "bg-ok-bg text-ok" : ok === false ? "bg-danger-bg text-danger" : "bg-surface-2 text-ink-3",
      )}
      aria-label={ok === true ? "已完成" : ok === false ? "未完成" : "無法檢查"}
    >
      {ok === true ? <CheckIcon className="size-3.5" /> : ok === false ? <XIcon className="size-3.5" /> : <AlertIcon className="size-3.5" />}
    </span>
  );
}

function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const addr = /0x[0-9a-fA-F]{40}/.exec(value)?.[0] ?? value;
  return (
    <button
      className="mt-1 flex max-w-full items-center gap-2 rounded-lg bg-surface-2 px-2 py-1 text-left font-mono text-xs text-ink-2 hover:text-ink"
      onClick={() => navigator.clipboard?.writeText(addr).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })}
      title="複製"
    >
      <span className="min-w-0 break-all">{value}</span>
      <span className="shrink-0 font-sans text-[11px] text-ink-3">{copied ? "已複製" : "複製"}</span>
    </button>
  );
}

function SettingsCard({ settings, busy, onSave }: { settings: Res["settings"]; busy: boolean; onSave: (p: Record<string, string | number>) => void }) {
  const [form, setForm] = useState(() => Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, String(v.value)])) as Record<keyof Res["settings"], string>);
  const FIELDS: { key: keyof Res["settings"]; label: string; numeric?: boolean }[] = [
    { key: "rpcUrl", label: "BorgChain 節點網址" },
    { key: "chainId", label: "chain id", numeric: true },
    { key: "relayPerDay", label: "每位會員每日代送上限", numeric: true },
    { key: "credentialsPerDay", label: "每位會員每日憑證上限", numeric: true },
  ];
  const changed = FIELDS.filter((f) => settings[f.key].source !== "env" && form[f.key] !== String(settings[f.key].value));
  return (
    <section className="rounded-2xl border border-line bg-surface p-4">
      <h2 className="text-sm font-semibold">設定</h2>
      <p className="mt-0.5 text-xs text-ink-3">只有非機密的設定可以在這裡修改；環境變數設定的項目會鎖定。</p>
      <div className="mt-3 space-y-3">
        {FIELDS.map((f) => {
          const locked = settings[f.key].source === "env";
          return (
            <label key={f.key} className="block">
              <span className="mb-1 flex items-center justify-between text-xs text-ink-3">
                {f.label}
                <span>{SOURCE_LABEL[settings[f.key].source]}</span>
              </span>
              <input
                className={cx(inputCls, "h-10 text-sm", f.key === "rpcUrl" && "font-mono text-xs", locked && "opacity-60")}
                value={form[f.key]}
                disabled={locked}
                inputMode={f.numeric ? "numeric" : "url"}
                onChange={(e) => setForm((x) => ({ ...x, [f.key]: e.target.value }))}
              />
            </label>
          );
        })}
      </div>
      <Button
        className="mt-3 w-full"
        size="sm"
        busy={busy}
        disabled={!changed.length}
        onClick={() => onSave(Object.fromEntries(changed.map((f) => [f.key, f.numeric ? Number(form[f.key]) : form[f.key].trim()])))}
      >
        儲存{changed.length ? `（${changed.length} 項）` : ""}
      </Button>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl bg-surface-2 px-3 py-2">
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className="text-lg font-semibold">{value}</dd>
    </div>
  );
}
