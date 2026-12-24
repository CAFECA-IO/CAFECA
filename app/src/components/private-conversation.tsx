"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/client";
import { openText, sealText, type Delivery, type DeviceKeys, type Endpoint } from "@/lib/private-text";
import { Button, Notice, Panel, errMsg } from "./ui";

type Row = { id: string; at: number; mine: boolean; text: string };
export function PrivateConversation({ keys, me, peer, room }: { keys: DeviceKeys; me: Endpoint; peer: Endpoint; room: string }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const load = useCallback(async () => {
    const id = ++revision.current;
    if (document.hidden) { setRows([]); return; }
    try {
      const messages = await api<Delivery[]>("/api/private", { op: "read", peer: peer.account, room });
      if (messages.length > 100 || new Set(messages.map(m => m.id)).size !== messages.length) throw new Error("訊息清單無效");
      const next = await Promise.all(messages.map(async m => ({ id: m.id, mine: m.sender === me.ref, at: m.at,
        text: await openText(keys, me, peer, room, m) })));
      if (id === revision.current) { setRows(next); setError(""); }
    } catch {
      if (id === revision.current) { setRows([]); setError("無法確認對話或裝置狀態，請重新整理並核對安全碼。"); }
    }
  }, [keys, me, peer, room]);
  useEffect(() => {
    const start = window.requestAnimationFrame(() => void load());
    const timer = window.setInterval(load, 15000);
    document.addEventListener("visibilitychange", load);
    return () => { cancelAnimationFrame(start); clearInterval(timer); document.removeEventListener("visibilitychange", load); };
  }, [load]);
  async function send() {
    if (busy || !text.trim()) return;
    setBusy(true);
    try {
      const signed = await sealText(keys, me, peer, room, text);
      await api("/api/private", { op: "send", peer: peer.account, room, signed });
      setText(""); await load();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  }
  return <Panel title="私人文字" action={<Button size="sm" variant="ghost" onClick={load}>更新</Button>}>
    <p className="mb-3 text-xs leading-5 text-ink-2">已核對雙方裝置。最近 7 天內最多 100 則，每 15 秒更新。平台可見時間、雙方關係與密文長度。</p>
    {error && <Notice tone="warn">{error}</Notice>}
    <ol className="my-3 max-h-[48dvh] space-y-3 overflow-y-auto" aria-label="私人對話">
      {rows.map(m => <li key={m.id} className={"w-fit max-w-[90%] rounded-2xl px-4 py-2 " + (m.mine ? "ml-auto bg-brand/15" : "bg-surface-2")}>
        <div className="mb-1 text-xs text-ink-3">{m.mine ? "我" : "對方"} · {new Date(m.at).toLocaleString("zh-TW")}</div>
        <p className="whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">{m.text}</p>
      </li>)}
    </ol>
    <textarea aria-label="私人文字訊息" rows={3} value={text} disabled={busy} onChange={e => setText(e.target.value)}
      autoComplete="off" autoCorrect="off" spellCheck={false} className="w-full resize-y rounded-xl border border-line bg-surface-2 p-3 text-sm"
      placeholder="輸入文字，僅發送給已核對的裝置" />
    <div className="mt-2 flex items-center justify-between gap-2">
      <span className="text-xs text-ink-3">{new TextEncoder().encode(text).length} / 4096 位元組</span>
      <Button busy={busy} disabled={!text.trim() || new TextEncoder().encode(text).length > 4096} onClick={send}>加密送出</Button>
    </div>
  </Panel>;
}
