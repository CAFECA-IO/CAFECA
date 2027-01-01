"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Address } from "viem";
import { api } from "@/lib/client";
import { playWhaleRing } from "@/lib/ringtone";
import { IncomingCall } from "./call-view";
import { short } from "./ui";
import { useWallet } from "./wallet-provider";

/**
 * Info: (20261208 - Luphia)
 * 聊天收件匣（DropHere 帳戶層級 API）：只要開著 CAFECA 網頁就能收到來電與未讀數。
 * - 打開時取得摘要（每間房的未讀數、最後一則訊息、進行中的通話），之後以一條事件串流更新
 * - 串流直接連 DropHere（streamToken 一小時有效；斷線或過期時重新取得摘要）
 * - 來電：任何頁面都顯示接聽／拒絕畫面，接聽後進入聊天室通話
 * - 未讀數：下方選單「聊天」徽章與分頁標題；分頁在背景時以系統通知提醒（使用者允許時）
 */

export type InboxCall = {
  active: boolean;
  /** Info: (20261209 - Luphia) 這一通的代號（拒接時帶上，避免誤拒同一間房後來的另一通） */
  id?: string | null;
  participants: number;
  startedAt: number | null;
  startedBy: { identity: string; name: string; me: boolean } | null;
  joined: boolean;
  /** Info: (20261209 - Luphia) 自己（任何裝置）已拒接 */
  declined?: boolean;
  /** Info: (20261209 - Luphia) 該不該對我響鈴：通話中、不是我發起、我還沒加入也沒拒接（DropHere 計算） */
  ringing?: boolean;
  declines?: { identity: string; name: string; reason: "declined" | "busy"; at: number }[];
  /** Info: (20261209 - Luphia) 響鈴截止時間（通話開始後 60 秒，DropHere 計算） */
  ringsUntil?: number | null;
  /** Info: (20261209 - Luphia) 接通時間（第二個人加入），還沒人接時為 null */
  answeredAt?: number | null;
  /** Info: (20261209 - Luphia) 還在響鈴、尚未回應的人數 */
  awaiting?: number;
} | null;

export type InboxRoom = {
  id: string;
  peer: Address;
  handle: string | null;
  latestSeq: number;
  lastRead: number;
  unread: number;
  lastMessage: { seq: number; nickname: string; text: string; sentAt: number; location: boolean } | null;
  call: InboxCall;
};

type Ctx = {
  /** Info: (20261208 - Luphia) null：尚未讀取；false：尚未啟用聊天 */
  linked: boolean | null;
  rooms: InboxRoom[];
  unread: number;
  refresh: () => void;
  markRead: (roomId: string, seq: number) => void;
  /** Info: (20261208 - Luphia) 目前開著的聊天室與是否已在通話中（不再對這間房顯示來電） */
  setActive: (roomId: string | null, inCall: boolean) => void;
  /** Info: (20261208 - Luphia) 使用者在來電畫面按下接聽：聊天頁開啟這間房並加入通話 */
  answer: { roomId: string; at: number } | null;
  clearAnswer: () => void;
  /** Info: (20261210 - Luphia) 系統通知（小鈴鐺）的未讀數 */
  notices: number;
  /** Info: (20261211 - Luphia) 聊天裡待回應的邀請、智能代理與區塊鏈智能代理的未讀數（計入「聊天」徽章） */
  agentUnread: number;
  refreshNotices: () => void;
};

const InboxCtx = createContext<Ctx>({
  linked: null,
  rooms: [],
  unread: 0,
  refresh: () => {},
  markRead: () => {},
  setActive: () => {},
  answer: null,
  clearAnswer: () => {},
  notices: 0,
  agentUnread: 0,
  refreshNotices: () => {},
});

export const useInbox = () => useContext(InboxCtx);

export const peerName = (r: { peer: string; handle: string | null }) => (r.handle ? `@${r.handle}` : short(r.peer));

/** Info: (20261209 - Luphia) 來電：以 DropHere 的 ringing 為準（已包含「我已在任何裝置拒接」）；舊版回應沒有 ringing 時自行判斷 */
const isIncoming = (c: InboxCall) => !!c?.active && (c.ringing !== undefined ? !!c.ringing : !c.joined && !c.startedBy?.me);

const sortRooms = (list: InboxRoom[]) =>
  [...list].sort((a, b) => Number(!!b.call?.active) - Number(!!a.call?.active) || (b.lastMessage?.sentAt ?? 0) - (a.lastMessage?.sentAt ?? 0));

type Summary = { linked: false } | { linked: true; rooms: InboxRoom[]; streamUrl: string };

