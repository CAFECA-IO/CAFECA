"use client";

import { CardSkeleton } from "@/components/skeleton";
import { Suspense, useEffect, useState } from "react";
import { approve as authorize } from "@/lib/approve";
import { oauthFields } from "@/lib/agent-consent";
import { useWallet } from "@/components/wallet-provider";
import { api } from "@/lib/client";
import { AgentTitle, type PublicAgent } from "@/components/agent-ui";
import { AppShell } from "@/components/app-shell";
import { Button, Notice, Panel, errMsg, useToast } from "@/components/ui";

type Check = { version: string; agent: PublicAgent; error: { error: string; error_description: string } | null; canApprove: boolean; signedIn: boolean };

/**
 * Info: (20261209 - Luphia)
 * OAuth 授權碼流程（MCP 規範）：公司管理者授權 MCP 用戶端以 Agent 的身分呼叫 CAFECA MCP。
 * 這裡授權的是「Agent 的憑證」，與用戶連結 Agent 無關；用戶仍需各自從連結頁同意。
 */
export default function AuthorizePage() {
  return (
    <AppShell title="授權 MCP 用戶端" hideNav>
      <Suspense fallback={<CardSkeleton count={1} lines={4} />}>
        <Body />
      </Suspense>
    </AppShell>
  );
}

function Body() {
  const toast = useToast();
  const { wallet } = useWallet();
  const [query] = useState(() => (typeof window === "undefined" ? "" : window.location.search));
  const [check, setCheck] = useState<Check | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);

  useEffect(() => {
    api<Check>(`/api/oauth/authorize${query}`).then(setCheck, (e) => setError(errMsg(e)));
  }, [query]);

  const decide = async (approve: boolean) => {
    setBusy(approve ? "approve" : "deny");
    try {
      if (!check || !wallet) throw new Error("請以自己的 Passkey 登入");
      const params = Object.fromEntries(new URLSearchParams(query));
      const proof = approve ? await authorize(wallet, "agent.oauth", oauthFields(check.version, location.origin + "/mcp", params)) : undefined;
      const r = await api<{ redirect: string }>("/api/oauth/authorize", { params, approve, proof });
      window.location.assign(r.redirect);
    } catch (e) {
      toast(errMsg(e), "danger");
      setBusy(null);
    }
  };

  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!check) return <CardSkeleton count={1} lines={4} />;
  const redirect = new URLSearchParams(query).get("redirect_uri") ?? "";

  return (
    <>
      <Panel>
        <AgentTitle agent={check.agent} />
        <p className="mt-3 text-sm text-ink-2">
          一個 MCP 用戶端要求以這個智能代理的身分連線 CAFECA。核准後，它可以依用戶同意使用代理的通知或對話工具，無法簽署文件或支出 BOLT。要中止連線，請停用代理或更換密鑰。
        </p>
        <div className="mt-3 rounded-xl bg-surface-2 px-3 py-2 text-xs">
          <span className="text-ink-3">授權後導向：</span>
          <span className="break-all font-mono">{redirect}</span>
        </div>
      </Panel>

      {check.error ? (
        <>
          <Notice tone="danger">{check.error.error_description}</Notice>
          <Button variant="secondary" className="w-full" busy={busy === "deny"} onClick={() => decide(false)}>返回應用程式</Button>
        </>
      ) : !check.canApprove ? (
        <Notice tone="warn">只有「{check.agent.company.name}」經複核且具代理管理權的現任代表可以核准。</Notice>
      ) : (
        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1" busy={busy === "deny"} disabled={!!busy} onClick={() => decide(false)}>拒絕</Button>
          <Button className="flex-1" busy={busy === "approve"} disabled={!!busy} onClick={() => decide(true)} testId="oauth-approve">以 Passkey 核准</Button>
        </div>
      )}
      {!check.error && check.canApprove && <p className="px-1 text-xs text-ink-3">只在你自己發起這個連線時才核准。不認識的請求請直接關閉這個頁面。</p>}
    </>
  );
}
