"use client";

import { SkeletonText } from "./skeleton";
import { CafecaMark } from "./cafeca-logo";
import { LoginIcon } from "./login-icon";
import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { b64urlDecode, b64urlEncode } from "@/lib/webauthn";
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
  const { staff } = await adminCall<{ staff: StaffView }>("/api/admin/session", { action: "login", ...await passkeyAssertion(challenge) });
  return staff;
}

// Info: (20261221 - Luphia) 登入與移交分別使用伺服器核發的一次性挑戰。驗收只回傳 assertion，不建立登入工作階段。
export async function passkeyAssertion(challenge: string, allowed?: string[]) {
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: b64urlDecode(challenge) as BufferSource, rpId: location.hostname, userVerification: "required", timeout: 120_000,
      allowCredentials: allowed?.map(id => ({ id: b64urlDecode(id) as BufferSource, type: "public-key" })),
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("已取消");
  const r = cred.response as AuthenticatorAssertionResponse;
  return {
    credentialId: b64urlEncode(new Uint8Array(cred.rawId)),
    authenticatorData: b64urlEncode(new Uint8Array(r.authenticatorData)),
    clientDataJSON: b64urlEncode(new Uint8Array(r.clientDataJSON)),
    userHandle: r.userHandle ? b64urlEncode(new Uint8Array(r.userHandle)) : undefined,
    signature: b64urlEncode(new Uint8Array(r.signature)),
  };
}

export async function authorizedCall<T>(url: string, scope: string, payload: unknown): Promise<T> {
  const { challenge, credentials, nonce } = await adminCall<{ challenge: string; credentials: string[]; nonce: string }>(
    "/api/admin/authorize", { scope, payload });
  const proof = await passkeyAssertion(challenge, credentials);
  return adminCall<T>(url, { scope, payload, nonce, proof });
}

type Begin = { challenge: string; name: string; handle: string; expiresAt: number };
type Confirm = { challenge: string; credentialId: string; expiresAt: number };
const encode = (value: ArrayBuffer) => b64urlEncode(new Uint8Array(value));

async function createStaffKey({ challenge, name, handle }: Begin) {
  const cred = await navigator.credentials.create({ publicKey: {
    rp: { name: "CAFECA 管理後台", id: location.hostname },
    user: { id: b64urlDecode(handle) as BufferSource, name: "CAFECA 管理後台 · " + name, displayName: name },
    challenge: b64urlDecode(challenge) as BufferSource, pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
    attestation: "none", timeout: 120_000,
  } }) as PublicKeyCredential | null;
  if (!cred) throw new Error("未建立 Passkey");
  const response = cred.response as AuthenticatorAttestationResponse;
  return {
    id: cred.id, rawId: encode(cred.rawId), type: cred.type, clientExtensionResults: cred.getClientExtensionResults(),
    response: { attestationObject: encode(response.attestationObject), clientDataJSON: encode(response.clientDataJSON) },
  };
}

const sessionUrl = "/api/admin/session";

function registrationMessage(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "AbortError") return "已取消或逾時，請再次操作。";
    if (error.name === "NotSupportedError" || error.name === "SecurityError") return "請在支援 Passkey 的瀏覽器中直接開啟本站，並確認裝置已設定螢幕鎖定。";
  }
  return errMsg(error);
}

const setupHelp = {
  missing: "尚未開放首位管理員註冊。請維運人員核對站台及備份，再設定限時註冊碼。",
  recovery: "此站需要復原。請聯絡兩位保管人確認備份與帳戶狀態。復原期間不接受首次註冊。",
  expired: "首位管理員註冊碼已過期。請網站部署者產生新碼並重新部署。",
  invalid: "註冊設定與本站不符。請網站部署者確認註冊碼的網站網址及設定格式，再重新部署。",
  error: "無法讀取管理員設定。請稍後重試，若持續失敗請洽網站部署者。",
};

function done(onDone: () => void) {
  window.dispatchEvent(new Event(ADMIN_SESSION_EVENT));
  onDone();
}