export function InboxProvider({ children }: { children: ReactNode }) {
  const { wallet, session, trial } = useWallet();
  const router = useRouter();
  const path = usePathname();
  const enabled = !!wallet && !!session && !trial;
  const [linked, setLinked] = useState<boolean | null>(null);
  const [rooms, setRooms] = useState<Map<string, InboxRoom>>(new Map());
  const [active, setActiveState] = useState<{ roomId: string | null; inCall: boolean }>({ roomId: null, inCall: false });
  const [declined, setDeclined] = useState<Set<string>>(new Set());
  const [answer, setAnswer] = useState<{ roomId: string; at: number } | null>(null);
  const [generation, setGeneration] = useState(0);
  const roomsRef = useRef(rooms);
  useEffect(() => {
    roomsRef.current = rooms;
  }, [rooms]);

  const refresh = useCallback(() => setGeneration((g) => g + 1), []);

  // Info: (20261208 - Luphia) 摘要＋事件串流；斷線、streamToken 過期或回到前景時重新連線
  useEffect(() => {
    if (!enabled) return;
    let es: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    // Info: (20261208 - Luphia) DropHere 也會列出這個帳戶在 DropHere 網站上的其他房間：每個陌生房號只重新取得一次摘要，避免無限重抓
    const tried = new Set<string>();
    const refetchFor = (ids: string[]) => {
      const fresh = ids.filter((x) => x && !roomsRef.current.has(x) && !tried.has(x));
      if (!fresh.length) return;
      fresh.forEach((x) => tried.add(x));
      retry(500);
    };
    const retry = (ms: number) => {
      if (closed) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(connect, ms);
    };
    const replace = (list: InboxRoom[]) => {
      const next = new Map(list.map((r) => [r.id, r]));
      roomsRef.current = next;
      setRooms(next);
    };
    const patch = (id: string, fn: (r: InboxRoom) => InboxRoom) =>
      setRooms((cur) => {
        const r = cur.get(id);
        if (!r) return cur;
        const next = new Map(cur);
        next.set(id, fn(r));
        return next;
      });

    async function connect() {
      es?.close();
      es = null;
      let s: Summary;
      try {
        s = await api<Summary>("/api/inbox");
      } catch {
        return retry(15_000);
      }
      if (closed) return;
      setLinked(s.linked);
      if (!s.linked) return replace([]);
      replace(s.rooms);
      const source = new EventSource(s.streamUrl);
      es = source;
      source.onmessage = (ev) => {
        let e: Record<string, unknown> & { type: string; room?: unknown };
        try {
          e = JSON.parse(ev.data);
        } catch {
          return;
        }
        const id = typeof e.room === "string" ? e.room : "";
        if (e.type === "ready") {
          // Info: (20261208 - Luphia) 內容與摘要相同，但不含對方的地址與代稱：只更新已知的房間，有新房間時重新取得摘要
          const list = e.rooms as { room: string; latestSeq: number; lastRead: number; unread: number; lastMessage: InboxRoom["lastMessage"]; call: InboxCall }[];
          setRooms((cur) => {
            const next = new Map(cur);
            list.forEach((r) => {
              const old = next.get(r.room);
              if (old) next.set(r.room, { ...old, latestSeq: r.latestSeq, lastRead: r.lastRead, unread: r.unread, lastMessage: r.lastMessage, call: r.call });
            });
            return next;
          });
          refetchFor(list.map((r) => r.room));
        } else if (e.type === "message") {
          const m = e.message as { seq: number; nickname: string; text: string; sentAt: number; location?: unknown };
          patch(id, (r) => ({
            ...r,
            latestSeq: Number(e.latestSeq) || r.latestSeq,
            unread: Number(e.unread) || 0,
            lastMessage: { seq: m.seq, nickname: m.nickname, text: m.text, sentAt: m.sentAt, location: !!m.location },
          }));
          const r = roomsRef.current.get(id);
          if (r && Number(e.unread) > 0) notify(`${peerName(r)}`, preview(m.text, !!m.location), `msg-${id}`);
        } else if (e.type === "read") {
          patch(id, (r) => ({ ...r, lastRead: Number(e.lastRead) || r.lastRead, unread: Number(e.unread) || 0 }));
        } else if (e.type === "call-started" || e.type === "call-updated" || e.type === "call-declined") {
          // Info: (20261209 - Luphia) call-declined：自己在其他裝置拒接時 ringing 變成 false，所有裝置一起停止響鈴
          patch(id, (r) => ({ ...r, call: e.call as InboxCall }));
        } else if (e.type === "call-ended") {
          // Info: (20261209 - Luphia) 通話結束（發起人在接起前掛斷、響鈴逾時、最後一人離開）：所有裝置立即停止響鈴
          patch(id, (r) =>
            r.call && (!e.callId || !r.call.id || r.call.id === e.callId)
              ? { ...r, call: { ...r.call, active: false, ringing: false, participants: 0, joined: false, awaiting: 0 } }
              : r,
          );
        } else if (e.type === "revoked") {
          // Info: (20261208 - Luphia) 金鑰已撤銷或帳戶已刪除：不要重連，重新取得摘要（會回到「啟用聊天」）
          source.close();
          if (es === source) es = null;
          retry(1000);
        } else if (e.type === "room-added") {
          refetchFor([(e.room as { room?: string } | undefined)?.room ?? ""]);
        } else if (e.type === "room-removed") {
          const rid = typeof e.room === "string" ? e.room : "";
          setRooms((cur) => {
            if (!cur.has(rid)) return cur;
            const next = new Map(cur);
            next.delete(rid);
            return next;
          });
        }
      };
      source.onerror = () => {
        source.close();
        if (es === source) es = null;
        retry(3000);
      };
    }

    connect();
    const onVisible = () => {
      if (document.visibilityState === "visible" && (!es || es.readyState === EventSource.CLOSED)) retry(0);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      closed = true;
      es?.close();
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, generation]);

  const markRead = useCallback((roomId: string, seq: number) => {
    const r = roomsRef.current.get(roomId);
    if (r && seq <= r.lastRead && r.unread === 0) return;
    setRooms((cur) => {
      const x = cur.get(roomId);
      if (!x) return cur;
      const next = new Map(cur);
      next.set(roomId, { ...x, lastRead: Math.max(x.lastRead, seq), unread: 0 });
      return next;
    });
    api(`/api/rooms/${roomId}/read`, { seq }).catch(() => undefined);
  }, []);

  const setActive = useCallback((roomId: string | null, inCall: boolean) => setActiveState({ roomId, inCall }), []);

  // Info: (20261210 - Luphia) 系統通知（小鈴鐺）與聊天裡智能代理的未讀數：開啟時、回到前景時與每分鐘讀一次
  const [notices, setNotices] = useState(0);
  const [agentUnread, setAgentUnread] = useState(0);
  const [noticeGen, setNoticeGen] = useState(0);
  const refreshNotices = useCallback(() => setNoticeGen((n) => n + 1), []);
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    const load = () => {
      if (document.visibilityState !== "visible") return;
      api<{ unread: number }>("/api/notices?limit=0")
        .then((r) => !stop && setNotices(r.unread))
        .catch(() => undefined);
      Promise.all([
        api<{ unread: number }>("/api/agents/notices?threads=1").then((r) => r.unread, () => 0),
        api<{ conversations: { unread: number }[] }>("/api/borg/conversations").then((r) => r.conversations.reduce((n, c) => n + c.unread, 0), () => 0),
        api<{ pending: number }>("/api/chat/invites?count=1").then((r) => r.pending, () => 0),
      ]).then(([a, b, c]) => !stop && setAgentUnread(a + b + c));
    };
    load();
    const t = setInterval(load, 60_000);
    document.addEventListener("visibilitychange", load);
    return () => {
      stop = true;
      clearInterval(t);
      document.removeEventListener("visibilitychange", load);
    };
  }, [enabled, noticeGen]);
  const clearAnswer = useCallback(() => setAnswer(null), []);

  const list = useMemo(() => sortRooms([...rooms.values()]), [rooms]);
  const unread = useMemo(() => list.reduce((n, r) => n + r.unread, 0), [list]);

  // Info: (20261208 - Luphia) 來電：對方發起、我還沒加入、沒有拒絕過這通、我不在這間房的通話中
  const callKey = (r: InboxRoom) => `${r.id}:${r.call?.id ?? r.call?.startedAt ?? 0}`;
  const incoming = enabled ? list.find((r) => isIncoming(r.call) && !declined.has(callKey(r)) && !(active.roomId === r.id && active.inCall)) : undefined;

  useRinging(incoming ? `${incoming.id}:${incoming.call?.startedAt}` : null, incoming ? peerName(incoming) : "");

  // Info: (20261208 - Luphia) 分頁標題顯示未讀數
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\+?\) /, "");
    document.title = enabled && unread > 0 ? `(${unread > 99 ? "99+" : unread}) ${base}` : base;
  }, [unread, enabled, path]);

  const ctx = useMemo<Ctx>(
    () => ({ linked, rooms: list, unread, refresh, markRead, setActive, answer, clearAnswer, notices: enabled ? notices : 0, agentUnread: enabled ? agentUnread : 0, refreshNotices }),
    [linked, list, unread, refresh, markRead, setActive, answer, clearAnswer, enabled, notices, agentUnread, refreshNotices],
  );

  return (
    <InboxCtx.Provider value={ctx}>
      {children}
      {incoming && (
        <IncomingCall
          peer={{ name: peerName(incoming), address: incoming.peer }}
          onDecline={() => {
            setDeclined((d) => new Set(d).add(callKey(incoming)));
            // Info: (20261209 - Luphia) DropHere 拒接：撥出方收到 call-declined 並結束撥號，我的其他裝置也停止響鈴
            api(`/api/rooms/${incoming.id}/call/decline`, { callId: incoming.call?.id ?? undefined, reason: "declined" }).catch(() => undefined);
          }}
          onAccept={() => {
            setDeclined((d) => new Set(d).add(callKey(incoming)));
            setAnswer({ roomId: incoming.id, at: Date.now() });
            if (path !== "/chat") router.push("/chat");
          }}
        />
      )}
    </InboxCtx.Provider>
  );
}

