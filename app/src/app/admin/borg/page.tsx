"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { isAddress } from "viem";
import { AdminLogin, adminCall, authorizedCall } from "@/components/admin-login";
import { AdminLoading, AdminPage, AdminSection, AdminStat, CopyValue, StatusDot, useConfirm, useToast } from "@/components/admin-ui";
import { Badge, Button, Panel, cx, inputCls } from "@/components/ui";

type Action = "generate" | "rotate" | "edit" | "deploy" | "import" | "enable" | "disable";
type Step = { key: string; title: string; ok: boolean | null; value?: string; detail?: string; source?: string; actions?: Action[]; locked?: string; how: string[] };
type Setting = { value: string | number; source: "env" | "admin" | "default" };
type Res = {
  sections: { title: string; steps: Step[] }[];
  keyBackend: string;
  production: boolean;
  managed: boolean;
  operations: boolean;
  settings: Record<"rpcUrl" | "chainId" | "relayPerDay" | "credentialsPerDay", Setting>;
  stats: { owners: number; deployed: number; drones: { issued: number; active: number; unlinked: number }; relaysToday: number; messagesToday: number };
};

const SOURCE_LABEL = { env: "環境變數", admin: "後台設定", default: "預設值" } as const;

/**
 * Info: (20261210 - Luphia)
 * Borg drone 設定（admin；ADR-15）
 * 左側為依序的設定步驟（狀態、公開值、可執行的操作與說明），右側為非機密設定、使用概況與金鑰原則。
 * 金鑰只能在伺服器或 HSM 內產生，畫面不提供貼上金鑰的欄位，也不顯示任何金鑰的值。
 */
