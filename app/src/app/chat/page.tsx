"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { encodeFunctionData, getAddress, isAddress, type Address, type Hex } from "viem";
import { DEPLOYMENT } from "@/lib/config";
import { deviceDirectoryAbi } from "@/lib/contracts/abis";
import { api, passkeySigner, saveWallet, submitOp } from "@/lib/client";
import { decryptEnvelope, devicesOf, ensureDeviceKey, encryptFor, getDeviceKey } from "@/lib/chat-crypto";
import { execCall } from "@/lib/userop";
import { AppShell } from "@/components/app-shell";
import { useWallet } from "@/components/wallet-provider";
import { Button, cx, inputCls, Notice, Panel, Spinner, errMsg, short, useToast } from "@/components/ui";
import { AddressInput } from "@/components/address-input";
import { MAX_FILE, encryptFile, fetchFile, fmtSize, imageThumb, type FileRef } from "@/lib/chat-file";

type RawMsg = {
  id: string;
  from: string;
  to: string;
  fromDevice?: Hex;
  /** pay.*、agent.intent 是已停用的付款與 AI 支出訊息，只為了舊紀錄還能顯示 */
  kind: "text" | "pay.request" | "pay.receipt" | "pay.transfer" | "file" | "location" | "agent.intent" | "system";
  envelopes?: Record<string, { iv: string; ct: string }>;
  body?: Record<string, string>;
  ts: number;
};

type Loc = { lat: number; lng: number; acc?: number };
type Payload = { text?: string; file?: FileRef; loc?: Loc };

const SYSTEM = "system";


type Mode = "text" | "location";

export default function ChatPage() {
  return (
    <AppShell title="聊天">
      <ChatBody />
    </AppShell>
  );
}