// Info: (20261209 - Luphia) 訊息格式（存在 DropHere，DropHere 網站也看得懂）；CAFECA 畫面不顯示其中的符號
const FILE_MSG = /^📎 files\/\d+-[0-9a-f]{8}\/(.+)$/;
const CALL_MSG = /^📞 (未接來電|已取消通話|拒接來電|忙線中|通話時長 [\d:]+)$/;
/** Info: (20261209 - Luphia) 最後一則訊息的種類（清單以 SVG 圖示顯示，不用 emoji） */
export function previewKind(text: string, location: boolean): "location" | "file" | "call" | "text" {
  if (location) return "location";
  if (FILE_MSG.test(text)) return "file";
  if (CALL_MSG.test(text)) return "call";
  return "text";
}

/** Info: (20261209 - Luphia) 最後一則訊息的文字（清單與系統通知共用；訊息格式中的符號不顯示） */
export function preview(text: string, location: boolean) {
  if (location) return "分享了位置";
  if (CALL_MSG.test(text)) {
    if (text.includes("通話時長")) return text.slice(2);
    return /未接來電|已取消通話/.test(text) ? "未接來電" : "通話未接通";
  }
  const f = FILE_MSG.exec(text);
  return f ? f[1] : text;
}

/** Info: (20261208 - Luphia) 分頁在背景時以系統通知提醒（使用者允許通知時） */
function notify(title: string, body: string, tag: string): Notification | null {
  if (typeof Notification === "undefined" || Notification.permission !== "granted" || document.visibilityState === "visible") return null;
  try {
    const n = new Notification(title, { body, tag, icon: "/icon.svg" });
    n.onclick = () => {
      window.focus();
      n.close();
    };
    return n;
  } catch {
    // Info: (20261208 - Luphia) 部分瀏覽器只允許在 service worker 中建立通知
    return null;
  }
}

