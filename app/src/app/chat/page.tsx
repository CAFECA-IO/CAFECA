"use client";

import { EmptyState } from "@/components/empty-state";
import { ListSkeleton } from "@/components/skeleton";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { getAddress, isAddress, type Address } from "viem";
import { api } from "@/lib/client";
import { nearEnd, scrollToEnd } from "@/lib/scroll";
import { linkDropHere } from "@/lib/drophere-link";
import { AppShell } from "@/components/app-shell";
import { AgentAvatar, AiBadge } from "@/components/agent-ui";
import { CallView, PhoneIcon, fmtDuration } from "@/components/call-view";
import { MapThumb } from "@/components/map-thumb";
import { NoticeBell } from "@/components/notice-bell";
import { preview, previewKind, useInbox } from "@/components/inbox-provider";
import { ClipIcon, PinIcon } from "@/components/icons";
import { WhaleHello, WhaleLoading } from "@/components/room-art";
import { useWallet } from "@/components/wallet-provider";
import { Badge, Button, Notice, Panel, Spinner, cx, errMsg, inputCls, short, useToast } from "@/components/ui";
import { AddressInput } from "@/components/address-input";
import { ContactsPanel, InvitesPanel, type Overview } from "./contacts";
import { useConfirm } from "@/components/admin-ui";

/**
 * 聊天：串接 DropHere 的 CAFECA Room（兩人一間）。
 * 文字與位置訊息、視訊通話、檔案分享（閱覽與下載）；進入聊天室時隱藏下方選單。
 */

