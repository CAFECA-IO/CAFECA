"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getAddress, isAddress, type Address } from "viem";
import { api } from "@/lib/client";
import { linkDropHere } from "@/lib/drophere-link";
import { AppShell } from "@/components/app-shell";
import { CallView, IncomingCall, PhoneIcon } from "@/components/call-view";
import { useWallet } from "@/components/wallet-provider";
import { Button, cx, inputCls, Notice, Panel, Spinner, errMsg, short, useToast } from "@/components/ui";
import { AddressInput } from "@/components/address-input";

/**
 * 聊天：串接 DropHere 的 CAFECA Room（兩人一間）。
 * 文字與位置訊息、視訊通話、檔案分享（閱覽與下載）；進入聊天室時隱藏下方選單。
 */

type RoomItem = { id: string; peer: Address; handle: string | null; peerLinked: boolean; lastAt: number };
type Person = { address: Address; handle: string | null };
type Joined = {
  token: string;
  expiresAt: number;
  me: string;
  peer: Person & { linked: boolean };
  people: Record<string, Person>;
  call: { enabled: boolean; participants: number };
};
type Msg = {
  seq: number;
  id: string;
  nickname: string;
  authorId: string | null;
  text: string;
  sentAt: number;
  location?: { lat: number; lng: number; accuracy?: number | null };
};
type RoomFile = { key: string; name: string; size: number; lastModified: number; uploader: Address | null };

const NOT_LINKED = "DROPHERE_NOT_LINKED";
/** 檔案分享訊息：「📎 <房間內的檔案路徑>」（DropHere 網站上也看得懂） */
const FILE_MSG = /^📎 (files\/\d+-[0-9a-f]{8}\/.+)$/;
const fileNameOf = (key: string) => key.split("/").slice(2).join("/") || key;

/** 顯示名稱：對方已設定代稱時顯示 @代稱，否則顯示縮短的地址 */
const displayName = (p: { address: string; handle: string | null } | null | undefined, fallback = "對方") =>
  p ? (p.handle ? `@${p.handle}` : short(p.address)) : fallback;

function fmtSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

type Kind = "image" | "video" | "audio" | "pdf" | "text" | "other";
function kindOf(name: string): Kind {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (["jpg", "jpeg", "png", "gif", "webp", "avif", "bmp", "svg", "heic"].includes(ext)) return "image";
  if (["mp4", "webm", "mov", "m4v", "ogv"].includes(ext)) return "video";
  if (["mp3", "m4a", "aac", "wav", "ogg", "oga", "flac", "opus"].includes(ext)) return "audio";
  if (ext === "pdf") return "pdf";
  if (["txt", "md", "csv", "json", "log", "xml", "yml", "yaml", "ts", "tsx", "js", "jsx", "py", "go", "rs", "sol", "html", "css", "sh", "ini", "toml"].includes(ext)) return "text";
  return "other";
}

export default function ChatPage() {
  const [room, setRoom] = useState<RoomItem | null>(null);
  return (
    <AppShell title={room ? "聊天室" : "聊天"} hideNav={!!room}>
      <ChatBody room={room} setRoom={setRoom} />
    </AppShell>
  );
}

