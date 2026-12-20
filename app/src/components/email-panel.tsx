"use client";

import { useConfirm } from "./admin-ui";
import { CardSkeleton } from "./skeleton";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { Button, Notice, Panel, errMsg, inputCls, useToast } from "./ui";

type Status = { email: string | null; verifiedAt: number | null; pending: { email: string; expiresAt: number } | null; configured: boolean };

/**
 * Info: (20261208 - Luphia)
 * 聯絡 Email（選填）：重要通知（例如久未使用的帳號即將刪除、代稱被變更）寄到這裡。
 * 沒有登記的使用者無法收到事先通知（服務條款第八條）。
 */
export function EmailPanel() {
  const toast = useToast();
  const confirm = useConfirm();
  const [st, setSt] = useState<Status | null>(null);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setSt(await api<Status>("/api/me/email"));
    } catch {
      setSt(null);
    }
  }, []);
  useEffect(() => {
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const run = async (key: string, body: Record<string, unknown>, ok?: string) => {
    setBusy(key);
    try {
      await api("/api/me/email", body);
      if (ok) toast(ok, "ok");
      await load();
      return true;
    } catch (e) {
      toast(errMsg(e), "danger");
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (!st) return <CardSkeleton count={1} lines={2} />;

  const pending = st.pending;
  const showForm = !st.email || editing;

  return (
    <Panel title="聯絡 Email">
      {st.email && !editing && (
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate font-medium" data-testid="my-email">{st.email}</div>
            <div className="text-xs text-ink-3">已驗證 · {new Date(st.verifiedAt!).toLocaleDateString("zh-TW")}</div>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>變更</Button>
            <Button
              size="sm"
              variant="ghost"
              busy={busy === "remove"}
              onClick={async () => {
                if ((await confirm({ title: "移除聯絡 Email？", body: "之後將無法收到帳號即將刪除、代稱被變更等重要通知的 Email；App 內的系統通知不受影響。", confirmLabel: "移除", tone: "danger" })) !== false)
                  run("remove", { action: "remove" }, "已移除聯絡 Email");
              }}
            >
              移除
            </Button>
          </div>
        </div>
      )}

      {showForm && (
        <div className="space-y-2">
          <p className="text-sm text-ink-2">
            選填。重要通知會寄到這裡，例如帳號久未使用即將刪除、代稱被變更。沒有登記 Email 時，CAFECA 無法事先通知你。
          </p>
          {!st.configured && <Notice tone="warn">Email 服務尚未開放，請稍後再設定。</Notice>}
          <div className="flex gap-2">
            <input
              className={inputCls}
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              data-testid="email-input"
            />
            <Button
              variant="secondary"
              busy={busy === "send"}
              disabled={!st.configured || !/^\S+@\S+\.\S+$/.test(email.trim())}
              onClick={async () => {
                if (await run("send", { action: "send", email: email.trim() }, "驗證碼已寄出")) setCode("");
              }}
              testId="email-send"
            >
              {pending ? "重新寄送" : "寄驗證碼"}
            </Button>
          </div>
          {pending && (
            <div className="space-y-2 rounded-xl bg-surface-2 p-3">
              <div className="text-xs text-ink-2">已寄出 6 位數驗證碼到 {pending.email}，10 分鐘內有效。</div>
              <div className="flex gap-2">
                <input
                  className={inputCls}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="驗證碼"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                  data-testid="email-code"
                />
                <Button
                  busy={busy === "verify"}
                  disabled={code.length !== 6}
                  onClick={async () => {
                    if (await run("verify", { action: "verify", code }, "聯絡 Email 已完成登記")) {
                      setEditing(false);
                      setEmail("");
                      setCode("");
                    }
                  }}
                  testId="email-verify"
                >
                  確認
                </Button>
              </div>
            </div>
          )}
          {editing && (
            <button type="button" className="text-xs text-ink-3 underline" onClick={() => setEditing(false)}>
              取消
            </button>
          )}
        </div>
      )}
    </Panel>
  );
}