type RoomItem = { id: string; peer: Address; handle: string | null; peerLinked: boolean; lastAt: number };
type DeletionPreview = { files: number; callActive: boolean; peerContent: boolean; allowed: boolean; reason: string | null; inactive: boolean; lastActivity: number };
/** 久未使用：最後一則訊息（或建立時間）超過 90 天 */
const INACTIVE_MS = 90 * 86_400_000;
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
/** 通話紀錄：作者是拒接的人（拒接、忙線）或撥出的人（未接） */
const CALL_MSG = /^📞 (未接來電|已取消通話|拒接來電|忙線中|通話時長 [\d:]+)$/;
function callRecordText(kind: string, mine: boolean) {
  if (kind === "未接來電") return mine ? "對方未接聽" : "未接來電";
  if (kind === "已取消通話") return mine ? "你取消了通話" : "未接來電";
  if (kind === "拒接來電") return mine ? "你拒接了來電" : "對方拒絕了通話";
  if (kind === "忙線中") return mine ? "你以忙線中拒接" : "對方忙線中";
  return kind;
}
/** 對方看來是漏接的紀錄（紅字） */
const isMissedFor = (kind: string, mine: boolean) => !mine && (kind === "未接來電" || kind === "已取消通話");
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
    <AppShell title={room ? "聊天室" : "聊天"} hideNav={!!room} hideHeader={!!room}>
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
  const [note, setNote] = useState("");
  /** 邀請與聯絡人（服務條款 2027-01 第五條第 4 項） */
  const [overview, setOverview] = useState<Overview | null>(null);
  /** 從「可以通話的對象」按通話：開啟聊天室後自動撥出 */
  const [startCall, setStartCall] = useState<{ roomId: string; at: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const inbox = useInbox();
  /** 從來電畫面接聽：開啟該聊天室並加入通話 */
  const [pendingCall, setPendingCall] = useState<{ roomId: string; at: number } | null>(null);
  const [notifyPerm, setNotifyPerm] = useState<NotificationPermission | "unsupported">("unsupported");
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNotifyPerm(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  }, []);

  const loadRooms = useCallback(async () => {
    try {
      const r = await api<{ rooms: RoomItem[] }>("/api/rooms");
      setRooms(r.rooms);
    } catch (e) {
      toast(errMsg(e), "danger");
    }
  }, [toast]);

  // 刪除聊天室：先檢查（通話中、對方的內容），再以確認對話框說明影響；雙方的訊息與檔案都會刪除
  const confirm = useConfirm();
  const [sheet, setSheet] = useState<RoomItem | null>(null);
  const [cleanup, setCleanup] = useState(false);
  /** 判斷「久未使用」的基準時間（開啟頁面時） */
  const [now] = useState(() => Date.now());
  const removeRoom = useCallback(
    async (r: RoomItem): Promise<boolean> => {
      try {
        const p = await api<DeletionPreview>(`/api/rooms/${r.id}`);
        if (!p.allowed) {
          toast(p.reason ?? "現在無法刪除這個聊天室", "danger");
          return false;
        }
        const name = displayName({ address: r.peer, handle: r.handle });
        const ok = await confirm({
          title: `刪除與 ${name} 的聊天室？`,
          body: `雙方在這個聊天室的訊息${p.files ? `與 ${p.files} 個檔案` : ""}都會刪除，無法復原。對方會收到通知。`,
          confirmLabel: "刪除聊天室",
          tone: "danger",
        });
        if (ok === false) return false;
        const res = await api<{ deleted: boolean; pending: boolean }>(`/api/rooms/${r.id}`, undefined, "DELETE");
        toast(res.pending ? "已從你的清單移除；對方的聊天授權恢復後會完成刪除" : "已刪除聊天室", "ok");
        inbox.refresh();
        await loadRooms();
        return true;
      } catch (e) {
        toast(errMsg(e), "danger");
        return false;
      }
    },
    [confirm, toast, inbox, loadRooms],
  );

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

  const loadOverview = useCallback(() => {
    api<Overview>("/api/chat/invites")
      .then(setOverview)
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!linked) return;
    loadOverview();
    const t = setInterval(() => document.visibilityState === "visible" && loadOverview(), 30_000);
    return () => clearInterval(t);
  }, [linked, loadOverview]);

  // 對方剛建立的聊天室（收件匣先收到）：重新讀取清單
  const known = useMemo(() => new Set((rooms ?? []).map((r) => r.id)), [rooms]);
  const hasNew = !!rooms && inbox.rooms.some((r) => !known.has(r.id));
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (hasNew) loadRooms();
  }, [hasNew, loadRooms]);

  // 進入聊天室時加一筆瀏覽紀錄（網址帶 ?room=），返回鍵回到清單；從其他頁（通知等）返回時依網址重新開啟聊天室
  /** 這個聊天室是不是由清單開啟（有自己的瀏覽紀錄可以返回） */
  const pushed = useRef(false);
  const open = useCallback(
    (r: RoomItem) => {
      window.history.pushState({ chatRoom: r.id }, "", `/chat?room=${r.id}`);
      pushed.current = true;
      setRoom(r);
    },
    [setRoom],
  );
  useEffect(() => {
    const onPop = () => {
      const rid = new URLSearchParams(window.location.search).get("room");
      if (!rid) setRoom(null);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [setRoom]);
  // 網址帶 ?room=（重新整理、從通知頁返回）：開啟那間聊天室
  const wanted = useRef<string | null>(null);
  useEffect(() => {
    wanted.current = new URLSearchParams(window.location.search).get("room");
  }, []);
  useEffect(() => {
    const rid = wanted.current;
    if (!rid || room) return;
    const r = rooms?.find((x) => x.id === rid) ?? (() => {
      const x = inbox.rooms.find((y) => y.id === rid);
      return x ? { id: x.id, peer: x.peer, handle: x.handle, peerLinked: true, lastAt: x.lastMessage?.sentAt ?? 0 } : null;
    })();
    if (!r) return;
    wanted.current = null;
    pushed.current = false;
    setRoom(r);
  }, [rooms, inbox.rooms, room, setRoom]);
  // 接聽來電：開啟那間聊天室（已開著時直接加入通話）
  const { answer, clearAnswer } = inbox;
  useEffect(() => {
    if (!answer) return;
    const r = rooms?.find((x) => x.id === answer.roomId) ?? (() => {
      const x = inbox.rooms.find((y) => y.id === answer.roomId);
      return x ? { id: x.id, peer: x.peer, handle: x.handle, peerLinked: true, lastAt: Date.now() } : null;
    })();
    if (!r) return;
    clearAnswer();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPendingCall(answer);
    if (room?.id !== r.id) open(r);
  }, [answer, clearAnswer, rooms, inbox.rooms, room?.id, open]);

  const back = () => {
    if (pushed.current && window.history.state?.chatRoom) window.history.back();
    else {
      window.history.replaceState(null, "", "/chat");
      setRoom(null);
    }
    pushed.current = false;
    loadRooms();
  };

  const enable = async () => {
    setBusy(true);
    try {
      await linkDropHere(wallet!, handle ?? null);
      setLinked(true);
      inbox.refresh();
      toast("聊天已啟用", "ok");
    } catch (e) {
      toast(errMsg(e), "danger");
    } finally {
      setBusy(false);
    }
  };

  /** 開啟與聯絡人的聊天室（第一次開啟時建立）；call：開啟後自動撥出 */
  const openPeer = async (p: { address: Address; handle: string | null }, call = false) => {
    try {
      const { id } = await api<{ id: string }>("/api/rooms", { peer: p.address });
      const existing = rooms?.find((r) => r.id === id);
      if (call) setStartCall({ roomId: id, at: Date.now() });
      open(existing ?? { id, peer: p.address, handle: p.handle, peerLinked: true, lastAt: Date.now() });
    } catch (e) {
      if (errMsg(e) === NOT_LINKED) setLinked(false);
      else toast(errMsg(e), "danger");
    }
  };

  /** 送出邀請：已經是聯絡人就直接開啟聊天室；對方也邀請過我時直接成為聯絡人 */
  const start = async () => {
    setBusy(true);
    try {
      const q = newPeer.trim();
      const p = isAddress(q) ? await api<{ address: Address; handle: string | null }>(`/api/profile?q=${getAddress(q)}`) : await api<{ address: Address; handle: string | null }>(`/api/profile?q=${encodeURIComponent(q)}`);
      const r = await api<{ status: "sent" | "contact" | "accepted" }>("/api/chat/invites", { action: "send", peer: p.address, note: note.trim() || undefined });
      setNewPeer("");
      setNote("");
      loadOverview();
      if (r.status === "sent") toast(`已送出邀請，${displayName(p)} 同意後就能聊天`, "ok");
      else {
        if (r.status === "accepted") toast(`${displayName(p)} 也邀請過你，現在可以聊天`, "ok");
        await openPeer(p);
      }
    } catch (e) {
      if (errMsg(e) === NOT_LINKED) setLinked(false);
      else toast(errMsg(e), "danger");
    } finally {
      setBusy(false);
    }
  };

  if (linked === null) return <ListSkeleton framed rows={4} label="載入聊天中" />;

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

  if (room)
    return (
      <RoomView
        room={room}
        autoAnswer={pendingCall?.roomId === room.id ? pendingCall.at : null}
        autoCall={startCall?.roomId === room.id ? startCall.at : null}
        onAutoCalled={() => setStartCall(null)}
        onAutoAnswered={() => setPendingCall(null)}
        onBack={back}
        onUnlinked={() => { setRoom(null); setLinked(false); }}
        onDelete={async () => {
          if (await removeRoom(room)) back();
        }}
      />
    );

  const info = new Map(inbox.rooms.map((r) => [r.id, r]));
  const sorted = [...(rooms ?? [])].sort((a, b) => {
    const x = info.get(a.id);
    const y = info.get(b.id);
    return Number(!!y?.call?.active) - Number(!!x?.call?.active) || Math.max(y?.lastMessage?.sentAt ?? 0, b.lastAt) - Math.max(x?.lastMessage?.sentAt ?? 0, a.lastAt);
  });
  const lastActivity = (r: RoomItem) => Math.max(info.get(r.id)?.lastMessage?.sentAt ?? 0, r.lastAt);
  const inactiveRooms = sorted.filter((r) => now - lastActivity(r) > INACTIVE_MS && !info.get(r.id)?.call?.active);
  const fmtTime = (t: number) =>
    new Date(t).toDateString() === new Date().toDateString()
      ? new Date(t).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" })
      : new Date(t).toLocaleDateString("zh-TW", { month: "numeric", day: "numeric" });

  return (
    <>
      <div className="flex gap-2">
        <AddressInput value={newPeer} onChange={setNewPeer} placeholder="輸入 @代稱 或地址邀請聊天" />
        <Button variant="secondary" onClick={start} disabled={!newPeer} busy={busy} testId="invite-send">送出邀請</Button>
      </div>
      {newPeer.trim() && (
        <input
          className={cx(inputCls, "-mt-1 h-10 text-sm")}
          placeholder={`附一句介紹（選填，${overview?.limits.noteMax ?? 100} 字內）`}
          maxLength={overview?.limits.noteMax ?? 100}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          data-testid="invite-note"
        />
      )}

      {notifyPerm === "default" && (
        <button
          className="flex w-full items-center gap-2.5 rounded-xl border border-line px-3 py-2 text-left text-sm text-ink-2 hover:bg-surface-2"
          onClick={async () => setNotifyPerm(await Notification.requestPermission())}
          data-testid="notify-enable"
        >
          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-brand-bg text-brand">
            <Icon d={ICON.bell} className="size-4" />
          </span>
          開啟通知：網頁在背景時也能收到來電與新訊息提醒
        </button>
      )}

      {overview && <InvitesPanel data={overview} reload={loadOverview} />}
      {overview && <ContactsPanel data={overview} reload={loadOverview} onMessage={(p) => openPeer(p)} onCall={(p) => openPeer(p, true)} />}

      <Panel
        title="用戶"
        action={
          inactiveRooms.length > 0 && (
            <button className="text-xs text-brand" onClick={() => setCleanup(true)} data-testid="rooms-cleanup">
              整理（{inactiveRooms.length}）
            </button>
          )
        }
      >
        {rooms === null ? (
          <ListSkeleton rows={3} label="載入對話中" />
        ) : rooms.length === 0 ? (
          <EmptyState compact art="chat" title="還沒有對話" description="在上方輸入對方的 @代稱或地址開始聊天。" />
        ) : (
          <ul className="divide-y divide-line">
            {sorted.map((r) => {
              const x = info.get(r.id);
              const unread = x?.unread ?? 0;
              const calling = !!x?.call?.active;
              const last = x?.lastMessage;
              return (
                <li key={r.id}>
                  <button
                    className="flex w-full min-w-0 items-center gap-3 py-3 text-left"
                    onClick={() => open(r)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setSheet(r);
                    }}
                    {...longPress(() => setSheet(r))}
                    data-testid="chat-room"
                  >
                    <Avatar address={r.peer} handle={r.handle} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className={cx("min-w-0 flex-1 truncate", unread ? "font-semibold" : "font-medium")}>{displayName({ address: r.peer, handle: r.handle })}</span>
                        {!calling && now - lastActivity(r) > INACTIVE_MS && <Badge>久未使用</Badge>}
                        {last && <span className="shrink-0 text-[11px] text-ink-3">{fmtTime(last.sentAt)}</span>}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={cx("flex min-w-0 flex-1 items-center gap-1 text-sm", calling ? "text-ok" : unread ? "text-ink" : "text-ink-3")}>
                          {(() => {
                            const kind = calling ? "call" : last ? previewKind(last.text, last.location) : "text";
                            const Glyph = kind === "call" ? PhoneIcon : kind === "file" ? ClipIcon : kind === "location" ? PinIcon : null;
                            return Glyph ? <Glyph className="size-3.5 shrink-0" /> : null;
                          })()}
                          <span className="truncate">{calling ? "通話中" : last ? preview(last.text, last.location) : r.peerLinked ? "還沒有訊息" : "對方尚未啟用聊天"}</span>
                        </span>
                        {unread > 0 && (
                          <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-brand px-1.5 text-[11px] font-semibold text-white" data-testid="room-unread">
                            {unread > 99 ? "99+" : unread}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <AgentConversations fmtTime={fmtTime} />

      {sheet && (
        <ActionSheet title={displayName({ address: sheet.peer, handle: sheet.handle })} onClose={() => setSheet(null)}>
          <button
            className="w-full rounded-xl px-4 py-3 text-left text-danger hover:bg-surface-2"
            onClick={() => {
              const r = sheet;
              setSheet(null);
              void removeRoom(r);
            }}
            data-testid="room-delete"
          >
            刪除聊天室
          </button>
        </ActionSheet>
      )}
      {cleanup && (
        <CleanupSheet
          rooms={inactiveRooms}
          lastActivity={lastActivity}
          onClose={() => setCleanup(false)}
          onDone={() => {
            inbox.refresh();
            loadRooms();
          }}
        />
      )}
    </>
  );
}

type AgentRow = { key: string; href: string; name: string; mono?: boolean; sub: string; last: string; at: number; unread: number };

/**
 * 智能代理（與一般用戶分開列出）：
 * - 公司登記的智能代理傳來的通知，每個智能代理一個對話
 * - 自己的區塊鏈智能代理（ADR-15；功能關閉或沒有時不列）
 */
function AgentConversations({ fmtTime }: { fmtTime: (t: number) => string }) {
  const [rows, setRows] = useState<AgentRow[] | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const [threads, drones] = await Promise.all([
        api<{ threads: { agent: { id: string; name: string; company: string }; last: { title: string; at: number }; unread: number }[] }>("/api/agents/notices?threads=1").then((r) => r.threads, () => []),
        api<{ conversations: { drone: string; status: string; last: { text: string; at: number } | null; unread: number }[] }>("/api/borg/conversations").then((r) => r.conversations, () => []),
      ]);
      if (!alive) return;
      setRows(
        [
          ...threads.map((t) => ({ key: t.agent.id, href: `/chat/agent/${t.agent.id}`, name: t.agent.name, sub: t.agent.company ? `負責公司：${t.agent.company}` : "", last: t.last.title, at: t.last.at, unread: t.unread })),
          ...drones.map((c) => ({
            key: c.drone,
            href: `/borg/${c.drone}`,
            name: short(c.drone, 6),
            mono: true,
            sub: "你的區塊鏈智能代理",
            last: c.last?.text ?? (c.status === "active" ? "還沒有訊息" : "等待區塊鏈智能代理上線"),
            at: c.last?.at ?? 0,
            unread: c.unread,
          })),
        ].sort((a, b) => b.at - a.at),
      );
    };
    load();
    const t = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  if (!rows?.length) return null;
  return (
    <Panel title={<span className="flex items-center gap-1.5">智能代理 <AiBadge /></span>}>
      <ul className="divide-y divide-line" data-testid="agent-conversations">
        {rows.map((r) => (
          <li key={r.key}>
            <Link href={r.href} className="flex min-w-0 items-center gap-3 py-3">
              <AgentAvatar name={r.mono ? "D" : r.name} className="size-10 text-base" />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className={cx("min-w-0 flex-1 truncate", r.mono && "font-mono", r.unread ? "font-semibold" : "font-medium")}>{r.name}</span>
                  {r.at > 0 && <span className="shrink-0 text-[11px] text-ink-3">{fmtTime(r.at)}</span>}
                </span>
                {r.sub && <span className="block truncate text-[11px] text-ink-3">{r.sub}</span>}
                <span className="flex items-center gap-2">
                  <span className={cx("min-w-0 flex-1 truncate text-sm", r.unread ? "text-ink" : "text-ink-3")}>{r.last}</span>
                  {r.unread > 0 && (
                    <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-brand px-1.5 text-[11px] font-semibold text-white">{r.unread > 99 ? "99+" : r.unread}</span>
                  )}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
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
  bell: "M18 16v-5a6 6 0 00-12 0v5l-1.5 2h15zM10 20.5a2 2 0 004 0",
  folder: "M3 6.5A1.5 1.5 0 014.5 5H9l2 2.5h8.5A1.5 1.5 0 0121 9v9.5a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 18.5z",
  more: "M5 12h.01M12 12h.01M19 12h.01",
};

/** 長按（觸控）開啟選單；移動或提早放開就取消 */
function longPress(fn: () => void, ms = 550) {
  let t: ReturnType<typeof setTimeout> | null = null;
  const clear = () => {
    if (t) clearTimeout(t);
    t = null;
  };
  return {
    onTouchStart: () => {
      clear();
      t = setTimeout(() => {
        t = null;
        navigator.vibrate?.(10);
        fn();
      }, ms);
    },
    onTouchMove: clear,
    onTouchEnd: clear,
    onTouchCancel: clear,
  };
}

/** 底部動作選單（手機）／置中選單（桌面）；Esc 或點背景關閉 */
function ActionSheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-md rounded-t-3xl bg-surface p-3 pb-[max(env(safe-area-inset-bottom),12px)] shadow-2xl sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="truncate px-4 pb-2 pt-1 text-center text-sm font-medium text-ink-3">{title}</div>
        {children}
        <button className="mt-1 w-full rounded-xl px-4 py-3 text-center font-medium hover:bg-surface-2" onClick={onClose}>
          取消
        </button>
      </div>
    </div>
  );
}

/** 整理：列出久未使用的聊天室，多選後一次刪除（逐間檢查能不能刪、各有幾個檔案） */
function CleanupSheet({ rooms, lastActivity, onClose, onDone }: { rooms: RoomItem[]; lastActivity: (r: RoomItem) => number; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [preview, setPreview] = useState<Record<string, DeletionPreview | "error">>({});
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    for (const r of rooms.slice(0, 30))
      api<DeletionPreview>(`/api/rooms/${r.id}`)
        .then((p) => alive && setPreview((x) => ({ ...x, [r.id]: p })))
        .catch(() => alive && setPreview((x) => ({ ...x, [r.id]: "error" })));
    return () => {
      alive = false;
    };
  }, [rooms]);
  const list = rooms.slice(0, 30);
  const selectable = list.filter((r) => {
    const p = preview[r.id];
    return p && p !== "error" && p.allowed;
  });
  const files = [...picked].reduce((n, id) => {
    const p = preview[id];
    return n + (p && p !== "error" ? p.files : 0);
  }, 0);
  const run = async () => {
    const ok = await confirm({
      title: `刪除 ${picked.size} 個聊天室？`,
      body: `雙方在這些聊天室的訊息${files ? `與 ${files} 個檔案` : ""}都會刪除，無法復原。對方會收到通知。`,
      confirmLabel: "刪除聊天室",
      tone: "danger",
    });
    if (ok === false) return;
    setBusy(true);
    let done = 0;
    let failed = 0;
    for (const id of picked) {
      try {
        await api(`/api/rooms/${id}`, undefined, "DELETE");
        done++;
      } catch {
        failed++;
      }
    }
    setBusy(false);
    toast(failed ? `已刪除 ${done} 個聊天室，${failed} 個失敗` : `已刪除 ${done} 個聊天室`, failed ? "danger" : "ok");
    onDone();
    onClose();
  };
  const fmt = (t: number) => new Date(t).toLocaleDateString("zh-TW");
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose} role="dialog" aria-modal="true" aria-label="整理聊天室">
      <div className="flex max-h-[85dvh] w-full max-w-md flex-col rounded-t-3xl bg-surface p-4 pb-[max(env(safe-area-inset-bottom),16px)] shadow-2xl sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-1 font-semibold">整理聊天室</div>
        <p className="mb-3 text-xs text-ink-3">超過 90 天沒有新訊息的聊天室。刪除後雙方的訊息與檔案都會消失。</p>
        <ul className="-mx-1 min-h-0 flex-1 divide-y divide-line overflow-y-auto px-1">
          {list.map((r) => {
            const p = preview[r.id];
            const can = !!p && p !== "error" && p.allowed;
            return (
              <li key={r.id}>
                <label className={cx("flex items-center gap-3 py-2.5", !can && "opacity-60")}>
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--brand)]"
                    disabled={!can || busy}
                    checked={picked.has(r.id)}
                    onChange={(e) =>
                      setPicked((x) => {
                        const n = new Set(x);
                        if (e.target.checked) n.add(r.id);
                        else n.delete(r.id);
                        return n;
                      })
                    }
                  />
                  <Avatar address={r.peer} handle={r.handle} className="size-9" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{displayName({ address: r.peer, handle: r.handle })}</span>
                    <span className="block truncate text-xs text-ink-3">
                      最後使用 {fmt(lastActivity(r))}
                      {!p ? " · 檢查中…" : p === "error" ? " · 無法檢查" : p.allowed ? (p.files ? ` · ${p.files} 個檔案` : "") : ` · ${p.reason}`}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        <div className="mt-3 flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            variant="danger"
            className="flex-1"
            busy={busy}
            disabled={!picked.size}
            onClick={run}
            testId="rooms-cleanup-delete"
          >
            刪除{picked.size ? `（${picked.size}）` : ""}
          </Button>
        </div>
        {selectable.length > 1 && picked.size < selectable.length && (
          <button className="mt-2 text-xs text-brand" onClick={() => setPicked(new Set(selectable.map((r) => r.id)))} disabled={busy}>
            全選可刪除的聊天室
          </button>
        )}
      </div>
    </div>
  );
}

// ───────────────────────── 聊天室 ─────────────────────────

function RoomView({
  room,
  autoCall,
  onAutoCalled,
  autoAnswer,
  onAutoAnswered,
  onBack,
  onUnlinked,
  onDelete,
}: {
  room: RoomItem;
  /** 從「可以通話的對象」按通話：進入後自動撥出（只用一次） */
  autoCall: number | null;
  onAutoCalled: () => void;
  autoAnswer: number | null;
  onAutoAnswered: () => void;
  onBack: () => void;
  onUnlinked: () => void;
  onDelete: () => void;
}) {
  const [more, setMore] = useState(false);
  const toast = useToast();
  const inbox = useInbox();
  const [joined, setJoined] = useState<Joined | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  /** 已收到聊天記錄（事件串流的 ready）；之前一律顯示載入動畫，不能顯示「沒有訊息」 */
  const [loaded, setLoaded] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [tab, setTab] = useState<"chat" | "files">("chat");
  const [files, setFiles] = useState<RoomFile[] | null>(null);
  const [callCount, setCallCount] = useState(0);
  /** 通話：outgoing＝我撥出（等待接聽）；incoming＝我接聽來電 */
  const [call, setCall] = useState<"outgoing" | "incoming" | null>(null);
  const [viewing, setViewing] = useState<{ key: string; name: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [composerH, setComposerH] = useState(64);
  const lastSeq = useRef<number | null>(null);
  const tokenRef = useRef<string>("");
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
            setLoaded(true);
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
          } else if (e.type === "call-ended") {
            setCallCount(0);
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

  // 捲動：第一次載入直接到底；在底部附近時跟著新訊息捲動；自己送出後一律捲到最底部
  const forceUntil = useRef(0);
  const firstScroll = useRef(true);
  useEffect(() => {
    const onScroll = () => {
      if (Date.now() > forceUntil.current) stick.current = nearEnd();
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => {
    if (tab !== "chat" || !msgs.length) return;
    if (firstScroll.current || stick.current || Date.now() < forceUntil.current) scrollToEnd(!firstScroll.current);
    firstScroll.current = false;
  }, [msgs.length, tab, composerH]);

  // 收件匣：這間房開著（通話中時不再顯示來電）
  const { setActive, markRead } = inbox;
  useEffect(() => {
    setActive(room.id, !!call);
    return () => setActive(null, false);
  }, [room.id, call, setActive]);

  // 從來電畫面接聽：只用一次（之前沒清掉，之後再進這間房會自動加入空的通話，房內的來電畫面也因此被當成通話中而不顯示）
  useEffect(() => {
    if (!autoAnswer) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCall("incoming");
    onAutoAnswered();
  }, [autoAnswer, onAutoAnswered]);

  // 從聯絡人清單按通話：等聊天連線就緒（可以通話）後撥出
  useEffect(() => {
    if (!autoCall || !joined) return;
    onAutoCalled();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (joined.call.enabled !== false) setCall("outgoing");
  }, [autoCall, joined, onAutoCalled]);

  // 檔案：加一筆瀏覽紀錄，返回（按鈕或手勢）回到聊天
  const openFiles = () => {
    window.history.pushState({ chatRoom: room.id, files: true }, "", window.location.href);
    setTab("files");
  };
  const closeFiles = () => {
    if (window.history.state?.files) window.history.back();
    else setTab("chat");
  };
  useEffect(() => {
    const onPop = () => setTab(window.history.state?.files ? "files" : "chat");
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // 已讀：聊天分頁在前景時，讀到最新一則
  const latest = msgs.length ? msgs[msgs.length - 1].seq : 0;
  useEffect(() => {
    if (!latest || tab !== "chat") return;
    const mark = () => document.visibilityState === "visible" && markRead(room.id, latest);
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [latest, tab, room.id, markRead]);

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
      // 自己送出：接下來幾秒內新訊息（含串流送回的這則）都捲到最底部
      stick.current = true;
      forceUntil.current = Date.now() + 5000;
      scrollToEnd();
      const r = await fetch(`/api/rooms/${room.id}/chat`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-chat-token": tokenRef.current },
        body: JSON.stringify(body),
      });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(j.error ?? "送出失敗");
      forceUntil.current = Date.now() + 5000;
      scrollToEnd();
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
    <div className="flex min-h-[calc(100dvh-1rem)] flex-col">
      {/* 置頂列（取代 App 標題列）：返回、對方、檔案、通知、通話 */}
      <div className="sticky top-0 z-40 -mx-4 mb-3 flex items-center gap-2 bg-bg/80 px-4 pb-2.5 pt-[calc(env(safe-area-inset-top)+0.75rem)] backdrop-blur-md">
        <button onClick={tab === "files" ? closeFiles : onBack} className="-ml-1.5 grid size-9 shrink-0 place-items-center rounded-lg text-brand hover:bg-surface-2" aria-label="返回聊天清單" title="返回">
          <Icon d="M15 5l-7 7 7 7" className="size-5" />
        </button>
        <Avatar address={peer.address} handle={peer.handle} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold" data-testid="room-peer">{peerName}</div>
          {tab === "files" ? (
            <div className="text-xs text-ink-3">共享檔案{files?.length ? ` · ${files.length} 個` : ""}</div>
          ) : (
            callCount > 0 && !call && <div className="text-xs text-ok">通話中 · {callCount} 人</div>
          )}
        </div>
        <button
          className={cx("relative grid size-10 shrink-0 place-items-center rounded-xl border", tab === "files" ? "border-brand bg-brand-bg text-brand" : "border-line bg-surface text-ink")}
          onClick={() => (tab === "files" ? closeFiles() : openFiles())}
          aria-label={tab === "files" ? "回到聊天" : files?.length ? `檔案（${files.length} 個）` : "檔案"}
          aria-pressed={tab === "files"}
          title={tab === "files" ? "回到聊天" : "檔案"}
          data-testid="room-files"
        >
          <Icon d={ICON.folder} className="size-5" />
          {!!files?.length && tab !== "files" && (
            <span className="absolute -right-1.5 -top-1.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-surface-2 px-1 text-[10px] font-semibold leading-none text-ink-2 ring-1 ring-line">
              {files.length > 99 ? "99+" : files.length}
            </span>
          )}
        </button>
        <NoticeBell boxed />
        <button
          className={cx("relative grid size-10 shrink-0 place-items-center rounded-xl border", callCount > 0 ? "border-ok bg-surface text-ok" : "border-line bg-surface text-ink")}
          onClick={() => setCall(callCount > 0 ? "incoming" : "outgoing")}
          disabled={!joined || joined.call.enabled === false}
          aria-label={callCount > 0 ? "加入通話" : "通話"}
          title={joined?.call.enabled === false ? "目前沒有開放通話" : callCount > 0 ? "加入通話" : "通話"}
          data-testid="call-start"
        >
          <PhoneIcon className="size-5" />
        </button>
        <button
          className="grid size-10 shrink-0 place-items-center rounded-xl border border-line bg-surface text-ink"
          onClick={() => setMore(true)}
          aria-label="更多"
          aria-haspopup="dialog"
          title="更多"
          data-testid="room-more"
        >
          <Icon d={ICON.more} className="size-5" />
        </button>
      </div>
      {more && (
        <ActionSheet title={peerName} onClose={() => setMore(false)}>
          <button
            className="w-full rounded-xl px-4 py-3 text-left text-danger hover:bg-surface-2 disabled:opacity-50"
            disabled={!!call}
            onClick={() => {
              setMore(false);
              onDelete();
            }}
            data-testid="room-delete"
          >
            刪除聊天室{call ? "（通話中無法刪除）" : ""}
          </button>
        </ActionSheet>
      )}

      {notice && <Notice tone="warn">{notice}</Notice>}
      {!peer.linked && <Notice>對方尚未啟用聊天，啟用後就能看到這裡的訊息與檔案。</Notice>}

      {tab === "chat" ? (
        <div className="flex-1 space-y-2">
          {!loaded && msgs.length === 0 && (
            <div className="flex justify-center py-6">
              <WhaleLoading className="size-48" />
            </div>
          )}
          {hasMore && (
            <button className="mx-auto block text-xs text-ink-3 underline" onClick={loadOlder}>載入更早的訊息</button>
          )}
          {msgs.map((m, i) => {
            const mine = !!joined && m.authorId === joined.me;
            const fileKey = FILE_MSG.exec(m.text)?.[1];
            const callKind = m.location ? null : CALL_MSG.exec(m.text)?.[1];
            const showName = !mine && (!m.authorId || !people[m.authorId] || people[m.authorId].address !== peer.address);
            const day = new Date(m.sentAt).toLocaleDateString("zh-TW");
            const newDay = i === 0 || new Date(msgs[i - 1].sentAt).toLocaleDateString("zh-TW") !== day;
            return (
              <div key={m.id}>
                {newDay && <div className="my-2 text-center text-[11px] text-ink-3">{day}</div>}
                {callKind ? (
                  <div className="flex justify-center" data-testid="call-record">
                    <span className={cx("flex items-center gap-1.5 rounded-full bg-surface-2 px-3 py-1 text-xs", isMissedFor(callKind, mine) ? "text-danger" : "text-ink-2")}>
                      <PhoneIcon className="size-3.5" />
                      {callRecordText(callKind, mine)}
                      <span className="text-ink-3">{new Date(m.sentAt).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" })}</span>
                    </span>
                  </div>
                ) : (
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
                )}
              </div>
            );
          })}
          {loaded && msgs.length === 0 && (
            <div className="flex justify-center py-6">
              <WhaleHello className="size-48" />
            </div>
          )}
        </div>
      ) : (
        <FilesTab files={files} nameOf={nameOfAddress} onOpen={(f) => setViewing({ key: f.key, name: f.name })} roomId={room.id} onError={fail} />
      )}

      {!notice && (
        <>
          {/* 輸入列固定在畫面底部，這裡保留同樣高度，最後一則訊息不會被擋住 */}
          <div aria-hidden className="shrink-0" style={{ height: composerH }} />
          <Composer roomId={room.id} ready={!!joined} post={post} onUploaded={loadFiles} onError={fail} onHeight={setComposerH} />
        </>
      )}

      {viewing && <FileViewer roomId={room.id} file={viewing} onClose={() => setViewing(null)} onError={fail} />}
      {call && joined && (
        <CallView
          outgoing={call === "outgoing"}
          peer={callPeer}
          serverCall={inbox.rooms.find((r) => r.id === room.id)?.call ?? null}
          onLeave={(keepalive) => {
            // DropHere call/leave：立即移出通話，對方未接起前掛斷時對方所有裝置馬上停止響鈴
            fetch(`/api/rooms/${room.id}/call/leave`, { method: "POST", headers: { "x-chat-token": tokenRef.current }, keepalive: !!keepalive }).catch(() => undefined);
          }}
          onFinished={({ outcome, seconds }) => {
            // 聊天室的通話紀錄由撥出方寫入（拒接由拒接的人在伺服器端寫入）
            if (call !== "outgoing") return;
            const text = outcome === "cancelled" ? "📞 已取消通話" : outcome === "unanswered" ? "📞 未接來電" : outcome === "completed" ? `📞 通話時長 ${fmtDuration(seconds)}` : null;
            if (text) post({ text }).catch(() => undefined);
          }}
          getToken={async () => {
            const r = await fetch(`/api/rooms/${room.id}/call`, { method: "POST", headers: { "x-chat-token": tokenRef.current } });
            const j = (await r.json().catch(() => ({}))) as { url?: string; token?: string; error?: string };
            if (!r.ok || !j.url || !j.token) throw new Error(j.error ?? "無法加入通話");
            return { url: j.url, token: j.token };
          }}
          onClose={() => setCall(null)}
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
  onHeight,
}: {
  roomId: string;
  ready: boolean;
  post: (body: Record<string, unknown>) => Promise<void>;
  onUploaded: () => void;
  onError: (e: unknown) => void;
  /** 輸入列高度改變時回報（輸入多行文字、開啟選單） */
  onHeight: (h: number) => void;
}) {
  const toast = useToast();
  const [text, setText] = useState("");
  const bar = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const keyboard = useKeyboardInset();

  // 回報高度給聊天室保留空間（含螢幕鍵盤遮住的高度，捲到底時最後一則才不會被擋住）
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const report = () => onHeight(el.offsetHeight + keyboard);
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [onHeight, keyboard]);

  // 輸入框隨內容自動長高（上限由 CSS max-height 決定，超過時在框內捲動）
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  const onKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    // 觸控裝置的 Enter 是換行，以紙飛機按鈕送出；有實體鍵盤時 Enter 送出、Shift+Enter 換行
    if (window.matchMedia("(pointer: coarse)").matches) return;
    e.preventDefault();
    send();
  };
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

  const canSend = ready && busy !== "file" && (loc ? true : !!text.trim());

  return (
    <div
      ref={bar}
      className="fixed inset-x-0 z-40 mx-auto max-w-md space-y-2 border-t border-line bg-surface/85 px-3 pt-2 backdrop-blur-xl"
      style={{ bottom: keyboard, paddingBottom: keyboard ? 8 : "max(env(safe-area-inset-bottom), 8px)" }}
      data-testid="chat-composer"
    >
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
          <PinIcon className="size-4 shrink-0 text-brand" />
          <span className="min-w-0 flex-1">
            即將分享你目前的位置
            <span className="block text-xs text-ink-3">{loc.lat}, {loc.lng}（誤差約 {loc.accuracy} 公尺）</span>
          </span>
          <button className="text-xs text-ink-3 underline" onClick={() => setLoc(null)}>取消</button>
        </div>
      )}
      <div className="flex items-end gap-2">
        <button
          className={cx("grid size-11 shrink-0 place-items-center rounded-full border transition-transform", menu ? "rotate-45 border-brand bg-brand-bg text-brand" : "border-line text-ink-2")}
          onClick={() => setMenu(!menu)}
          aria-label="更多功能"
          aria-expanded={menu}
          disabled={!ready}
          data-testid="chat-plus"
        >
          <Icon d="M12 5v14M5 12h14" />
        </button>
        <textarea
          ref={area}
          rows={1}
          className="block max-h-[45dvh] min-h-11 w-full resize-none overflow-y-auto rounded-[22px] border border-line bg-surface-2 px-4 py-[10px] text-[15px] leading-6 outline-none placeholder:text-ink-3 focus:border-brand"
          value={text}
          maxLength={1000}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          placeholder={loc ? "附註（選填）" : "輸入訊息"}
          enterKeyHint="enter"
          data-testid="chat-input"
        />
        <button
          className={cx("grid size-11 shrink-0 place-items-center rounded-full text-white transition active:scale-95", canSend ? "brand-gradient" : "bg-surface-2 text-ink-3")}
          onClick={send}
          disabled={!canSend || busy === "send"}
          aria-label="送出"
          title="送出"
          data-testid="chat-send"
        >
          {busy === "send" ? (
            <Spinner className="size-5" />
          ) : (
            <svg viewBox="0 0 24 24" className="size-5 -translate-x-px translate-y-px" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M21.5 2.5L10.5 13.5M21.5 2.5l-7 19-4-8-8-4z" />
            </svg>
          )}
        </button>
      </div>
      {text.length > 900 && <div className="px-1 text-right text-[11px] text-ink-3">{text.length} / 1000</div>}
    </div>
  );
}

/** 螢幕鍵盤遮住的高度（iOS Safari 的 fixed 元素不會隨鍵盤上移，以 visualViewport 計算） */
function useKeyboardInset() {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => setInset(Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)));
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    update();
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);
  return inset;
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
  if (files === null) return <ListSkeleton rows={3} className="flex-1" label="載入檔案中" />;
  if (files.length === 0) return <EmptyState className="flex-1" art="file" title="還沒有分享的檔案" description="按輸入列的「＋」上傳" />;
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
      <div className="flex items-center gap-1 text-xs opacity-80"><PinIcon className="size-3.5" />{mine ? "你分享的位置" : "對方分享的位置"}</div>
      <MapThumb lat={loc.lat} lng={loc.lng} accuracy={loc.accuracy} href={gmap} className="mt-1.5" />
      <div className="mt-1 font-mono text-xs opacity-80">{loc.lat}, {loc.lng}</div>
      {loc.accuracy ? <div className={cx("text-[11px]", mine ? "text-white/70" : "text-ink-3")}>誤差約 {loc.accuracy} 公尺</div> : null}
      {note && <div className="text-sm">{note}</div>}
      <div className="mt-1 flex gap-3 text-xs">
        <a href={gmap} target="_blank" rel="noopener noreferrer" className="underline">Google 地圖</a>
        <a href={osm} target="_blank" rel="noopener noreferrer" className="underline">OpenStreetMap</a>
      </div>
    </div>
  );
}
