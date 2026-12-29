import { useRef, useState, type ReactNode } from "react";
import { CafecaMark, CafecaWordmark } from "../components/cafeca-logo";
import { type Fact, MAX_BUNDLE, type Reason, ProofError, ensure, parseJSON, subjects } from "./profile";
import { type Locked, type Unlock } from "./protection";
import { type Local } from "./storage";

export type Run = (action: () => Promise<void>) => void;
export type Screen = { state: Local; save: (state: Local) => void; run: Run; busy: boolean };
export const date = (ms: number) => new Date(ms).toLocaleString("zh-TW", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});
export const printable = (pin: string) => pin.match(/.{1,8}/g)?.join(" ");
const messages: Record<Reason, string> = {
  invalid: "內容不完整、格式或簽章不符。請核對來源，勿依此放行。",
  unknown: "尚無可信的簽發資料。請從獨立管道核對來源和指紋。",
  scope: "要求的項目或用途不相符。只接受已選擇的單一條件。",
  stale: "狀態資料過舊，無法確認。請向簽發者取得新的整批狀態。",
  expired: "申請、連線或證明已過期。請核對日期並重新準備。",
  revoked: "憑證已撤銷，或來源試圖撤回撤銷紀錄。請聯絡簽發者。",
  clock: "裝置時間或簽發資料倒退。請核對雙方時間和最新狀態。",
  used: "本次操作已結束，或其他分頁剛更新資料。請重新開始。",
  unlock: "未解鎖。請使用原裝置的離線 Passkey 或正確密語。首次設定需支援 PRF 的裝置，也可自行選擇密語。",
  mismatch: "本次配對或原申請不相符。請核對兩台裝置的步驟。",
  storage: "無法安全保存。請檢查瀏覽器儲存權限、剩餘空間及證明數量。",
  rollback: "本機紀錄的版本不一致。為避免重複出示，已停止使用這份資料。請保留原裝置並聯絡簽發者。",
};
export function message(err: unknown) {
  return messages[err instanceof ProofError ? err.reason : "invalid"];
}
export function useTask() {
  const gate = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run: Run = async action => {
    if (gate.current) return;
    gate.current = true;
    setError("");
    setBusy(true);
    try { await action(); }
    catch (err) { setError(message(err)); }
    finally { gate.current = false; setBusy(false); }
  };
  return { busy, run, error, clear: () => setError("") };
}

export function Brand({ offline }: { offline: string }) {
  return <header>
    <a href="#home" aria-label="CAFECA 離線工具首頁"><CafecaWordmark /></a>
    <span className="availability" role="status"><i className={["離線可用", "單檔離線版"].includes(offline) ? "ready" : ""} />{offline}</span>
  </header>;
}
export function Heading({ label, children, desc }: { label: string; children: ReactNode; desc?: ReactNode }) {
  return <div className="head">
    <p className="eyebrow">{label}</p><h1>{children}</h1>
    {desc && <p className="lead">{desc}</p>}
  </div>;
}
export function Action({ children, secondary, onClick, disabled, href }: {
  children: ReactNode; secondary?: boolean; onClick?: () => void; disabled?: boolean; href?: string;
}) {
  const className = secondary ? "action alt" : "action";
  const content = <><CafecaMark />{children}</>;
  return href ? <a className={className} href={href}>{content}</a> :
    <button type="button" className={className} onClick={onClick} disabled={disabled}>{content}</button>;
}
export function Back({ onClick, children = "取消並返回" }: { onClick?: () => void; children?: ReactNode }) {
  return onClick ? <button type="button" className="quiet" onClick={onClick}>{children}</button>
    : <a href="#home" className="quiet">{children}</a>;
}
export function Badge({ sample }: { sample: boolean }) {
  return sample ? <strong className="sample">示範資料 · 無實際身分效力</strong> : null;
}
export function Download({ data, name, children }: { data: unknown; name: string; children: ReactNode }) {
  function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name + ".json";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <Action onClick={download} secondary>{children}</Action>;
}
export function ReadFile({ run, onValue, children }: { run: Run; onValue: (raw: unknown) => Promise<void>; children: ReactNode }) {
  return <label className="action alt file">
    <CafecaMark />{children}
    <input type="file" accept=".json,application/json" onChange={event => {
      const input = event.currentTarget, file = input.files?.[0];
      input.value = "";
      if (file) run(async () => { ensure(file.size <= MAX_BUNDLE); await onValue(parseJSON(await file.text())); });
    }} />
  </label>;
}
export function PickFact({ available, onPick }: { available: Fact[]; onPick: (f: Fact) => void }) {
  return <div className="choices">
    {available.map(f => <button className="choice" type="button" onClick={() => onPick(f)} key={f}>
      <span className="symbol"><CafecaMark /></span>
      <span><strong>{subjects[f].label}</strong><small>{subjects[f].purpose} · {f === "age_over_18" ? "不透露生日與姓名" : "會顯示完整姓名"}</small></span>
      <span className="arrow" aria-hidden>›</span></button>)}
  </div>;
}
export function Check({ children, checked, change }: { children: ReactNode; checked: boolean; change: (v: boolean) => void }) {
  return <label className="check"><input type="checkbox" checked={checked} onChange={e => change(e.target.checked)} /><span>{children}</span></label>;
}

export function UnlockBox({ existing, onUnlock, label, disabled, busy, run }: {
  existing?: Locked; onUnlock: (unlock: Unlock) => Promise<void>; label: string; disabled?: boolean; busy: boolean; run: Run;
}) {
  const supportsPasskey = location.protocol !== "file:" && !!window.PublicKeyCredential && !/^[0-9.]+$/.test(location.hostname);
  const [mode, setMode] = useState<Unlock["mode"]>(existing?.access.mode ?? (supportsPasskey ? "prf" : "passphrase"));
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const ready = mode === "prf" || (password.trim().length >= 16 && (existing || password === repeat));
  function act() {
    const access: Unlock = mode === "prf" ? { mode } : { mode, password };
    setPassword("");
    setRepeat("");
    run(() => onUnlock(access));
  }
  return <div className="stack">
    {!existing && <>
      <h2>{supportsPasskey ? "選擇這台裝置的保護方式" : "設定本機專用密語"}</h2>
      {supportsPasskey && <div className="toggle">
        <button type="button" aria-pressed={mode === "prf"} onClick={() => setMode("prf")}>本機 Passkey</button>
        <button type="button" aria-pressed={mode === "passphrase"} onClick={() => setMode("passphrase")}>專用密語</button>
      </div>}
      <p className="hint">{mode === "prf" ? "會建立一把專用 Passkey，需支援 PRF，可能需要再確認一次。" : "請使用至少 16 個字的新密語，避免使用其他服務的密碼。"}
        清除瀏覽資料、遺失裝置或忘記解鎖方式將無法取回。請先在日常使用的瀏覽器或已安裝的工具中設定。</p>
    </>}
    {mode === "passphrase" && <>
      <label>專用密語<input type="password" maxLength={256} autoComplete="off" value={password} onChange={e => setPassword(e.target.value)} /></label>
      {!existing && <label>再次輸入密語<input type="password" maxLength={256} autoComplete="off" value={repeat} onChange={e => setRepeat(e.target.value)} /></label>}
    </>}
    <Action disabled={busy || !ready || disabled} onClick={act}>
      {busy ? "本機處理中…" : mode === "prf" ? (existing ? "用 Passkey " : "建立 Passkey 並") + label : label}
    </Action>
  </div>;
}
