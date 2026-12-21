"use client";

import { useState } from "react";
import { adminCall, passkeyAssertion } from "@/components/admin-login";
import { Button, Notice, Panel } from "@/components/ui";
import type { Proof } from "@/server/migration/approval";
import { explain } from "../messages";

const url = "/api/migration/verify";
type Role = "admin" | "member";

export default function CheckMigration() {
  const [busy, setBusy] = useState<Role>();
  const [error, setError] = useState("");
  const [passed, setPassed] = useState<Role>();
  async function verify(role: Role) {
    if (busy) return;
    setBusy(role);
    setPassed(undefined);
    setError("");
    try {
      const proof = await adminCall<Proof>(url, { role, step: "challenge" });
      const credential = await passkeyAssertion(proof.challenge);
      await adminCall(url, { role, step: "verify", proof, credential });
      setPassed(role);
    } catch (e) {
      setError(
        e instanceof DOMException ? "驗證已取消或逾時。" : e instanceof Error ? explain(e.message) : "驗收尚未開放。",
      );
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <main className="mx-auto max-w-lg space-y-5 px-5 py-16">
      <p className="text-sm font-semibold text-brand">CAFECA · 環境遷移</p>
      <h1 className="text-2xl font-bold">核對原有 Passkey</h1>
      <p className="text-sm leading-relaxed text-ink-2">
        僅限維護時段，在 cafeca.io 驗收 production 的最終資料。成功後只記錄角色與驗證時間，不會登入、註冊或送出交易。
      </p>
      <Panel title="選擇要驗證的身分">
        <div className="space-y-3">
          <Button className="w-full" busy={busy === "admin"} disabled={!!busy} onClick={() => verify("admin")}>
            管理員 Passkey
          </Button>
          <Button
            className="w-full"
            variant="secondary"
            busy={busy === "member"}
            disabled={!!busy}
            onClick={() => verify("member")}
          >
            會員 Passkey
          </Button>
        </div>
      </Panel>
      {passed && <Notice tone="ok">{passed === "admin" ? "管理員" : "會員"}驗證通過，有效時間為 30 分鐘。</Notice>}
      {error && <Notice tone="warn">{error}</Notice>}
    </main>
  );
}