function ChatBody() {
  const { wallet } = useWallet();
  const toast = useToast();
  const me = wallet!.address.toLowerCase();
  const [deviceReady, setDeviceReady] = useState<boolean | null>(null);
  const [msgs, setMsgs] = useState<RawMsg[]>([]);
  const [plain, setPlain] = useState<Record<string, Payload | null>>({});
  const [handles, setHandles] = useState<Record<string, string | null>>({});
  const [peer, setPeer] = useState<string | null>(null);
  const [newPeer, setNewPeer] = useState("");
  const [busy, setBusy] = useState(false);
  const decrypted = useRef<Set<string>>(new Set());

  const checkDevice = useCallback(async () => {
    const local = await getDeviceKey();
    if (!local) return setDeviceReady(false);
    const list = await devicesOf(wallet!.address);
    setDeviceReady(list.some((d) => d.deviceId === local.deviceId));
  }, [wallet]);

  // 由 id 深連結開啟：預填聊天對象
  useEffect(() => {
    const w = new URLSearchParams(window.location.search).get("with");
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (w) setNewPeer(w);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    checkDevice().catch(() => setDeviceReady(false));
  }, [checkDevice]);

  const poll = useCallback(async () => {
    const r = await api<{ messages: RawMsg[]; handles: Record<string, string | null> }>("/api/chat/inbox");
    setMsgs(r.messages);
    setHandles(r.handles);
    const updates: Record<string, Payload | null> = {};
    for (const m of r.messages) {
      if (decrypted.current.has(m.id) || !m.envelopes || !m.fromDevice) continue;
      decrypted.current.add(m.id);
      updates[m.id] = (await decryptEnvelope(getAddress(m.from), m.fromDevice, m.envelopes)) as Payload | null;
    }
    if (Object.keys(updates).length) setPlain((p) => ({ ...p, ...updates }));
  }, []);

  useEffect(() => {
    if (!deviceReady) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    poll().catch(() => undefined);
    const t = setInterval(() => poll().catch(() => undefined), 3000);
    return () => clearInterval(t);
  }, [deviceReady, poll]);

  const enableDevice = async () => {
    setBusy(true);
    try {
      const dev = await ensureDeviceKey();
      const callData = execCall(
        DEPLOYMENT.deviceDirectory,
        encodeFunctionData({ abi: deviceDirectoryAbi, functionName: "registerDevice", args: [dev.deviceId, dev.pub] }),
      );
      await submitOp({ sender: wallet!.address, validator: DEPLOYMENT.keyring, callData, signer: passkeySigner(wallet!.passkeys) });
      saveWallet({ ...wallet!, deviceId: dev.deviceId });
      setDeviceReady(true);
      toast("此裝置的加密聊天金鑰已登記上鏈", "ok");
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(false);
    }
  };

  const allHandles = handles;

  const peers = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of msgs) {
      const other = m.from.toLowerCase() === me ? m.to.toLowerCase() : m.from.toLowerCase();
      map.set(other, Math.max(map.get(other) ?? 0, m.ts));
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]).map(([p]) => p);
  }, [msgs, me]);

  const lastLine = (p: string) => {
    const last = [...msgs].reverse().find((m) => m.from.toLowerCase() === p || m.to.toLowerCase() === p);
    return last ? preview(last, plain[last.id]) : "";
  };

  const openPeer = async () => {
    try {
      const q = newPeer.trim();
      const r = isAddress(q) ? { address: getAddress(q) } : await api<{ address: Address }>(`/api/profile?q=${encodeURIComponent(q)}`);
      setPeer(r.address.toLowerCase());
      setNewPeer("");
    } catch (e) {
      toast(errMsg(e), "danger");
    }
  };

  if (deviceReady === null) return null;

  if (!deviceReady) {
    return (
      <Panel title="啟用端對端加密聊天">
        <p className="mb-3 text-sm text-ink-2">
          在此裝置產生聊天金鑰（ECDH P-256，不可匯出），並把公鑰登記到鏈上的裝置目錄。訊息只以密文經過伺服器。
        </p>
        <Button className="w-full" onClick={enableDevice} busy={busy}>以 Passkey 啟用</Button>
      </Panel>
    );
  }

  if (peer) {
    return (
      <Thread
        peer={peer}
        msgs={msgs}
        plain={plain}
        handles={allHandles}
        onBack={() => setPeer(null)}
        onSent={poll}
      />
    );
  }

  return (
    <>
      <div className="flex gap-2">
        <AddressInput value={newPeer} onChange={setNewPeer} placeholder="輸入 @代稱 或地址開始聊天" />
        <Button variant="secondary" onClick={openPeer} disabled={!newPeer}>開始</Button>
      </div>

      <Panel>
        {peers.length === 0 ? (
          <p className="text-sm text-ink-3">還沒有對話</p>
        ) : (
          <ul className="divide-y divide-line">
            {peers.map((p) => {
              return (
                <li key={p}>
                  <button className="flex w-full items-center gap-3 py-3 text-left" onClick={() => setPeer(p)}>
                    <Avatar peer={p} handle={allHandles[p]} />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">{p === SYSTEM ? "CAFECA 通知" : allHandles[p] ? `@${allHandles[p]}` : short(p)}</div>
                      <div className="truncate text-sm text-ink-3">{lastLine(p)}</div>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </>
  );
}

function preview(m: RawMsg, p: Payload | null | undefined) {
  if (isRetired(m)) return "（已停用的付款訊息）";
  if (!p) return "🔒 加密訊息";
  if (m.kind === "file") return p.file?.mime.startsWith("image/") ? "📷 照片" : `📎 ${p.file?.name ?? "檔案"}`;
  if (m.kind === "location") return "📍 分享了位置";
  return p.text ?? "";
}

/** 已停用的付款、轉帳與 AI 支出訊息 */
const isRetired = (m: RawMsg) => m.kind.startsWith("pay.") || m.kind === "agent.intent";

function Avatar({ peer, handle }: { peer: string; handle?: string | null }) {
  if (peer === SYSTEM) return <div className="brand-gradient grid size-10 place-items-center rounded-full text-white">🤖</div>;
  const hue = parseInt(peer.slice(2, 6), 16) % 360;
  return (
    <div className="grid size-10 place-items-center rounded-full font-semibold text-white" style={{ background: `hsl(${hue} 55% 55%)` }}>
      {(handle ?? peer.slice(2, 3)).slice(0, 1).toUpperCase()}
    </div>
  );
}

function Thread({
  peer,
  msgs,
  plain,
  handles,
  onBack,
  onSent,
}: {
  peer: string;
  msgs: RawMsg[];
  plain: Record<string, Payload | null>;
  handles: Record<string, string | null>;
  onBack: () => void;
  onSent: () => Promise<void>;
}) {
  const { wallet } = useWallet();
  const toast = useToast();
  const me = wallet!.address.toLowerCase();
  const [text, setText] = useState("");
  const [mode, setMode] = useState<Mode>("text");
  const [busy, setBusy] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [loc, setLoc] = useState<Loc | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const thread = msgs.filter((m) => m.from.toLowerCase() === peer || m.to.toLowerCase() === peer).sort((a, b) => a.ts - b.ts);
  const items = thread;

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [items.length]);

  const send = async (kind: RawMsg["kind"], payload: Payload) => {
    const dev = await ensureDeviceKey();
    const [theirs, mine] = await Promise.all([devicesOf(getAddress(peer)), devicesOf(wallet!.address)]);
    if (theirs.length === 0) throw new Error("對方尚未啟用加密聊天");
    const all = [...theirs, ...mine.filter((m) => !theirs.some((t) => t.deviceId === m.deviceId))];
    const envelopes = await encryptFor(all, payload);
    await api("/api/chat/send", { to: getAddress(peer), fromDevice: dev.deviceId, kind, envelopes });
    await onSent();
  };

  const sendText = async () => {
    if (mode === "text" && !text.trim()) return;
    setBusy("send");
    try {
      if (mode === "location") {
        if (!loc) throw new Error("尚未取得位置");
        await send("location", { loc, text: text.trim() || undefined });
        setMode("text");
        setLoc(null);
      } else {
        await send("text", { text });
      }
      setText("");
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(null);
    }
  };

  /** 檔案與相機照片：本機加密 → 上傳密文 → 以端對端加密訊息送出金鑰 */
  const sendFile = async (file: File | undefined) => {
    if (!file) return;
    setMenu(false);
    setBusy("file");
    try {
      if (file.size > MAX_FILE) throw new Error(`檔案不能超過 ${fmtSize(MAX_FILE)}`);
      const [theirs] = await Promise.all([devicesOf(getAddress(peer))]);
      if (theirs.length === 0) throw new Error("對方尚未啟用加密聊天");
      const enc = await encryptFile(file);
      const up = await fetch(`/api/chat/blob?to=${getAddress(peer)}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: enc.ct as BufferSource });
      const j = (await up.json()) as { id?: string; error?: string };
      if (!up.ok || !j.id) throw new Error(j.error ?? "上傳失敗");
      const t = file.type.startsWith("image/") ? await imageThumb(file) : null;
      const ref: FileRef = { id: j.id, name: file.name || "photo.jpg", mime: file.type || "application/octet-stream", size: file.size, key: enc.key, iv: enc.iv, sha256: enc.sha256, ...(t ?? {}) };
      await send("file", { file: ref });
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(null);
      if (fileInput.current) fileInput.current.value = "";
      if (cameraInput.current) cameraInput.current.value = "";
    }
  };

  const menuAction = (id: "camera" | "file" | "location") => {
    if (id === "camera") cameraInput.current?.click();
    else if (id === "file") fileInput.current?.click();
    else pickLocation();
  };

  /** 分享位置：先取得並顯示給使用者確認，按送出才會傳出去 */
  const pickLocation = () => {
    setMenu(false);
    if (!navigator.geolocation) return toast("這個瀏覽器不支援定位", "danger");
    setBusy("loc");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLoc({ lat: Number(pos.coords.latitude.toFixed(6)), lng: Number(pos.coords.longitude.toFixed(6)), acc: Math.round(pos.coords.accuracy) });
        setMode("location");
        setBusy(null);
      },
      (err) => {
        setBusy(null);
        toast(err.code === err.PERMISSION_DENIED ? "未允許存取位置，請在瀏覽器設定中開啟" : "無法取得目前位置", "danger");
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    );
  };

  return (
    <div className="flex min-h-[70dvh] flex-col">
      <div className="mb-3 flex items-center gap-3">
        <button onClick={onBack} className="text-sm text-brand">← 返回</button>
        <Avatar peer={peer} handle={handles[peer]} />
        <div>
          <div className="font-semibold">{peer === SYSTEM ? "CAFECA 通知" : handles[peer] ? `@${handles[peer]}` : short(peer)}</div>
          {peer !== SYSTEM && <div className="text-xs text-ink-3">🔒 端對端加密</div>}
        </div>
      </div>

      <div className="flex-1 space-y-2">
        {items.map((m) => {
          const mine = m.from.toLowerCase() === me;
          const p = plain[m.id];
          if (isRetired(m)) {
            return (
              <div key={m.id} className="text-center text-xs text-ink-3">
                {m.kind === "agent.intent" ? "AI 支出請求" : "付款訊息"}（功能已停用） · {new Date(m.ts).toLocaleDateString("zh-TW")}
              </div>
            );
          }
          return (
            <div key={m.id} className={cx("flex", mine ? "justify-end" : "justify-start")}>
              <div
                className={cx(
                  "max-w-[80%] rounded-2xl px-3 py-2 text-[15px]",
                  mine ? "brand-gradient text-white" : "border border-line bg-surface",
                )}
              >
                {!p && <span className="opacity-70">🔒 無法在此裝置解密</span>}
                {p && m.kind === "text" && <span className="whitespace-pre-wrap">{p.text}</span>}
                {p && m.kind === "file" && p.file && <FileBubble f={p.file} mine={mine} />}
                {p && m.kind === "location" && p.loc && <LocationBubble loc={p.loc} note={p.text} mine={mine} />}
                <div className={cx("mt-0.5 text-[10px]", mine ? "text-white/70" : "text-ink-3")}>
                  {new Date(m.ts).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" })}
                </div>
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </div>

      {peer !== SYSTEM && (
        <div className="sticky bottom-20 mt-3 space-y-2 rounded-2xl border border-line bg-surface p-2">
          {menu && (
            <div className="grid grid-cols-3 gap-1 pb-1" data-testid="chat-menu" role="menu">
              {(
                [
                  ["camera", "相機", <g key="c"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></g>],
                  ["file", "檔案", <g key="f"><path d="M14 3H6v18h12V7z" /><path d="M14 3v4h4" /></g>],
                  ["location", "位置", <g key="l"><path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11z" /><circle cx="12" cy="10" r="2.2" /></g>],
                ] as const
              ).map(([id, label, icon]) => (
                <button key={id} role="menuitem" className="flex flex-col items-center gap-1 rounded-xl py-2 text-[11px] text-ink-2 hover:bg-surface-2" onClick={() => menuAction(id)} data-testid={`chat-menu-${id}`}>
                  <span className="grid size-11 place-items-center rounded-full bg-brand-bg text-brand">
                    <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      {icon}
                    </svg>
                  </span>
                  {label}
                </button>
              ))}
            </div>
          )}
          <input ref={fileInput} type="file" className="hidden" onChange={(e) => sendFile(e.target.files?.[0])} data-testid="chat-file-input" />
          <input ref={cameraInput} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => sendFile(e.target.files?.[0])} data-testid="chat-camera-input" />
          {(busy === "file" || busy === "loc") && (
            <div className="flex items-center gap-2 px-1 text-xs text-ink-3"><Spinner className="size-3.5" /> {busy === "file" ? "加密並上傳中…" : "取得位置中…"}</div>
          )}
          {mode === "location" && loc && (
            <div className="flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-sm" data-testid="loc-preview">
              <span className="min-w-0 flex-1">
                📍 即將分享你目前的位置
                <span className="block text-xs text-ink-3">{loc.lat}, {loc.lng}{loc.acc ? `（誤差約 ${loc.acc} 公尺）` : ""}</span>
              </span>
              <button className="text-xs text-ink-3 underline" onClick={() => { setMode("text"); setLoc(null); }}>取消</button>
            </div>
          )}
          <div className="flex gap-2">
            <button
              className={cx("grid size-11 shrink-0 place-items-center rounded-xl border transition-transform", menu ? "rotate-45 border-brand bg-brand-bg text-brand" : "border-line text-ink-2")}
              onClick={() => setMenu(!menu)}
              aria-label="更多功能"
              aria-expanded={menu}
              data-testid="chat-plus"
            >
              <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
            <input
              className={inputCls}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && sendText()}
              placeholder={mode === "text" ? "輸入訊息" : "附註（選填）"}
            />
            <Button onClick={sendText} busy={busy === "send"} disabled={mode === "text" ? !text.trim() : !loc} testId="chat-send">
              送出
            </Button>
          </div>
        </div>
      )}
      {peer === SYSTEM && <Notice>這是 CAFECA 的系統通知。</Notice>}
    </div>
  );
}

function FileBubble({ f, mine }: { f: FileRef; mine: boolean }) {
  const toast = useToast();
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isImg = f.mime.startsWith("image/");
  const open = async (download: boolean) => {
    setBusy(true);
    try {
      const b = await fetchFile(f);
      const u = url ?? URL.createObjectURL(b);
      if (!url && isImg) setUrl(u);
      if (download) {
        const a = document.createElement("a");
        a.href = u;
        a.download = f.name;
        a.click();
      }
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(false);
    }
  };
  if (isImg) {
    return (
      <div data-testid="file-bubble" data-kind="image">
        <button className="block overflow-hidden rounded-xl" onClick={() => open(!!url)} title={url ? "下載原圖" : "載入原圖"}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url ?? f.thumb} alt={f.name} className="max-h-72 w-auto max-w-full" style={f.w && f.h ? { aspectRatio: `${f.w} / ${f.h}` } : undefined} data-testid="file-image" />
        </button>
        <div className={cx("mt-1 text-[11px]", mine ? "text-white/70" : "text-ink-3")}>
          {busy ? "解密中…" : url ? "點圖片下載原圖" : `點圖片載入原圖 · ${fmtSize(f.size)}`}
        </div>
      </div>
    );
  }
  return (
    <button className="flex items-center gap-3 text-left" onClick={() => open(true)} data-testid="file-bubble" data-kind="file">
      <span className={cx("grid size-10 shrink-0 place-items-center rounded-lg", mine ? "bg-white/20" : "bg-surface-2")}>
        {busy ? <Spinner className="size-4" /> : <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M14 3H6v18h12V7z" /><path d="M14 3v4h4" /></svg>}
      </span>
      <span className="min-w-0">
        <span className="block truncate font-medium" data-testid="file-name">{f.name}</span>
        <span className={cx("block text-[11px]", mine ? "text-white/70" : "text-ink-3")}>{fmtSize(f.size)} · 點一下下載</span>
      </span>
    </button>
  );
}

function LocationBubble({ loc, note, mine }: { loc: Loc; note?: string; mine: boolean }) {
  const osm = `https://www.openstreetmap.org/?mlat=${loc.lat}&mlon=${loc.lng}#map=17/${loc.lat}/${loc.lng}`;
  const gmap = `https://www.google.com/maps/search/?api=1&query=${loc.lat},${loc.lng}`;
  return (
    <div data-testid="location-bubble">
      <div className="text-xs opacity-80">📍 {mine ? "你分享的位置" : "對方分享的位置"}</div>
      <div className="font-mono text-sm">{loc.lat}, {loc.lng}</div>
      {loc.acc ? <div className={cx("text-[11px]", mine ? "text-white/70" : "text-ink-3")}>誤差約 {loc.acc} 公尺</div> : null}
      {note && <div className="text-sm">{note}</div>}
      <div className="mt-1 flex gap-3 text-xs">
        <a href={gmap} target="_blank" rel="noopener noreferrer" className="underline">Google 地圖</a>
        <a href={osm} target="_blank" rel="noopener noreferrer" className="underline">OpenStreetMap</a>
      </div>
    </div>
  );
}