export default function AdminBorgPage() {
  const [data, setData] = useState<Res | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const confirm = useConfirm();

  const load = useCallback(async () => {
    try {
      setData(await adminCall<Res>("/api/admin/borg"));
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

  const act = async (key: string, body: Record<string, unknown>, done: (r: Record<string, unknown>) => string) => {
    setBusy(key);
    try {
      const r = await authorizedCall<Record<string, unknown>>("/api/admin/borg", "borg", body);
      toast.ok(done(r));
      await load();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };

  const onAction = async (s: Step, a: Action) => {
    if (a === "rotate") {
      const ok = await confirm({
        title: `更換「${s.title}」？`,
        body: (
          <>
            <p>舊金鑰會立即停用，新金鑰在伺服器或 HSM 內產生，不會顯示在畫面上。</p>
            <p>{s.key === "issuer" ? "新的發行者地址需要 Borg 平臺重新認可，期間無法簽發主人憑證。" : "請先把舊錢包剩下的 BOLT 轉回營運金庫。"}</p>
          </>
        ),
        confirmLabel: "更換",
        tone: "danger",
        requireText: s.key,
      });
      if (ok === false) return;
      return act(`${s.key}:${a}`, { action: "generate", key: s.key, confirm: s.key }, (r) => (r.address ? `已更換，新地址 ${r.address}` : "已更換"));
    }
    if (a === "generate") {
      const ok = await confirm({ title: `產生「${s.title}」？`, body: "金鑰在伺服器或 HSM 內產生，不會顯示在畫面上；之後只會顯示對應的公開地址。", confirmLabel: "產生" });
      if (ok === false) return;
      return act(`${s.key}:${a}`, { action: "generate", key: s.key }, (r) => (r.address ? `已產生，地址 ${r.address}` : "已產生"));
    }
    if (a === "import") {
      const factory = await confirm({ title: "匯入主人合約工廠", body: "請填寫已部署工廠的公開地址。驗證不會送出交易。", input: { label: "CafecaBorgOwnerFactory", placeholder: "0x…" }, confirmLabel: "驗證地址" });
      if (factory === false) return;
      if (!isAddress(factory)) return toast.error("請填寫有效的工廠地址");
      const previous = s.value ?? null;
      setBusy("factory:import");
      try {
        const v = await authorizedCall<{ factory: string; protocol: string; chainId: number }>("/api/admin/borg", "borg", { action: "check-factory", factory, previous });
        const ok = await confirm({
          title: "使用已驗證的工廠？",
          body: <div className="space-y-2 break-all"><p>目前　{previous ?? "未設定"}</p><p>新版　{v.factory}</p><p>協定　{v.protocol}</p><p>鏈 ID {v.chainId} 與地址推導驗證通過。會員啟用主人合約後不能再更換。</p></div>,
          requireText: String(v.chainId), confirmLabel: "儲存工廠地址",
        });
        if (ok !== false) await act("factory:import", { action: "import-factory", factory: v.factory, previous }, () => "已匯入主人合約工廠");
      } catch (e) { toast.error(e); } finally { setBusy(null); }
      return;
    }
    if (a === "deploy") {
      const again = s.ok === true;
      const ok = await confirm(
        again
          ? { title: "重新部署主人合約工廠？", body: "目前的工廠在鏈上正常運作，通常不需要重新部署。重新部署會改用新的工廠地址並花費代送錢包的 BOLT；有會員啟用主人合約後就不能再更換。", confirmLabel: "重新部署", tone: "danger" }
          : { title: "部署主人合約工廠？", body: "由代送錢包送出部署交易，地址會自動記錄。有會員啟用主人合約後就不能更換工廠。", confirmLabel: "部署" },
      );
      if (ok === false) return;
      return act("factory", { action: "deploy-factory" }, (r) => `工廠已部署：${r.factory}`);
    }
    if (a === "enable") {
      const ok = await confirm({ title: "對會員開放區塊鏈智能代理？", body: "開放前請確認條款 2027-01 版已生效、法務確認已完成。會員會在設定頁看到區塊鏈智能代理入口。", confirmLabel: "開放" });
      if (ok === false) return;
      return act("enabled", { action: "enable" }, () => "已對會員開放");
    }
    if (a === "disable") {
      const ok = await confirm({ title: "關閉區塊鏈智能代理？", body: "會員將看不到入口，區塊鏈智能代理也無法來取訊息；已存的對話與主人合約不受影響，之後可以再開放。", confirmLabel: "關閉", tone: "danger" });
      if (ok === false) return;
      return act("enabled", { action: "disable" }, () => "已關閉");
    }
  };

  if (needLogin) return <AdminLogin title="區塊鏈智能代理設定" onDone={load} />;

  const steps = data?.sections.flatMap((x) => x.steps) ?? [];
  const done = steps.filter((x) => x.ok === true).length;

  return (
    <AdminPage
      title="區塊鏈智能代理設定"
      description="讓會員成為區塊鏈智能代理主人、CAFECA 擔任主人身分發行者（ADR-15）。依序完成以下步驟後再開放。"
      actions={<Button variant="secondary" size="sm" onClick={load}>重新檢查</Button>}
      width="wide"
    >
      {data?.operations && <Panel title="專用鏈營運">
        <p className="text-sm leading-6 text-ink-2">查看各席待領獎勵、實收與手續費，設定收款帳戶和代理服務。每項變更都會先列出內容供核對。</p>
        <Link className="mt-3 inline-flex rounded-xl bg-brand px-5 py-3 text-sm font-semibold text-white" href="/admin/borg/operations">節點收益與代理 →</Link>
      </Panel>}
      {data?.managed && !data.operations && <Panel title="託管站台">
        <p className="text-sm leading-6 text-ink-2">請由維運人員管理金鑰與節點。已授權的管理員可用兩把 Passkey 核准工廠工單和匯入。試辦站須先讀回錢包。</p>
        <Link className="mt-2 inline-block text-sm font-medium text-brand" href="/admin/activation#contracts">前往開站檢查 →</Link>
      </Panel>}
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


      {!data ? (
        <AdminLoading variant="cards" />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="space-y-5">
            {data.sections.map((sec) => (
              <AdminSection key={sec.title} title={sec.title}>
                <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
                  {sec.steps.map((s) => (
                    <StepRow key={s.key} s={s} busy={busy} onAction={onAction} />
                  ))}
                </div>
              </AdminSection>
            ))}
          </div>

          <aside className="space-y-5">
            {!data.operations && <SettingsCard settings={data.settings} busy={busy === "settings"} onSave={(patch) => act("settings", { action: "settings", ...patch }, () => "設定已儲存")} />}

            <Panel title="使用概況">
              <div className="grid grid-cols-2 gap-2">
                <AdminStat compact label="主人合約" value={`${data.stats.deployed} / ${data.stats.owners}`} />
                <AdminStat compact label="已上線" value={data.stats.drones.active} />
                <AdminStat compact label="等待上線" value={data.stats.drones.issued} />
                <AdminStat compact label="已停止" value={data.stats.drones.unlinked} />
                <AdminStat compact label="今日代送" value={data.stats.relaysToday} />
                <AdminStat compact label="今日訊息" value={data.stats.messagesToday} />
              </div>
            </Panel>

            <Panel title="金鑰原則">
              <ul className="list-disc space-y-1 pl-4 text-sm text-ink-2">
                <li>金鑰只在伺服器或 HSM 內產生，畫面、API 與稽核紀錄都不會出現金鑰的值。</li>
                <li>不提供貼上金鑰：貼上會經過瀏覽器、剪貼簿與擴充功能，也會進入資料庫與備份。</li>
                <li>要沿用既有的金鑰，請在部署環境以環境變數或 HSM 標籤設定，環境變數優先於後台。</li>
                <li>正式模式只允許 HSM；非正式模式才會加密保存在資料庫。</li>
              </ul>
            </Panel>
          </aside>
        </div>
      )}
    </AdminPage>
  );
}

function StepRow({ s, busy, onAction }: { s: Step; busy: string | null; onAction: (s: Step, a: Action) => void }) {
  const [open, setOpen] = useState(false);
  const buttons = (s.actions ?? []).filter((a) => a !== "edit");
  const LABEL: Record<Action, string> = { generate: "產生", rotate: "更換", edit: "編輯", deploy: "部署", import: "匯入地址", enable: "開放", disable: "關閉" };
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
          {s.value && <CopyValue value={s.value} copy={/0x[0-9a-fA-F]{40}/.exec(s.value)?.[0]} />}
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
          <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
            {buttons.map((a) => (
              <Button
                key={a}
                size="sm"
                variant={a === "disable" || a === "rotate" || (a === "deploy" && s.ok === true) ? "secondary" : "primary"}
                busy={busy === `${s.key}:${a}` || (a === "deploy" && busy === "factory") || ((a === "enable" || a === "disable") && busy === "enabled")}
                disabled={!!busy}
                onClick={() => onAction(s, a)}
              >
                {a === "deploy" && s.ok === true ? "重新部署" : LABEL[a]}
              </Button>
            ))}
          </div>
        )}
      </div>
    </div>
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
    <Panel title="設定">
      <p className="-mt-2 text-xs text-ink-3">只有非機密的設定可以在這裡修改；環境變數設定的項目會鎖定。</p>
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
    </Panel>
  );
}
