"use client";

import { useEffect, useState } from "react";
import { approve } from "@/lib/approve";
import { api, type LocalWallet } from "@/lib/client";
import { Button, Notice, Panel } from "./ui";

type Client = { name: string; clientId: string; origin: string; receipt: boolean };
const url = "/api/me/federation";

export function IdentityPermissions({ wallet }: { wallet: LocalWallet }) {
  const [clients, setClients] = useState<Client[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    api<{ clients: Client[] }>(url).then((r) => { if (active) setClients(r.clients); }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, []);
  async function revoke(clientId: string) {
    setBusy(clientId);
    try {
      const proof = await approve(wallet, "federation.revoke", { clientId });
      await api(url, { clientId, proof });
      setClients((prev) => prev.filter((c) => c.clientId !== clientId));
      setError(false);
    } catch {
      setError(true);
    } finally {
      setBusy("");
    }
  }
  if (!clients.length && !error) return null;
  return (
    <Panel title="網站隱私授權">
      <p className="text-sm leading-relaxed text-ink-2">用 Passkey 確認撤回後，網站無法繼續複查或使用舊收據調閱。已取得的資料與網站登入狀態仍由該網站管理。</p>
      {error && <Notice tone="warn">無法確認授權狀態，請稍後重新整理。</Notice>}
      {clients.map((c) => (
        <div className="mt-3 flex items-center gap-2 border-t border-line pt-3" key={c.clientId}>
          <div className="min-w-0 grow break-all text-sm">
            <strong>{c.name}</strong><p className="text-xs text-ink-2">{c.origin}</p>
            {c.receipt && <p className="text-xs text-brand">已授予客戶關係收據</p>}
          </div>
          <Button size="sm" variant="danger" busy={busy === c.clientId} disabled={!!busy} onClick={() => revoke(c.clientId)}>撤回授權</Button>
        </div>
      ))}
    </Panel>
  );
}
