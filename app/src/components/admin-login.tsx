"use client";

import { SkeletonText } from "./skeleton";
import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { origin, production } from "@/lib/migration-sites";
import { b64urlDecode, b64urlEncode, registerPasskey } from "@/lib/webauthn";
import type { AdminSetupStatus } from "@/server/kyc-review";
import { Button, Field, Notice, Panel, errMsg, inputCls } from "./ui";
import { ADMIN_SESSION_EVENT } from "./admin-nav";

export async function adminCall<T>(url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error((j as { error?: string }).error ?? `HTTP ${r.status}`), { status: r.status });
  return j as T;
}

export type StaffView = { id: string; name: string; who: string; roles: string[] };

/** Info: (20260929 - Luphia) 以管理後台人員的 Passkey 登入（WebAuthn assertion 交給伺服器驗證） */
export async function staffPasskeyLogin(): Promise<StaffView> {
  const { challenge } = await adminCall<{ challenge: string }>("/api/admin/session", { action: "challenge" });
  const { staff } = await adminCall<{ staff: StaffView }>("/api/admin/session", { action:"login", ...await passkeyAssertion(challenge) });
  return staff;
}

// Info: (20261221 - Luphia) 登入與移交分別使用伺服器核發的一次性挑戰。驗收只回傳 assertion，不建立登入工作階段。
export async function passkeyAssertion(challenge: string) {
  const cred = (await navigator.credentials.get({
    publicKey: { challenge: b64urlDecode(challenge) as BufferSource, rpId: location.hostname, userVerification: "required", timeout: 120_000 },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("已取消");
  const r = cred.response as AuthenticatorAssertionResponse;
  return {
    credentialId: b64urlEncode(new Uint8Array(cred.rawId)),
    authenticatorData: b64urlEncode(new Uint8Array(r.authenticatorData)),
    clientDataJSON: b64urlEncode(new Uint8Array(r.clientDataJSON)),
    signature: b64urlEncode(new Uint8Array(r.signature)),
  };
}

/** Info: (20260929 - Luphia) 在這台裝置建立管理後台專用的 Passkey（與錢包的 Passkey 分開） */
export async function newStaffPasskey(name: string) {
  // Info: (20261220 - Luphia) 後台登入不預先指定人員，必須能由裝置列出這把 Passkey。
  const p = await registerPasskey(`CAFECA 管理後台 · ${name}`, navigator.platform || "Passkey", undefined, "required");
  return { credentialId: p.credentialId, qx: p.qx, qy: p.qy, label: p.label };
}

const sessionUrl = "/api/admin/session";

// Info: (20261221 - Luphia) 站點只在完整導覽時改變。伺服器端先保留空值，瀏覽器核對網址後才開放驗收。
const subscribe = () => () => {};
export function useSiteOrigin() {
  return useSyncExternalStore(subscribe, () => window.location.origin, () => "");
}

function registrationMessage(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "AbortError") return "已取消或逾時，請再次操作。";
    if (error.name === "NotSupportedError" || error.name === "SecurityError") return "請在支援 Passkey 的瀏覽器中直接開啟本站，並確認裝置已設定螢幕鎖定。";
  }
  return errMsg(error);
}

const setupHelp = {
  missing: "尚未設定首位管理員。請網站部署者在此環境設定註冊碼並重新部署，再回到這裡。無須先建立錢包或配置合約。",
  expired: "首位管理員註冊碼已過期。請網站部署者產生新碼並重新部署。",
  invalid: "註冊設定與本站不符。請網站部署者確認註冊碼的網站網址及設定格式，再重新部署。",
  error: "無法讀取管理員設定。請稍後重試，若持續失敗請洽網站部署者。",
};

/** Info: (20261220 - Luphia) 先驗證註冊碼，再由使用者親自按下建立 Passkey。錯誤的註冊碼不會觸發系統金鑰視窗。 */
export function AdminLogin({ title, onDone, migration = false }: { title: string; onDone: () => void; migration?: boolean }) {
  const [status, setStatus] = useState<AdminSetupStatus | null>(null);
  const [token, setToken] = useState("");
  const [name, setName] = useState("");
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    adminCall<AdminSetupStatus>(sessionUrl).then(
      (s) => { if (active) setStatus(s); },
      () => { if (active) setError(setupHelp.error); },
    );
    return () => { active = false; };
  }, []);

  const run = async (action: "check" | "create" | "login") => {
    setBusy(true);
    setError("");
    try {
      if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials)
        throw new Error("請用支援 Passkey 的 Safari、Chrome 或 Edge 直接開啟本站的 HTTPS 網址。");
      if (action === "check") {
        await adminCall(sessionUrl, { action: "check-bootstrap", token });
        setVerified(true);
        return;
      }
      if (action === "create") {
        const passkey = await newStaffPasskey(name.trim());
        await adminCall(sessionUrl, { action: "bootstrap", token, name: name.trim(), passkey });
        setToken("");
      } else {
        await staffPasskeyLogin();
      }
      window.dispatchEvent(new Event(ADMIN_SESSION_EVENT));
      onDone();
    } catch (e) {
      const code = (e as { status?: number }).status;
      if (action !== "login" && code && [401, 409, 410, 503].includes(code)) {
        setVerified(false);
        setToken("");
        const next = await adminCall<AdminSetupStatus>(sessionUrl).catch(() => null);
        setStatus(next);
      }
      setError(registrationMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const setup = status?.setup;
  const site = useSiteOrigin();
  return (
    <div className="mx-auto max-w-md space-y-4 px-5 py-16">
      <h1 className="text-2xl font-bold">{title}</h1>
      <Panel>
        {!status && !error ? (
          <SkeletonText lines={3} />
        ) : migration && status && setup !== "complete" ? (
          <div className="space-y-4">
            <h2 className="font-semibold">由現有管理員發起移交</h2>
            <p className="text-sm leading-relaxed text-ink-2">請保留接收端的空白資料卷，無須在這裡註冊管理員。兩站完成限時配對後，請以原管理員身分登入 cafeca.io，在「設定」選擇「環境遷移」。</p>
            <p className="text-sm leading-relaxed text-ink-2">若原站沒有這個選項，請先確認管理員權限，並請維運人員將原站升級至支援遷移的版本。</p>
            <a href={origin + "/admin"} className="text-sm font-medium text-brand underline">前往 cafeca.io 管理後台</a>
          </div>
        ) : site === production && setup === "missing" ? (
          <div className="space-y-3">
            <h2 className="font-semibold">準備接收 cafeca.io 資料</h2>
            <p className="text-sm leading-relaxed text-ink-2">移交時會保留原站管理員與 Passkey。請先保持此站空白，避免建立帳號或匯入合約。</p>
            <Link href="/admin/migration" className="text-sm font-medium text-brand underline">查看環境遷移說明</Link>
          </div>
        ) : setup === "ready" ? (
          <div className="space-y-4" data-testid="staff-bootstrap">
            <div>
              <p className="text-xs font-medium text-brand">首次設定 · {verified ? "2 / 2" : "1 / 2"}</p>
              <h2 className="mt-1 text-lg font-semibold">{verified ? "建立管理員 Passkey" : "註冊首位管理員"}</h2>
            </div>
            {verified ? (
              <>
                <Notice tone="ok">註冊碼已驗證。{name.trim()}，請在這台裝置建立「CAFECA 管理後台」專用的 Passkey。</Notice>
                <p className="text-sm text-ink-2">完成後將取得所有管理權限。此站會關閉首次註冊，其他人員需由你邀請。</p>
                <Button className="w-full" busy={busy} testId="bootstrap-submit" onClick={() => run("create")}>建立 Passkey 並完成註冊</Button>
                <Button className="w-full" variant="ghost" disabled={busy} onClick={() => { setVerified(false); setToken(""); setError(""); }}>返回修改</Button>
              </>
            ) : (
              <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); if (!busy && name.trim() && token.trim()) void run("check"); }}>
                <p className="text-sm text-ink-2">輸入網站部署者提供的註冊碼。下一步會在這台裝置建立專用的 Passkey。</p>
                <Field label="管理員姓名" hint="這個姓名會顯示在稽核紀錄中。">
                  <input className={inputCls} required maxLength={40} autoComplete="name" value={name} disabled={busy} onChange={(e) => setName(e.target.value)} data-testid="bootstrap-name" />
                </Field>
                <Field label="註冊碼" hint={status?.expiresAt ? "有效至 " + new Date(status.expiresAt).toLocaleString("zh-TW") : undefined}>
                  <input className={inputCls} required maxLength={1024} type="password" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} value={token} disabled={busy} onChange={(e) => setToken(e.target.value)} data-testid="bootstrap-token" />
                </Field>
                <Button type="submit" className="w-full" busy={busy} disabled={!name.trim() || !token.trim()} testId="bootstrap-check">驗證註冊碼</Button>
              </form>
            )}
          </div>
        ) : setup === "complete" ? (
          <div className="space-y-3">
            <Button className="w-full" busy={busy} testId="staff-login" onClick={() => run("login")}>
              以 Passkey 登入
            </Button>
            <p className="text-xs text-ink-3">請選擇「CAFECA 管理後台」的 Passkey。沒有帳號請向管理員索取邀請連結。</p>
          </div>
        ) : (
          <div className="space-y-3" data-testid="staff-setup-unavailable">
            <Notice tone="warn">{setupHelp[setup ?? "error"]}</Notice>
            <Button className="w-full" variant="secondary" onClick={() => window.location.reload()}>重新檢查</Button>
          </div>
        )}
        {status && error && <p role="alert" className="mt-3 break-words text-sm text-danger">{error}</p>}
      </Panel>
      <p className="text-center text-xs text-ink-3">
        <Link href="/admin" className="underline">管理後台首頁</Link>
      </p>
    </div>
  );
}
