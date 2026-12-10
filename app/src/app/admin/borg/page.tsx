"use client";

import { useCallback, useEffect, useState } from "react";
import { AdminLogin, adminCall } from "@/components/admin-login";
import { CheckIcon, XIcon } from "@/components/icons";
import { Notice, Panel, Spinner, cx, errMsg } from "@/components/ui";

type Item = { key: string; title: string; ok: boolean | null; value?: string; detail?: string; how: string[] };
type Res = {
  items: Item[];
  config: { chainId: number; protocol: string; relayPerDay: number; credentialsPerDay: number };
  stats: { owners: number; deployed: number; drones: { issued: number; active: number; unlinked: number }; relaysToday: number; messagesToday: number };
};

/** Borg drone 設定（admin）：逐項檢查與設定指示。只顯示地址、餘額與是否已設定，不顯示任何金鑰。 */
export default function AdminBorgPage() {
  const [data, setData] = useState<Res | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [err, setErr] = useState<string | null>(null);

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

  if (needLogin) return <AdminLogin title="Borg drone 設定" onDone={load} />;

  const done = data?.items.filter((i) => i.ok).length ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Borg drone 設定</h1>
          <p className="text-sm text-ink-2">會員成為 drone 主人、CAFECA 擔任主人身分發行者所需的設定（ADR-15）。依序完成，全部通過後再開放。</p>
        </div>
        <button onClick={load} className="shrink-0 text-sm text-brand">重新檢查</button>
      </div>
      <Notice>這裡只顯示公開地址、餘額與「是否已設定」。金鑰一律以環境變數或 HSM 設定，不會出現在後台畫面、API 或稽核紀錄中。</Notice>
      {err && <Notice tone="danger">{err}</Notice>}
      {!data ? (
        <Spinner className="size-6 text-brand" />
      ) : (
        <>
          <div className="text-sm text-ink-2">
            完成 {done} / {data.items.length} 項
          </div>
          <ol className="space-y-3">
            {data.items.map((it, i) => (
              <li key={it.key}>
                <Panel>
                  <div className="flex items-start gap-3">
                    <span
                      className={cx(
                        "mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold",
                        it.ok === true ? "bg-ok-bg text-ok" : it.ok === false ? "bg-danger-bg text-danger" : "bg-surface-2 text-ink-3",
                      )}
                      aria-label={it.ok === true ? "已完成" : it.ok === false ? "未完成" : "無法檢查"}
                    >
                      {it.ok === true ? <CheckIcon className="size-3.5" /> : it.ok === false ? <XIcon className="size-3.5" /> : i + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">{it.title}</div>
                      {it.value && <div className="mt-0.5 break-all font-mono text-xs text-ink-2">{it.value}</div>}
                      {it.detail && <div className={cx("mt-0.5 text-xs", it.ok === false ? "text-danger" : "text-ink-3")}>{it.detail}</div>}
                      {it.ok !== true && (
                        <ul className="mt-2 list-disc space-y-0.5 pl-4 text-sm text-ink-2">
                          {it.how.map((h) => (
                            <li key={h}>{h}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </Panel>
              </li>
            ))}
          </ol>
          <Panel title="使用概況">
            <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
              <Stat label="主人合約" value={`${data.stats.deployed} / ${data.stats.owners}`} />
              <Stat label="drone 已上線" value={data.stats.drones.active} />
              <Stat label="等待上線" value={data.stats.drones.issued} />
              <Stat label="已停止" value={data.stats.drones.unlinked} />
              <Stat label="今日代送" value={data.stats.relaysToday} />
              <Stat label="今日訊息" value={data.stats.messagesToday} />
            </div>
            <div className="mt-3 text-xs text-ink-3">
              chain id {data.config.chainId} · Borg 協定 <span className="font-mono">{data.config.protocol}</span> · 每人每日代送 {data.config.relayPerDay} 筆、憑證 {data.config.credentialsPerDay} 個
            </div>
          </Panel>
        </>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl border border-line px-3 py-2">
      <div className="text-xs text-ink-3">{label}</div>
      <div className="text-lg font-semibold">{value}</div>
    </div>
  );
}