// Info: (20261208 - Luphia) ───────────────────────── 鈴聲 ─────────────────────────

/** Info: (20261208 - Luphia) 瀏覽器要求使用者先與頁面互動才能播放聲音：第一次點擊時建立 AudioContext */
let audioCtx: AudioContext | null = null;
if (typeof window !== "undefined") {
  const unlock = () => {
    try {
      audioCtx ??= new AudioContext();
      audioCtx.resume().catch(() => undefined);
    } catch {
      // Info: (20261208 - Luphia) 不支援 Web Audio
    }
    window.removeEventListener("pointerdown", unlock);
    window.removeEventListener("keydown", unlock);
  };
  window.addEventListener("pointerdown", unlock);
  window.addEventListener("keydown", unlock);
}

/** Info: (20261209 - Luphia) 來電時響鈴（鯨歌「迴聲」，lib/ringtone.ts）、震動（Android）與系統通知（分頁在背景時） */
function useRinging(key: string | null, name: string) {
  useEffect(() => {
    if (!key) return;
    const n = notify(`${name} 來電`, "點此回到 CAFECA 接聽", `call-${key}`);
    const ring = () => {
      navigator.vibrate?.([400, 200, 400]);
      const ctx = audioCtx;
      if (ctx && ctx.state === "running") playWhaleRing(ctx);
    };
    ring();
    const t = setInterval(ring, 2500);
    return () => {
      clearInterval(t);
      navigator.vibrate?.(0);
      // Info: (20261209 - Luphia) 停止響鈴（接聽、拒接、對方掛斷、逾時）時一併收起系統通知
      n?.close();
    };
  }, [key, name]);
}