function ChatBody({ room, setRoom }: { room: RoomItem | null; setRoom: (r: RoomItem | null) => void }) {
  const { wallet, handle } = useWallet();
  const toast = useToast();
  const [linked, setLinked] = useState<boolean | null>(null);
  const [rooms, setRooms] = useState<RoomItem[] | null>(null);
  const [newPeer, setNewPeer] = useState("");
  const [busy, setBusy] = useState(false);

  const loadRooms = useCallback(async () => {
    try {
      const r = await api<{ rooms: RoomItem[] }>("/api/rooms");
      setRooms(r.rooms);
    } catch (e) {
      toast(errMsg(e), "danger");
    }
  }, [toast]);

  useEffect(() => {
    api<{ linked: boolean }>("/api/drophere/link")
      .then((r) => setLinked(r.linked))
      .catch(() => setLinked(false));
    // 由 id 深連結開啟：預填聊天對象
    const w = new URLSearchParams(window.location.search).get("with");
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (w) setNewPeer(w);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (linked) loadRooms();
  }, [linked, loadRooms]);

  // 進入聊天室時加一筆瀏覽紀錄，讓返回鍵回到清單
  const open = useCallback(
    (r: RoomItem) => {
      window.history.pushState({ chatRoom: r.id }, "");
      setRoom(r);
    },
    [setRoom],
  );
  useEffect(() => {
    const onPop = () => setRoom(null);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [setRoom]);
  const back = () => {
    if (window.history.state?.chatRoom) window.history.back();
    else setRoom(null);
    loadRooms();
  };

  const enable = async () => {
    setBusy(true);
    try {
      await linkDropHere(wallet!, handle ?? null);
      setLinked(true);
      toast("聊天已啟用", "ok");
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    setBusy(true);
    try {
      const q = newPeer.trim();
      const p = isAddress(q) ? await api<{ address: Address; handle: string | null }>(`/api/profile?q=${getAddress(q)}`) : await api<{ address: Address; handle: string | null }>(`/api/profile?q=${encodeURIComponent(q)}`);
      const { id } = await api<{ id: string }>("/api/rooms", { peer: p.address });
      const existing = rooms?.find((r) => r.id === id);
      open(existing ?? { id, peer: p.address, handle: p.handle, peerLinked: true, lastAt: Date.now() });
      setNewPeer("");
    } catch (e) {
      if (errMsg(e) === NOT_LINKED) setLinked(false);
      else toast(errMsg(e), "danger");
    } finally {
      setBusy(false);
    }
  };

  if (linked === null) return null;

  if (!linked) {
    return (
      <Panel title="啟用聊天">
        <p className="mb-3 text-sm text-ink-2">
          聊天、視訊通話與檔案分享透過 DropHere 的 CAFECA Room 傳送。第一次使用時，請以 Passkey 授權 drophere.io 以你的 CAFECA 身分登入；之後不需要再授權。
        </p>
        <Button className="w-full" onClick={enable} busy={busy} testId="chat-enable">以 Passkey 啟用</Button>
      </Panel>
    );
  }

  if (room) return <RoomView room={room} onBack={back} onUnlinked={() => { setRoom(null); setLinked(false); }} />;

  return (
    <>
      <div className="flex gap-2">
        <AddressInput value={newPeer} onChange={setNewPeer} placeholder="輸入 @代稱 或地址開始聊天" />
        <Button variant="secondary" onClick={start} disabled={!newPeer} busy={busy}>開始</Button>
      </div>

      <Panel>
        {rooms === null ? (
          <div className="flex justify-center py-4"><Spinner className="size-5 text-brand" /></div>
        ) : rooms.length === 0 ? (
          <p className="text-sm text-ink-3">還沒有對話</p>
        ) : (
          <ul className="divide-y divide-line">
            {rooms.map((r) => (
              <li key={r.id}>
                <button className="flex w-full items-center gap-3 py-3 text-left" onClick={() => open(r)} data-testid="chat-room">
                  <Avatar address={r.peer} handle={r.handle} />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{displayName({ address: r.peer, handle: r.handle })}</div>
                    <div className="truncate text-sm text-ink-3">
                      {r.peerLinked ? new Date(r.lastAt).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "對方尚未啟用聊天"}
                    </div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}

function Avatar({ address, handle, className }: { address: string; handle?: string | null; className?: string }) {
  const hue = parseInt(address.slice(2, 6), 16) % 360;
  return (
    <div className={cx("grid size-10 shrink-0 place-items-center rounded-full font-semibold text-white", className)} style={{ background: `hsl(${hue} 55% 55%)` }}>
      {(handle ?? address.slice(2, 3)).slice(0, 1).toUpperCase()}
    </div>
  );
}

function Icon({ d, className = "size-5" }: { d: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  );
}

const ICON = {
  camera: "M4 8h3l2-3h6l2 3h3v11H4zM12 16.5a3.5 3.5 0 100-7 3.5 3.5 0 000 7z",
  file: "M14 3H6v18h12V7zM14 3v4h4",
  location: "M12 21s-6-5.5-6-11a6 6 0 0112 0c0 5.5-6 11-6 11zM12 12.2a2.2 2.2 0 100-4.4 2.2 2.2 0 000 4.4z",
  download: "M12 4v11M7 10l5 5 5-5M5 20h14",
  close: "M6 6l12 12M18 6L6 18",
};

// ───────────────────────── 聊天室 ─────────────────────────

function RoomView({ room, onBack, onUnlinked }: { room: RoomItem; onBack: () => void; onUnlinked: () => void }) {
  const toast = useToast();
  const [joined, setJoined] = useState<Joined | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [tab, setTab] = useState<"chat" | "files">("chat");
  const [files, setFiles] = useState<RoomFile[] | null>(null);
  const [callCount, setCallCount] = useState(0);
  /** 通話：outgoing＝我撥出（等待接聽）；incoming＝我接聽來電 */
  const [call, setCall] = useState<"outgoing" | "incoming" | null>(null);
  /** 拒絕來電後不再提示，直到這通通話結束（人數回到 0） */
  const [declined, setDeclined] = useState(false);
  const [viewing, setViewing] = useState<{ key: string; name: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const lastSeq = useRef<number | null>(null);
  const tokenRef = useRef<string>("");
  const bottom = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const fail = useCallback(
    (e: unknown) => {
      if (errMsg(e) === NOT_LINKED) onUnlinked();
      else toast(errMsg(e), "danger");
    },
    [onUnlinked, toast],
  );

  const loadFiles = useCallback(async () => {
    try {
      setFiles((await api<{ files: RoomFile[] }>(`/api/rooms/${room.id}/files`)).files);
    } catch (e) {
      fail(e);
    }
  }, [room.id, fail]);

  // 加入聊天並接收事件串流；token 過期或連線被關閉時重新加入
  useEffect(() => {
    let es: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;

    const connect = async () => {
      try {
        const j = await api<Joined>(`/api/rooms/${room.id}/join`, {});
        if (closed) return;
        tokenRef.current = j.token;
        setJoined(j);
        setCallCount(j.call.participants);
        const q = new URLSearchParams({ token: j.token });
        if (lastSeq.current !== null) q.set("msg", String(lastSeq.current));
        es = new EventSource(`/api/rooms/${room.id}/stream?${q}`);
        es.onmessage = (ev) => {
          let e: { type: string; [k: string]: unknown };
          try {
            e = JSON.parse(ev.data);
          } catch {
            return;
          }
          if (e.type === "ready") {
            const history = e.history as Msg[];
            setMsgs((cur) => merge(e.resumed ? cur : [], history));
            if (!e.resumed) setHasMore(!!e.hasMore);
            if (history.length) lastSeq.current = history[history.length - 1].seq;
          } else if (e.type === "message") {
            const m = e.message as Msg;
            lastSeq.current = Math.max(lastSeq.current ?? 0, m.seq);
            setMsgs((cur) => merge(cur, [m]));
          } else if (e.type === "file" || e.type === "file-removed") {
            loadFiles();
          } else if (e.type === "call") {
            const n = Number(e.participants) || 0;
            setCallCount(n);
            if (n === 0) setDeclined(false);
          } else if (e.type === "resync") {
            loadFiles();
          } else if (e.type === "expired" || e.type === "error") {
            setNotice("這個聊天室已無法使用（可能已被刪除或取消授權）");
            closed = true;
            es?.close();
          }
        };
        es.onerror = () => {
          // 非 200（token 過期等）時 EventSource 會停止重連：重新 join
          if (es?.readyState === EventSource.CLOSED && !closed) {
            es = null;
            timer = setTimeout(connect, 3000);
          }
        };
      } catch (e) {
        if (closed) return;
        fail(e);
        if (errMsg(e) !== NOT_LINKED) timer = setTimeout(connect, 10000);
      }
    };
    connect();
    return () => {
      closed = true;
      es?.close();
      if (timer) clearTimeout(timer);
    };
  }, [room.id, fail, loadFiles]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadFiles();
  }, [loadFiles]);

  useEffect(() => {
    if (tab === "chat" && stick.current) bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs.length, tab]);

  const loadOlder = async () => {
    if (!msgs.length) return;
    stick.current = false;
    try {
      const r = await fetch(`/api/rooms/${room.id}/chat?before=${msgs[0].seq}`, { headers: { "x-chat-token": tokenRef.current } });
      const j = (await r.json()) as { messages?: Msg[]; hasMore?: boolean; error?: string };
      if (!r.ok) throw new Error(j.error ?? "讀取失敗");
      setMsgs((cur) => merge(cur, j.messages ?? []));
      setHasMore(!!j.hasMore);
    } catch (e) {
      fail(e);
    }
  };

  const post = useCallback(
    async (body: Record<string, unknown>) => {
      stick.current = true;
      const r = await fetch(`/api/rooms/${room.id}/chat`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-chat-token": tokenRef.current },
        body: JSON.stringify(body),
      });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(j.error ?? "送出失敗");
    },
    [room.id],
  );

  const people = joined?.people ?? {};
  const peer = joined?.peer ?? { address: room.peer, handle: room.handle, linked: room.peerLinked };
  const peerName = displayName(peer);
  const callPeer = { name: peerName, address: peer.address };
  const nameOfAuthor = (m: Msg) => (m.authorId && people[m.authorId] ? displayName(people[m.authorId]) : m.nickname);
  const nameOfAddress = (a: Address | null) => {
    if (!a) return "";
    const p = Object.values(people).find((x) => x.address === a);
    return displayName(p ?? { address: a, handle: null });
  };

  return (
    <div className="-mt-2 flex min-h-[calc(100dvh-7rem)] flex-col">
      <div className="mb-3 flex items-center gap-3">
        <button onClick={onBack} className="text-sm text-brand" aria-label="返回聊天清單">← 返回</button>
        <Avatar address={peer.address} handle={peer.handle} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold" data-testid="room-peer">{peerName}</div>
          {callCount > 0 && !call && <div className="text-xs text-ok">通話中 · {callCount} 人</div>}
        </div>
        <button
          className={cx("relative grid size-10 place-items-center rounded-xl border", callCount > 0 ? "border-ok text-ok" : "border-line text-ink-2")}
          onClick={() => setCall(callCount > 0 ? "incoming" : "outgoing")}
          disabled={!joined || joined.call.enabled === false}
          aria-label={callCount > 0 ? "加入通話" : "通話"}
          title={joined?.call.enabled === false ? "目前沒有開放通話" : callCount > 0 ? "加入通話" : "通話"}
          data-testid="call-start"
        >
          <PhoneIcon className="size-5" />
        </button>
      </div>

      <div className="mb-3 grid grid-cols-2 rounded-xl bg-surface-2 p-1 text-sm">
        {(
          [
            ["chat", "聊天"],
            ["files", files?.length ? `檔案 ${files.length}` : "檔案"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} className={cx("rounded-lg py-1.5", tab === id ? "bg-surface font-medium shadow-sm" : "text-ink-3")} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>

      {notice && <Notice tone="warn">{notice}</Notice>}
      {!peer.linked && <Notice>對方尚未啟用聊天，啟用後就能看到這裡的訊息與檔案。</Notice>}

      {tab === "chat" ? (
        <div className="flex-1 space-y-2">
          {!joined && msgs.length === 0 && (
            <div className="flex justify-center py-6"><Spinner className="size-5 text-brand" /></div>
          )}
          {hasMore && (
            <button className="mx-auto block text-xs text-ink-3 underline" onClick={loadOlder}>載入更早的訊息</button>
          )}
          {msgs.map((m, i) => {
            const mine = !!joined && m.authorId === joined.me;
            const fileKey = FILE_MSG.exec(m.text)?.[1];
            const showName = !mine && (!m.authorId || !people[m.authorId] || people[m.authorId].address !== peer.address);
            const day = new Date(m.sentAt).toLocaleDateString("zh-TW");
            const newDay = i === 0 || new Date(msgs[i - 1].sentAt).toLocaleDateString("zh-TW") !== day;
            return (
              <div key={m.id}>
                {newDay && <div className="my-2 text-center text-[11px] text-ink-3">{day}</div>}
                <div className={cx("flex", mine ? "justify-end" : "justify-start")}>
                  <div className={cx("min-w-0 max-w-[80%] rounded-2xl px-3 py-2 text-[15px]", mine ? "brand-gradient text-white" : "border border-line bg-surface")}>
                    {showName && <div className="mb-0.5 text-[11px] font-medium text-ink-3">{nameOfAuthor(m)}</div>}
                    {m.location ? (
                      <LocationBubble loc={m.location} note={m.text} mine={mine} />
                    ) : fileKey ? (
                      <FileBubble name={fileNameOf(fileKey)} file={files?.find((f) => f.key === fileKey)} mine={mine} onOpen={() => setViewing({ key: fileKey, name: fileNameOf(fileKey) })} />
                    ) : (
                      <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.text}</span>
                    )}
                    <div className={cx("mt-0.5 text-[10px]", mine ? "text-white/70" : "text-ink-3")}>
                      {new Date(m.sentAt).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" })}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
          {joined && msgs.length === 0 && <p className="py-6 text-center text-sm text-ink-3">還沒有訊息，打聲招呼吧</p>}
          <div ref={bottom} />
        </div>
      ) : (
        <FilesTab files={files} nameOf={nameOfAddress} onOpen={(f) => setViewing({ key: f.key, name: f.name })} roomId={room.id} onError={fail} />
      )}

      {!notice && <Composer roomId={room.id} ready={!!joined} post={post} onUploaded={loadFiles} onError={fail} />}

      {viewing && <FileViewer roomId={room.id} file={viewing} onClose={() => setViewing(null)} onError={fail} />}
      {joined && !call && callCount > 0 && !declined && (
        <IncomingCall peer={callPeer} onAccept={() => setCall("incoming")} onDecline={() => setDeclined(true)} />
      )}
      {call && joined && (
        <CallView
          outgoing={call === "outgoing"}
          peer={callPeer}
          getToken={async () => {
            const r = await fetch(`/api/rooms/${room.id}/call`, { method: "POST", headers: { "x-chat-token": tokenRef.current } });
            const j = (await r.json().catch(() => ({}))) as { url?: string; token?: string; error?: string };
            if (!r.ok || !j.url || !j.token) throw new Error(j.error ?? "無法加入通話");
            return { url: j.url, token: j.token };
          }}
          onClose={() => {
            setCall(null);
            setDeclined(true);
          }}
        />
      )}
    </div>
  );
}

function merge(cur: Msg[], add: Msg[]): Msg[] {
  const map = new Map(cur.map((m) => [m.id, m]));
  add.forEach((m) => map.set(m.id, m));
  return [...map.values()].sort((a, b) => a.seq - b.seq);
}

// ───────────────────────── 輸入列 ─────────────────────────

type Loc = { lat: number; lng: number; accuracy: number };

function Composer({
  roomId,
  ready,
  post,
  onUploaded,
  onError,
}: {
  roomId: string;
  ready: boolean;
  post: (body: Record<string, unknown>) => Promise<void>;
  onUploaded: () => void;
  onError: (e: unknown) => void;
}) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [loc, setLoc] = useState<Loc | null>(null);
  const [progress, setProgress] = useState<{ name: string; pct: number } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);

  const send = async () => {
    if (!loc && !text.trim()) return;
    setBusy("send");
    try {
      if (loc) {
        await post({ location: loc, ...(text.trim() ? { text: text.trim() } : {}) });
        setLoc(null);
      } else {
        await post({ text });
      }
      setText("");
    } catch (e) {
      onError(e);
    } finally {
      setBusy(null);
    }
  };

  /** 檔案：取得預先簽章網址後由瀏覽器直接上傳到 DropHere，完成後在聊天送出檔案訊息 */
  const sendFile = async (file: File | undefined) => {
    if (!file) return;
    setMenu(false);
    setBusy("file");
    setProgress({ name: file.name, pct: 0 });
    try {
      const { key, url } = await api<{ key: string; url: string }>(`/api/rooms/${roomId}/files`, { name: file.name || "photo.jpg", size: file.size });
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", url);
        xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
        xhr.upload.onprogress = (e) => e.lengthComputable && setProgress({ name: file.name, pct: Math.round((e.loaded / e.total) * 100) });
        xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(xhr.status === 403 ? "沒有上傳權限或空間不足" : `上傳失敗（${xhr.status}）`)));
        xhr.onerror = () => reject(new Error("上傳失敗，請檢查網路"));
        xhr.send(file);
      });
      await post({ text: `📎 ${key}` });
      onUploaded();
    } catch (e) {
      onError(e);
    } finally {
      setBusy(null);
      setProgress(null);
      if (fileInput.current) fileInput.current.value = "";
      if (cameraInput.current) cameraInput.current.value = "";
    }
  };

  /** 分享位置：先取得並顯示給使用者確認，按送出才會傳出去 */
  const pickLocation = () => {
    setMenu(false);
    if (!navigator.geolocation) return toast("這個瀏覽器不支援定位", "danger");
    setBusy("loc");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLoc({ lat: Number(pos.coords.latitude.toFixed(6)), lng: Number(pos.coords.longitude.toFixed(6)), accuracy: Math.round(pos.coords.accuracy) });
        setBusy(null);
      },
      (err) => {
        setBusy(null);
        toast(err.code === err.PERMISSION_DENIED ? "未允許存取位置，請在瀏覽器設定中開啟" : "無法取得目前位置", "danger");
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    );
  };

  const menuAction = (id: "camera" | "file" | "location") => {
    if (id === "camera") cameraInput.current?.click();
    else if (id === "file") fileInput.current?.click();
    else pickLocation();
  };

  return (
    <div className="sticky bottom-[max(env(safe-area-inset-bottom),12px)] mt-3 space-y-2 rounded-2xl border border-line bg-surface p-2">
      {menu && (
        <div className="grid grid-cols-3 gap-1 pb-1" data-testid="chat-menu" role="menu">
          {(
            [
              ["camera", "相機", ICON.camera],
              ["file", "檔案", ICON.file],
              ["location", "位置", ICON.location],
            ] as const
          ).map(([id, label, d]) => (
            <button key={id} role="menuitem" className="flex flex-col items-center gap-1 rounded-xl py-2 text-[11px] text-ink-2 hover:bg-surface-2" onClick={() => menuAction(id)} data-testid={`chat-menu-${id}`}>
              <span className="grid size-11 place-items-center rounded-full bg-brand-bg text-brand"><Icon d={d} /></span>
              {label}
            </button>
          ))}
        </div>
      )}
      <input ref={fileInput} type="file" className="hidden" onChange={(e) => sendFile(e.target.files?.[0])} data-testid="chat-file-input" />
      <input ref={cameraInput} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => sendFile(e.target.files?.[0])} data-testid="chat-camera-input" />
      {progress && (
        <div className="space-y-1 px-1 text-xs text-ink-3">
          <div className="flex items-center gap-2"><Spinner className="size-3.5" /> <span className="truncate">上傳 {progress.name}</span><span className="ml-auto">{progress.pct}%</span></div>
          <div className="h-1 overflow-hidden rounded-full bg-surface-2"><div className="h-full bg-brand transition-[width]" style={{ width: `${progress.pct}%` }} /></div>
        </div>
      )}
      {busy === "loc" && <div className="flex items-center gap-2 px-1 text-xs text-ink-3"><Spinner className="size-3.5" /> 取得位置中…</div>}
      {loc && (
        <div className="flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-sm" data-testid="loc-preview">
          <span className="min-w-0 flex-1">
            📍 即將分享你目前的位置
            <span className="block text-xs text-ink-3">{loc.lat}, {loc.lng}（誤差約 {loc.accuracy} 公尺）</span>
          </span>
          <button className="text-xs text-ink-3 underline" onClick={() => setLoc(null)}>取消</button>
        </div>
      )}
      <div className="flex gap-2">
        <button
          className={cx("grid size-11 shrink-0 place-items-center rounded-xl border transition-transform", menu ? "rotate-45 border-brand bg-brand-bg text-brand" : "border-line text-ink-2")}
          onClick={() => setMenu(!menu)}
          aria-label="更多功能"
          aria-expanded={menu}
          disabled={!ready}
          data-testid="chat-plus"
        >
          <Icon d="M12 5v14M5 12h14" />
        </button>
        <input
          className={inputCls}
          value={text}
          maxLength={1000}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && send()}
          placeholder={loc ? "附註（選填）" : "輸入訊息"}
        />
        <Button onClick={send} busy={busy === "send"} disabled={!ready || busy === "file" || (loc ? false : !text.trim())} testId="chat-send">
          送出
        </Button>
      </div>
    </div>
  );
}

// ───────────────────────── 檔案 ─────────────────────────

function FileIcon({ name, className }: { name: string; className?: string }) {
  const k = kindOf(name);
  const label = { image: "圖", video: "影", audio: "音", pdf: "PDF", text: "文", other: name.split(".").pop()?.slice(0, 4).toUpperCase() || "檔" }[k];
  return <span className={cx("grid size-10 shrink-0 place-items-center rounded-lg bg-surface-2 text-[11px] font-semibold text-ink-2", className)}>{label}</span>;
}

function FileBubble({ name, file, mine, onOpen }: { name: string; file?: RoomFile; mine: boolean; onOpen: () => void }) {
  return (
    <button className="flex w-full min-w-0 max-w-full items-center gap-3 text-left" onClick={onOpen} data-testid="file-bubble">
      <FileIcon name={name} className={mine ? "bg-white/20 text-white" : undefined} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium" data-testid="file-name">{name}</span>
        <span className={cx("block text-[11px]", mine ? "text-white/70" : "text-ink-3")}>{file ? `${fmtSize(file.size)} · ` : ""}點一下閱覽</span>
      </span>
    </button>
  );
}

function FilesTab({
  files,
  nameOf,
  onOpen,
  roomId,
  onError,
}: {
  files: RoomFile[] | null;
  nameOf: (a: Address | null) => string;
  onOpen: (f: RoomFile) => void;
  roomId: string;
  onError: (e: unknown) => void;
}) {
  if (files === null) return <div className="flex flex-1 justify-center py-6"><Spinner className="size-5 text-brand" /></div>;
  if (files.length === 0) return <p className="flex-1 py-6 text-center text-sm text-ink-3">還沒有分享的檔案，按輸入列的「＋」上傳</p>;
  return (
    <ul className="flex-1 divide-y divide-line">
      {files.map((f) => (
        <li key={f.key} className="flex items-center gap-3 py-2.5">
          <button className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={() => onOpen(f)}>
            <FileIcon name={f.name} />
            <span className="min-w-0">
              <span className="block truncate text-[15px] font-medium">{f.name}</span>
              <span className="block truncate text-[11px] text-ink-3">
                {fmtSize(f.size)} · {new Date(f.lastModified).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                {f.uploader ? ` · ${nameOf(f.uploader)}` : ""}
              </span>
            </span>
          </button>
          <button className="grid size-9 place-items-center rounded-lg text-ink-2 hover:bg-surface-2" aria-label={`下載 ${f.name}`} onClick={() => download(roomId, f.key).catch(onError)}>
            <Icon d={ICON.download} />
          </button>
        </li>
      ))}
    </ul>
  );
}

async function signedUrl(roomId: string, key: string, dl: boolean) {
  return (await api<{ url: string }>(`/api/rooms/${roomId}/files/url?key=${encodeURIComponent(key)}${dl ? "&download=1" : ""}`)).url;
}

async function download(roomId: string, key: string) {
  const url = await signedUrl(roomId, key, true);
  const a = document.createElement("a");
  a.href = url;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** 檔案閱覽：圖片、影片、音訊、PDF、純文字可直接在 App 內閱覽，其他格式提供下載 */
function FileViewer({ roomId, file, onClose, onError }: { roomId: string; file: { key: string; name: string }; onClose: () => void; onError: (e: unknown) => void }) {
  const kind = kindOf(file.name);
  const [url, setUrl] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    let alive = true;
    signedUrl(roomId, file.key, false)
      .then(async (u) => {
        if (!alive) return;
        setUrl(u);
        if (kind === "text") {
          const r = await fetch(u);
          if (!r.ok) throw new Error("無法讀取檔案");
          const t = await r.text();
          if (alive) setText(t.length > 200_000 ? `${t.slice(0, 200_000)}\n…（內容過長，請下載完整檔案）` : t);
        }
      })
      .catch((e) => {
        if (alive) {
          setBroken(true);
          onError(e);
        }
      });
    return () => {
      alive = false;
    };
  }, [roomId, file.key, kind, onError]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const body = useMemo(() => {
    if (broken) return <p className="text-sm text-white/70">無法載入這個檔案</p>;
    if (!url) return <Spinner className="size-6 text-white" />;
    if (kind === "image")
      // eslint-disable-next-line @next/next/no-img-element
      return <img src={url} alt={file.name} className="max-h-full max-w-full object-contain" onError={() => setBroken(true)} />;
    if (kind === "video") return <video src={url} controls playsInline autoPlay className="max-h-full max-w-full" />;
    if (kind === "audio") return <audio src={url} controls autoPlay className="w-full max-w-md" />;
    if (kind === "pdf") return <iframe src={url} title={file.name} className="size-full rounded-lg bg-white" />;
    if (kind === "text")
      return text === null ? <Spinner className="size-6 text-white" /> : <pre className="size-full overflow-auto whitespace-pre-wrap break-words rounded-lg bg-surface p-3 text-left text-xs text-ink">{text}</pre>;
    return (
      <div className="space-y-3 text-center">
        <FileIcon name={file.name} className="mx-auto size-16 text-sm" />
        <p className="text-sm text-white/70">這個格式無法在 App 內閱覽，請下載後開啟</p>
      </div>
    );
  }, [broken, url, kind, text, file.name]);

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black/95 text-white" role="dialog" aria-label={file.name} data-testid="file-viewer">
      <div className="flex items-center gap-2 px-3 pb-2 pt-[max(env(safe-area-inset-top),12px)]">
        <button className="grid size-10 place-items-center rounded-lg hover:bg-white/10" onClick={onClose} aria-label="關閉">
          <Icon d={ICON.close} />
        </button>
        <div className="min-w-0 flex-1 truncate text-sm font-medium">{file.name}</div>
        <button className="flex items-center gap-1 rounded-lg px-3 py-2 text-sm hover:bg-white/10" onClick={() => download(roomId, file.key).catch(onError)} data-testid="file-download">
          <Icon d={ICON.download} className="size-4" /> 下載
        </button>
      </div>
      <div className="grid min-h-0 flex-1 place-items-center p-3 pb-[max(env(safe-area-inset-bottom),12px)]">{body}</div>
    </div>
  );
}

function LocationBubble({ loc, note, mine }: { loc: { lat: number; lng: number; accuracy?: number | null }; note?: string; mine: boolean }) {
  const osm = `https://www.openstreetmap.org/?mlat=${loc.lat}&mlon=${loc.lng}#map=17/${loc.lat}/${loc.lng}`;
  const gmap = `https://www.google.com/maps/search/?api=1&query=${loc.lat},${loc.lng}`;
  return (
    <div data-testid="location-bubble">
      <div className="text-xs opacity-80">📍 {mine ? "你分享的位置" : "對方分享的位置"}</div>
      <div className="font-mono text-sm">{loc.lat}, {loc.lng}</div>
      {loc.accuracy ? <div className={cx("text-[11px]", mine ? "text-white/70" : "text-ink-3")}>誤差約 {loc.accuracy} 公尺</div> : null}
      {note && <div className="text-sm">{note}</div>}
      <div className="mt-1 flex gap-3 text-xs">
        <a href={gmap} target="_blank" rel="noopener noreferrer" className="underline">Google 地圖</a>
        <a href={osm} target="_blank" rel="noopener noreferrer" className="underline">OpenStreetMap</a>
      </div>
    </div>
  );
}
