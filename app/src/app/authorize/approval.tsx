"use client";

import { useState, useSyncExternalStore } from "react";
import { Button, Notice } from "@/components/ui";
import { b64urlDecode, b64urlEncode } from "@/lib/webauthn";
import { localCredentialHints } from "@/lib/local-wallet";

type Details = { requestRef: string; clientId: string; name: string; origin: string; scope: string; challenge: string };

function subscribe(refresh: () => void) {
  window.addEventListener("storage", refresh);
  return () => window.removeEventListener("storage", refresh);
}

async function confirmHolder(challenge: string, allowCredentials?: PublicKeyCredentialDescriptor[]) {
  const cred = await navigator.credentials.get({
    publicKey: { challenge: b64urlDecode(challenge) as BufferSource, rpId: location.hostname, allowCredentials,
      userVerification: "required", timeout: 120_000 },
  }) as PublicKeyCredential | null;
  if (!cred) throw new DOMException();
  const r = cred.response as AuthenticatorAssertionResponse;
  return {
    credentialId: b64urlEncode(new Uint8Array(cred.rawId)), authenticatorData: b64urlEncode(new Uint8Array(r.authenticatorData)),
    clientDataJSON: b64urlEncode(new Uint8Array(r.clientDataJSON)), signature: b64urlEncode(new Uint8Array(r.signature)),
  };
}

export function Approval(p: Details) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checked, setChecked] = useState<string[]>([]);
  const local = useSyncExternalStore(subscribe, () => !!localCredentialHints(), () => false);
  const scopes = p.scope.split(" ");
  const requests = [
    ["l2", "正式實名資格", "這次登入後，網站可在兩分鐘內複查資格是否仍有效。"],
    ["pairwise_id", "本站同人識別碼", "網站可辨識你在本站使用的不同帳戶，不會合併帳戶或資產。"],
    ["receipt", "客戶關係收據", "機構可憑收據另行申請調閱資料，仍須依申請理由完成審查。"],
    ["continuity", "接續原有的網站會員", "只在你已登入該網站的原會員帳號時同意。網站會把原會員與本次 CAFECA 登入代號連結。"],
  ].filter(([key]) => scopes.includes(key));
  const incomplete = requests.some(([key]) => !checked.includes(key));
  async function submit(approve: boolean, useWallet = false) {
    if (busy || window.top !== window.self) return;
    setBusy(true);
    setError("");
    try {
      const hints = useWallet ? localCredentialHints() : null;
      if (useWallet && !hints) throw new Error();
      const assertion = approve ? await confirmHolder(p.challenge, hints?.allowCredentials) : undefined;
      const result = await fetch("/api/federation/consent", {
        method: "POST", headers: { "content-type": "application/json" }, redirect: "error", cache: "no-store",
        body: JSON.stringify({ ref: p.requestRef, clientId: p.clientId, scope: p.scope, approve, assertion, selected: hints?.selected }),
      });
      if (!result.ok) throw new Error();
      const { redirect } = await result.json();
      if (new URL(redirect).origin !== p.origin) throw new Error();
      location.replace(redirect);
    } catch (err) {
      setError(err instanceof DOMException ? "Passkey 確認已取消或逾時。" : "無法完成授權。請確認所選的 Passkey，或回原網站重新登入。");
      setBusy(false);
    }
  }
  return (
    <section className="space-y-5 rounded-2xl border border-line bg-surface p-6 shadow-sm">
      <div className="space-y-2">
        <h1 className="break-words text-2xl font-bold">登入 {p.name}</h1>
        <p className="break-all rounded-lg bg-surface-2 px-3 py-2 font-mono text-sm">{p.origin}</p>
        <p className="text-sm leading-relaxed text-ink-2">請核對網址，使用你原本的 CAFECA Passkey。網站會取得專屬登入代號，下次可認出同一帳戶。</p>
      </div>
      {requests.length > 0 && (
        <fieldset className="space-y-3 border-t border-line pt-4">
          <legend className="sr-only">本次要求的額外授權</legend>
          <p className="text-sm font-semibold">請逐項確認這次登入所需的授權</p>
          {requests.map(([key, title, detail]) => (
            <label key={key} className="flex cursor-pointer items-start gap-3 text-sm">
              <input type="checkbox" checked={checked.includes(key)} disabled={busy} className="mt-1 size-4 shrink-0 accent-brand"
                onChange={(e) => setChecked(e.target.checked ? [...checked, key] : checked.filter((k) => k !== key))} />
              <span><strong>{title}</strong><span className="mt-1 block leading-relaxed text-ink-2">{detail}</span></span>
            </label>
          ))}
        </fieldset>
      )}
      <Notice tone="brand">本次不提供錢包地址、全站代稱或聯絡資料，也不授權交易。</Notice>
      {error && <div role="alert"><Notice tone="danger">{error}</Notice></div>}
      <div className="grid gap-2">
        <Button busy={busy} disabled={incomplete} onClick={() => submit(true)}>用 Passkey 確認登入</Button>
        {local && <Button variant="secondary" disabled={busy || incomplete} onClick={() => submit(true, true)}>使用本機錢包的 Passkey</Button>}
        <Button variant="ghost" disabled={busy} onClick={() => submit(false)}>取消並返回網站</Button>
      </div>
    </section>
  );
}
