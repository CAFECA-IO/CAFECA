"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { useConfirm } from "./admin-ui";
import { Button, Field, inputCls, Notice, errMsg, useToast } from "./ui";

type Person = { address: string; handle: string | null };
type RequestItem = { id: string; kind: string; user?: Person };

export function DirectContacts({ refresh }: { refresh: () => void }) {
  const [target, setTarget] = useState("");
  const [items, setItems] = useState<RequestItem[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm(), toast = useToast();
  const load = useCallback(() => {
    api<{ incoming: RequestItem[] }>("/api/chat/invites").then(r => {
      setItems(r.incoming.filter(x => x.kind === "user" && x.user));
    }).catch(e => setError(errMsg(e)));
  }, []);
  useEffect(() => { load(); }, [load]);
  async function respond(action: "send" | "accept" | "decline", item?: RequestItem) {
    setBusy(true); setError("");
    try {
      const p = item?.user ?? await api<Person>("/api/profile?q=" + encodeURIComponent(target.trim()));
      if (await confirm({ title: action === "send" ? "送出聯絡邀請？" : action === "accept" ? "接受聯絡邀請？" : "拒絕邀請？",
        body: <span className="block break-all">{p.handle} {p.address}<br />雙方同意後可互相邀約簽署文件及聊天，會看見對方的帳戶地址。私人文字另需核對安全碼。</span>,
        confirmLabel: action === "send" ? "送出" : action === "accept" ? "接受" : "拒絕" }) === false) return;
      const r = await api<{ status?: string }>("/api/chat/invites", { action, id: item?.id, peer: p.address });
      setTarget("");
      toast(r.status === "sent" ? "已送出邀請" : "聯絡狀態已更新", "ok");
      load(); refresh();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  }
  return <details className="rounded-2xl border border-line bg-surface p-4 text-sm" onToggle={e => { if (e.currentTarget.open) load(); }}>
    <summary className="cursor-pointer font-semibold">聯絡邀請{items.length ? " · " + items.length + " 待回覆" : ""}</summary>
    <div className="mt-4 space-y-3">
      <Field label="邀請個人聯絡人" hint="不需開通 DropHere。對方同意後，請再核對雙方的裝置。">
        <input className={inputCls} value={target} placeholder="@代稱 或 0x…" onChange={e => setTarget(e.target.value)} />
      </Field>
      <Button disabled={!target.trim()} busy={busy} size="sm" onClick={() => respond("send")}>核對並邀請</Button>
      {items.map(x => <div key={x.id} className="space-y-2 border-t border-line pt-3">
        <p className="break-all">{x.user?.handle} {x.user?.address}</p>
        <div className="flex gap-2">
          <Button size="sm" disabled={busy} onClick={() => respond("accept", x)}>接受</Button>
          <Button size="sm" disabled={busy} variant="ghost" onClick={() => respond("decline", x)}>拒絕</Button>
        </div>
      </div>)}
      {error && <Notice tone="danger">{error}</Notice>}
    </div>
  </details>;
}
