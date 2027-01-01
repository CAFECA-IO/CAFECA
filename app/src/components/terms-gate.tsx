"use client";

import { CardSkeleton } from "./skeleton";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import { api, type LocalWallet } from "@/lib/client";

import { Button, Notice, Panel, errMsg } from "./ui";
import { approveAccountText } from "@/lib/approve";

type Upcoming = { version: string; effectiveAt: number; summary: string[] } | null;
type Status = { version: string; hash: string; draft: boolean; accepted: boolean; message: string; upcoming?: Upcoming };

/** Info: (20261004 - Luphia) 條款版本同意：未同意目前版本前，只能看條款與登出 */
export function TermsGate({ w, trial, children }: { w: LocalWallet; trial: boolean; children: ReactNode }) {
  const [st, setSt] = useState<Status | null>(null);
  const [read, setRead] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setSt(await api<Status>("/api/terms"));
      setErr(null);
    } catch {
      if (trial) {
        setSt(null);
        setErr("暫時無法確認試辦條款，請稍後再試。");
        return;
      }
      setSt({ version: "", hash: "", draft: false, accepted: true, message: "" }); // Info: (20261004 - Luphia) 讀不到時不擋（伺服器端送件仍會檢查）
    }
  }, [trial]);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  if (!st && err) return <Panel title="服務條款與隱私權告知">
    <Notice tone="warn">{err}</Notice>
    <Button className="mt-3 w-full" onClick={load}>重新讀取條款</Button>
  </Panel>;
  if (!st) return <CardSkeleton count={1} lines={6} label="載入服務條款中" />;
  if (st.accepted)
    return (
      <>
        {st.upcoming && <UpcomingNotice u={st.upcoming} />}
        {children}
      </>
    );

  const accept = async () => {
    setBusy(true);
    setErr(null);
    try {
      const { signature } = await approveAccountText(w, st.message);
      await api("/api/terms", { version: st.version, signature });
      await load();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="服務條款與隱私權告知">
      <div className="space-y-3 text-sm" data-testid="terms-gate">
        <p>繼續使用前，請閱讀並同意目前版本（{st.version}）的條款。</p>
        {st.draft && <Notice tone="warn">目前是草案版本，定稿後會請你重新同意。</Notice>}
        <div className="flex gap-3">
          <a className="text-brand underline" href="/terms" target="_blank" rel="noreferrer">服務條款</a>
          <a className="text-brand underline" href="/privacy" target="_blank" rel="noreferrer">隱私權告知</a>
        </div>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} data-testid="terms-read" />
          我已閱讀服務條款與隱私權告知
        </label>
        {err && <Notice tone="danger">{err}</Notice>}
        <Button className="w-full" disabled={!read} busy={busy} onClick={accept} testId="terms-accept">以 Passkey 同意</Button>
        <p className="text-xs text-ink-3">{trial ? "本站會保存條款版本、內容雜湊及你的 Passkey 同意簽章。這一步不會送出鏈上交易。" :
          "你的同意會以 Passkey 簽章存證（版本與內容雜湊），可以隨時在「安全」頁查看。"}</p>
      </div>
    </Panel>
  );
}

/** Info: (20261211 - Luphia) 新版條款的生效前公告（可關閉；每個版本只要關一次） */
function UpcomingNotice({ u }: { u: NonNullable<Upcoming> }) {
  const key = `cafeca.terms.dismissed.${u.version}`;
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    try {
      // Deprecated: (20261220 - Luphia) remove eslint-disable
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setHidden(localStorage.getItem(key) === "1");
    } catch {
      setHidden(false);
    }
  }, [key]);
  if (hidden) return null;
  const day = new Date(u.effectiveAt).toLocaleDateString("zh-TW", { timeZone: "Asia/Taipei", year: "numeric", month: "long", day: "numeric" });
  return (
    <div className="mb-3 flex items-start gap-3 rounded-2xl border border-brand/30 bg-brand-bg px-4 py-3 text-sm" role="status" data-testid="terms-upcoming-notice">
      <div className="min-w-0 flex-1">
        <p className="font-medium">服務條款與隱私權告知將於 {day} 更新</p>
        <p className="mt-0.5 text-xs text-ink-2">
          生效後請以 Passkey 重新同意。
          <a className="ml-1 text-brand underline" href={`/terms?v=${u.version}`} target="_blank" rel="noreferrer">
            查看變更重點
          </a>
        </p>
      </div>
      <button
        className="shrink-0 text-xs text-ink-3 hover:text-ink"
        onClick={() => {
          try {
            localStorage.setItem(key, "1");
          } catch {
            /* Info: (20261211 - Luphia) 無法記住時只關閉這一次 */
          }
          setHidden(true);
        }}
        aria-label="關閉"
      >
        知道了
      </button>
    </div>
  );
}

/** Info: (20261004 - Luphia) 「安全」頁：我同意過的條款版本 */
export function TermsSummary() {
  const [st, setSt] = useState<(Status & { acceptedAt: number | null; history: { version: string; at: number }[] }) | null>(null);
  useEffect(() => {
    api<Status & { acceptedAt: number | null; history: { version: string; at: number }[] }>("/api/terms").then(setSt, () => undefined);
  }, []);
  if (!st) return null;
  return (
    <Panel title="服務條款與隱私權告知">
      <div className="space-y-1 text-sm" data-testid="terms-summary">
        <div>
          目前版本 {st.version}：{st.accepted && st.acceptedAt ? `已於 ${new Date(st.acceptedAt).toLocaleString("zh-TW")} 以 Passkey 同意` : "尚未同意"}
        </div>
        {st.history.length > 1 && <div className="text-xs text-ink-3">同意紀錄：{st.history.map((h) => `${h.version}（${new Date(h.at).toLocaleDateString("zh-TW")}）`).join("、")}</div>}
        <div className="flex gap-3 text-xs">
          <a className="text-brand underline" href="/terms" target="_blank" rel="noreferrer">服務條款</a>
          <a className="text-brand underline" href="/privacy" target="_blank" rel="noreferrer">隱私權告知</a>
        </div>
      </div>
    </Panel>
  );
}