// Info: (20261225 - Luphia) 邀請頁會先送出靜態表單。等事件處理器就緒再讓使用者或密碼管理器填碼。
const subscribe = () => () => {};
export function Enrollment({ invite = false, expiresAt, onDone }: { invite?: boolean; expiresAt?: number; onDone: () => void }) {
  const ready = useSyncExternalStore(subscribe, () => true, () => false);
  const [token, setToken] = useState("");
  const [name, setName] = useState("");
  const [begin, setBegin] = useState<Begin>();
  const [confirm, setConfirm] = useState<Confirm>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const label = invite ? "邀請碼" : "註冊碼";
  const end = confirm?.expiresAt ?? begin?.expiresAt ?? expiresAt;
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials)
        throw new Error("請使用支援 Passkey 的瀏覽器直接開啟本站的 HTTPS 網址。");
      if (!begin) {
        setBegin(await adminCall<Begin>(sessionUrl, { action: invite ? "begin-invite" : "begin-first", token, name }));
        setToken("");
      } else if (!confirm) {
        const registration = await createStaffKey(begin);
        setConfirm(await adminCall<Confirm>(sessionUrl, { action: "register", registration }));
      } else {
        const proof = await passkeyAssertion(confirm.challenge, [confirm.credentialId]);
        await adminCall(sessionUrl, { action: "confirm", ...proof });
        done(onDone);
      }
    } catch (e) {
      if (e instanceof DOMException && confirm) {
        const refreshed = await adminCall<Confirm>(sessionUrl, { action: "retry" }).catch(() => null);
        if (refreshed) setConfirm(refreshed);
        else { setConfirm(undefined); setBegin(undefined); }
      } else if ((e as { status?: number }).status) {
        setToken("");
        setBegin(undefined);
        setConfirm(undefined);
      }
      setError(registrationMessage(e));
    } finally { setBusy(false); }
  };
  return (
    <form className="space-y-4" data-testid={invite ? "staff-join" : "staff-bootstrap"}
      onSubmit={e => { e.preventDefault(); void run(); }}>
      <div>
        <p className="text-xs font-medium text-brand">{invite ? "受邀加入" : "首次設定"} · {confirm ? 3 : begin ? 2 : 1} / 3</p>
        <h2 className="mt-1 text-lg font-semibold">{confirm ? "測試登入" : begin ? "建立管理用 Passkey" : invite ? "輸入邀請碼" : "註冊首位管理員"}</h2>
      </div>
      {!begin ? <>
        {!invite && <Field label="管理員姓名" hint="將顯示於管理後台與稽核紀錄。">
          <input className={inputCls} required maxLength={40} autoComplete="name" value={name} disabled={!ready || busy}
            onChange={e => setName(e.target.value)} data-testid="bootstrap-name" />
        </Field>}
        <Field label={label} hint="請只在核准的站台輸入，勿將代碼放入網址。">
          <input className={inputCls} required maxLength={1024} type="password" autoComplete="one-time-code"
            autoCapitalize="none" spellCheck={false} value={token} disabled={!ready || busy}
            onChange={e => setToken(e.target.value)} data-testid="bootstrap-token" />
        </Field>
      </> : <>
        <Notice tone="ok">{begin.name}，{confirm ? "裝置已建立 Passkey。請使用同一把完成測試登入，成功後才會啟用權限。" : "請在這台裝置建立管理後台專用的 Passkey，與錢包分開使用。"}</Notice>
        <p className="text-sm text-ink-2">這把 Passkey 僅適用於 {window.location.hostname}。{!invite && "首位管理員註冊後，請先為自己新增並驗證一把備援 Passkey。"}</p>
      </>}
      {end && <p className="text-xs text-ink-3">請於 {new Date(end).toLocaleString("zh-TW")} 前完成</p>}
      <Button type="submit" className="w-full" busy={busy} disabled={!begin && ((!invite && !name.trim()) || !token.trim())}
        testId={confirm ? "bootstrap-confirm" : begin ? "bootstrap-submit" : "bootstrap-check"}>
        <CafecaMark className="size-5" />{confirm ? "繼續測試這把 Passkey" : begin ? "建立 Passkey" : "驗證" + label}
      </Button>
      {begin && !confirm && <Button variant="ghost" disabled={busy} onClick={() => { setBegin(undefined); setError(""); }}>返回修改</Button>}
      {error && <p role="alert" className="break-words text-sm text-danger">{error}</p>}
    </form>
  );
}

export function AdminLogin({ title, onDone }: { title: string; onDone: () => void }) {
  const [status, setStatus] = useState<AdminSetupStatus | null>(null);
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

  const login = async () => {
    setBusy(true);
    setError("");
    try { await staffPasskeyLogin(); done(onDone); }
    catch (e) { setError(registrationMessage(e)); }
    finally { setBusy(false); }
  };

  const setup = status?.setup;
  return (
    <div className="mx-auto max-w-md space-y-4 px-5 py-16">
      <h1 className="text-2xl font-bold">{title}</h1>
      <Panel>
        {!status && !error ? (
          <SkeletonText lines={3} />
        ) : setup === "ready" ? (
          <Enrollment expiresAt={status?.expiresAt} onDone={onDone} />
        ) : setup === "complete" ? (
          <div className="space-y-3">
            <Button className="w-full" busy={busy} testId="staff-login" onClick={login}>
              <LoginIcon />以 Passkey 登入
            </Button>
            <p className="text-xs text-ink-3">請選擇「CAFECA 管理後台」的 Passkey。</p>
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
        <Link href="/admin/join" className="underline">使用邀請碼加入或復原</Link>
      </p>
    </div>
  );
}
