"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Participant, Room, Track } from "livekit-client";
import { cx, Spinner, errMsg, useToast } from "./ui";
import type { InboxCall } from "./inbox-provider";

export type CallPeer = { name: string; address: string };
export type CallOutcome = "cancelled" | "unanswered" | "declined" | "completed" | "failed";

/** Info: (20261209 - Luphia) 通話時長：3:05、1:02:09 */
export function fmtDuration(s: number) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

type Media = { video: Track | null; muted: boolean; speaking: boolean };
type Phase = "connecting" | "ringing" | "connected";

/** Info: (20261208 - Luphia) 撥出後等待對方接聽的時間 */
/** Info: (20261209 - Luphia) 響鈴保險時間：DropHere 響鈴 60 秒（ringsUntil），事件遺失時最晚 75 秒結束 */
const RING_FALLBACK_MS = 75_000;

/**
 * Info: (20261208 - Luphia)
 * 通話（DropHere 自架的 LiveKit SFU）。
 * - 撥出：連線後顯示「撥號中」，等對方加入才進入通話畫面；逾時未接聽自動掛斷
 * - 一開始只開麥克風，畫面只顯示對方身分；任一方開啟相機或分享畫面時才切換為影像
 * - 一對一通話：對方離開即結束
 */
export function CallView({
  getToken,
  peer,
  outgoing,
  serverCall,
  onLeave,
  onFinished,
  onClose,
}: {
  getToken: () => Promise<{ url: string; token: string }>;
  peer: CallPeer;
  /** Info: (20261208 - Luphia) true：我撥出（等待對方接聽）；false：我接聽對方的來電 */
  outgoing: boolean;
  /** Info: (20261209 - Luphia) DropHere 收件匣中這間房目前的通話（ringing、ringsUntil、awaiting、declines）；撥出方依此判斷拒接與響鈴逾時 */
  serverCall?: InboxCall;
  /** Info: (20261209 - Luphia) 離開通話（DropHere call/leave）：對方所有裝置立即停止響鈴；結束、掛斷與關閉頁面時都會呼叫 */
  onLeave?: (keepalive?: boolean) => void;
  /**
   * Info: (20261209 - Luphia)
   * 通話結束時回報一次結果（聊天室依此留下紀錄）：
   * cancelled＝響鈴中自己掛斷；unanswered＝響鈴逾時；declined＝對方拒接；completed＝接通後結束（seconds＝通話時長）；failed＝連線失敗
   */
  onFinished?: (r: { outcome: CallOutcome; seconds: number }) => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const roomRef = useRef<Room | null>(null);
  const [phase, setPhase] = useState<Phase>("connecting");
  const [remote, setRemote] = useState<Media | null>(null);
  const [local, setLocal] = useState<Media | null>(null);
  const [mic, setMic] = useState(true);
  const [cam, setCam] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [needAudio, setNeedAudio] = useState(false);
  const [since, setSince] = useState<number | null>(null);
  const closeRef = useRef(onClose);
  /** Info: (20261209 - Luphia) 響鈴中才有作用的結束（對方拒接時用） */
  const endRef = useRef<(message: string) => void>(() => {});
  /** Info: (20261209 - Luphia) 撥號中（已響鈴、尚未接通） */
  const ringingRef = useRef(false);
  /** Info: (20261209 - Luphia) 接通的時間（計算通話時長） */
  const answeredAtRef = useRef<number | null>(null);
  const finishedRef = useRef(false);
  const leaveRef = useRef(onLeave);
  useEffect(() => {
    leaveRef.current = onLeave;
  }, [onLeave]);
  const finishedCb = useRef(onFinished);
  useEffect(() => {
    finishedCb.current = onFinished;
  }, [onFinished]);
  /** Info: (20261209 - Luphia) 回報結果（只回報一次），回傳通話秒數 */
  const finish = (outcome: CallOutcome) => {
    const seconds = answeredAtRef.current ? Math.max(0, Math.round((Date.now() - answeredAtRef.current) / 1000)) : 0;
    if (finishedRef.current) return seconds;
    finishedRef.current = true;
    ringingRef.current = false;
    finishedCb.current?.({ outcome, seconds });
    return seconds;
  };
  const toastRef = useRef(toast);
  useEffect(() => {
    closeRef.current = onClose;
    toastRef.current = toast;
  }, [onClose, toast]);

  useEffect(() => {
    let cancelled = false;
    let room: Room | null = null;
    let ring: ReturnType<typeof setTimeout> | null = null;
    let answered = false;
    const audios = new Set<HTMLMediaElement>();
    const end = (message?: string) => {
      if (cancelled) return;
      cancelled = true;
      leaveRef.current?.();
      if (message) toastRef.current(message);
      room?.disconnect();
      closeRef.current();
    };
    endRef.current = (message) => {
      if (!answered) end(message);
    };

    (async () => {
      try {
        const lk = await import("livekit-client");
        const { url, token } = await getToken();
        if (cancelled) return;
        room = new lk.Room({ adaptiveStream: true, dynacast: true });
        roomRef.current = room;

        const mediaOf = (p: Participant): Media => {
          const screen = p.getTrackPublication(lk.Track.Source.ScreenShare);
          const camera = p.getTrackPublication(lk.Track.Source.Camera);
          const pick = (pub: typeof screen) => (pub && !pub.isMuted && pub.track ? pub.track : null);
          return {
            video: pick(screen) ?? pick(camera),
            muted: p.getTrackPublication(lk.Track.Source.Microphone)?.isMuted !== false,
            speaking: p.isSpeaking,
          };
        };
        const refresh = () => {
          if (!room || cancelled) return;
          const others = [...room.remoteParticipants.values()];
          setLocal(mediaOf(room.localParticipant));
          setRemote(others[0] ? mediaOf(others[0]) : null);
          if (others.length && !answered) {
            answered = true;
            ringingRef.current = false;
            answeredAtRef.current = Date.now();
            if (ring) clearTimeout(ring);
            setPhase("connected");
            setSince(answeredAtRef.current);
          } else if (!others.length && answered) {
            end(`通話已結束（${fmtDuration(finish("completed"))}）`);
          }
        };

        room
          .on(lk.RoomEvent.TrackSubscribed, (track) => {
            if (track.kind === lk.Track.Kind.Audio) {
              const el = track.attach();
              el.style.display = "none";
              document.body.appendChild(el);
              audios.add(el);
            }
            refresh();
          })
          .on(lk.RoomEvent.TrackUnsubscribed, (track) => {
            track.detach().forEach((el) => {
              el.remove();
              audios.delete(el);
            });
            refresh();
          })
          .on(lk.RoomEvent.ParticipantConnected, refresh)
          .on(lk.RoomEvent.ParticipantDisconnected, refresh)
          .on(lk.RoomEvent.TrackMuted, refresh)
          .on(lk.RoomEvent.TrackUnmuted, refresh)
          .on(lk.RoomEvent.TrackPublished, refresh)
          .on(lk.RoomEvent.TrackUnpublished, refresh)
          .on(lk.RoomEvent.LocalTrackPublished, refresh)
          .on(lk.RoomEvent.LocalTrackUnpublished, refresh)
          .on(lk.RoomEvent.ActiveSpeakersChanged, refresh)
          .on(lk.RoomEvent.AudioPlaybackStatusChanged, () => setNeedAudio(!room?.canPlaybackAudio))
          .on(lk.RoomEvent.Disconnected, () => {
            // Info: (20261209 - Luphia) 連線中斷：已接通就記下時長，響鈴中則視為取消
            if (answeredAtRef.current) end(`通話已結束（${fmtDuration(finish("completed"))}）`);
            else {
              if (ringingRef.current) finish("cancelled");
              end();
            }
          });

        await room.connect(url, token);
        if (cancelled) return room.disconnect();
        // Info: (20261208 - Luphia) 一開始只開麥克風
        await room.localParticipant.setMicrophoneEnabled(true).catch(() => {
          setMic(false);
          toastRef.current("無法使用麥克風，請在瀏覽器設定中允許", "danger");
        });
        setNeedAudio(!room.canPlaybackAudio);
        if (room.remoteParticipants.size === 0) {
          if (outgoing) {
            setPhase("ringing");
            ringingRef.current = true;
            // Info: (20261209 - Luphia) 響鈴時間以 DropHere 為準（ringsUntil，見下方）；這裡只是事件遺失時的保險
            ring = setTimeout(() => {
              finish("unanswered");
              end("對方未接聽，已取消通話");
            }, RING_FALLBACK_MS);
          } else {
            return end("對方已掛斷");
          }
        }
        refresh();
      } catch (e) {
        if (!cancelled) {
          finish("failed");
          end(errMsg(e));
        }
      }
    })();

    return () => {
      cancelled = true;
      if (ring) clearTimeout(ring);
      room?.disconnect();
      audios.forEach((el) => el.remove());
      roomRef.current = null;
    };
    // Deprecated: (20261220 - Luphia) remove eslint-disable
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Info: (20261209 - Luphia)
   * 撥出方：依 DropHere 的通話狀態結束響鈴（CAFECA.md「拒接來電」）
   * - 有人拒接且沒有其他人還在響鈴（awaiting 為 0）→ 顯示拒接原因並掛斷
   * - 響鈴時間到（ringsUntil）仍沒人接 → 顯示未接聽並掛斷
   */
  const [, setTick] = useState(0);
  useEffect(() => {
    const c = serverCall;
    if (!outgoing || !c?.active || !c.startedBy?.me || answeredAtRef.current || !ringingRef.current) return;
    const waiting = c.awaiting ?? 0;
    const lastDecline = c.declines?.at(-1);
    if (lastDecline && waiting === 0) {
      finish("declined");
      endRef.current(lastDecline.reason === "busy" ? `${lastDecline.name} 忙線中` : `${lastDecline.name} 拒絕了通話`);
      return;
    }
    if (c.ringsUntil) {
      const left = c.ringsUntil - Date.now();
      if (left <= 2000 && waiting === 0) {
        finish("unanswered");
        endRef.current("對方未接聽，已取消通話");
        return;
      }
      // Info: (20261209 - Luphia) 到時間再檢查一次（伺服器也會推送 call-updated）
      const t = setTimeout(() => setTick((n) => n + 1), Math.max(0, left) + 2500);
      return () => clearTimeout(t);
    }
  }, [serverCall, outgoing]);

  // Info: (20261209 - Luphia) 關閉或離開頁面時也離開通話，對方才不會一直響鈴
  useEffect(() => {
    const onHide = () => leaveRef.current?.(true);
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      leaveRef.current?.(true);
    };
  }, []);

  const toggle = async (kind: "mic" | "cam" | "screen") => {
    const lp = roomRef.current?.localParticipant;
    if (!lp) return;
    try {
      if (kind === "mic") {
        await lp.setMicrophoneEnabled(!mic);
        setMic(!mic);
      } else if (kind === "cam") {
        await lp.setCameraEnabled(!cam);
        setCam(!cam);
      } else {
        await lp.setScreenShareEnabled(!sharing, { audio: true });
        setSharing(!sharing);
      }
    } catch (e) {
      toast(errMsg(e), "danger");
    }
  };

  const hangUp = () => {
    if (answeredAtRef.current) toast(`通話已結束（${fmtDuration(finish("completed"))}）`);
    else if (ringingRef.current) finish("cancelled");
    onLeave?.();
    roomRef.current?.disconnect();
    onClose();
  };

  const canShare = typeof navigator !== "undefined" && !!navigator.mediaDevices && "getDisplayMedia" in navigator.mediaDevices;
  const remoteVideo = phase === "connected" ? (remote?.video ?? null) : null;
  const localVideo = local?.video ?? null;
  const status = phase === "connecting" ? "連線中…" : phase === "ringing" ? "撥號中…" : <Elapsed since={since} />;

  return (
    <div className="fixed inset-0 z-[60] flex flex-col overflow-hidden bg-[#0d0a18] text-white" data-testid="call-view" data-phase={phase}>
      {/* Info: (20261208 - Luphia) 影像：對方開啟相機或分享畫面時滿版 */}
      {remoteVideo ? (
        <VideoBox track={remoteVideo} className="absolute inset-0" fit="contain" />
      ) : (
        <div aria-hidden className="absolute inset-0 bg-[radial-gradient(70%_45%_at_50%_30%,rgba(239,93,168,0.35),transparent_70%)]" />
      )}

      <div className="relative flex min-h-0 flex-1 flex-col pt-[max(env(safe-area-inset-top),16px)]">
        {remoteVideo ? (
          <div className="mx-auto mt-2 flex items-center gap-2 rounded-full bg-black/50 px-3 py-1 text-sm backdrop-blur">
            {remote?.muted && <MicOffMark />}
            <span className="font-medium">{peer.name}</span>
            <span className="text-white/70">{status}</span>
          </div>
        ) : (
          <div className="mt-[12vh] flex flex-col items-center gap-3 px-6 text-center">
            <div className="relative">
              {phase === "ringing" && <span className="absolute inset-0 animate-ping rounded-full bg-white/15" />}
              <PeerAvatar peer={peer} className={cx("relative size-28 text-4xl", phase === "connected" && remote?.speaking && "ring-4 ring-emerald-400/80")} />
            </div>
            <div className="max-w-full truncate text-2xl font-semibold" data-testid="call-peer">{peer.name}</div>
            <div className="flex items-center gap-1.5 text-sm text-white/70">
              {phase === "connecting" && <Spinner className="size-3.5" />}
              {status}
              {phase === "connected" && remote?.muted && <MicOffMark />}
            </div>
          </div>
        )}

        {localVideo && (
          <VideoBox
            track={localVideo}
            mirror={!sharing}
            className="absolute right-3 top-[max(env(safe-area-inset-top),16px)] aspect-[3/4] w-28 overflow-hidden rounded-2xl border border-white/20 shadow-xl"
          />
        )}

        {needAudio && (
          <button className="absolute inset-x-0 bottom-4 mx-auto w-fit rounded-full bg-white/90 px-4 py-2 text-sm text-black" onClick={() => roomRef.current?.startAudio()}>
            點此開啟聲音
          </button>
        )}
      </div>

      <div className="relative flex items-center justify-center gap-4 px-4 pb-[max(env(safe-area-inset-bottom),24px)] pt-4">
        <CallButton label={mic ? "關閉麥克風" : "開啟麥克風"} on={mic} onClick={() => toggle("mic")} disabled={phase === "connecting"}>
          {mic ? <path d="M12 3a3 3 0 00-3 3v6a3 3 0 006 0V6a3 3 0 00-3-3zM5 11a7 7 0 0014 0M12 18v3" /> : <path d="M3 3l18 18M9 9v3a3 3 0 005.1 2.1M15 9.5V6a3 3 0 00-5.8-1M5 11a7 7 0 0011.5 5.4M19 11a7 7 0 01-.7 3M12 18v3" />}
        </CallButton>
        <CallButton label={cam ? "關閉相機" : "開啟相機"} on={cam} onClick={() => toggle("cam")} disabled={phase === "connecting"}>
          {cam ? <path d="M3 7h12v10H3zM15 10l6-3v10l-6-3" /> : <path d="M3 3l18 18M15 11V7H8M3 7v10h12v-2M15 10l6-3v10l-4-2" />}
        </CallButton>
        {canShare && (
          <CallButton label={sharing ? "停止分享畫面" : "分享畫面"} on={sharing} onClick={() => toggle("screen")} disabled={phase !== "connected"}>
            <path d="M3 4h18v12H3zM8 20h8M12 16v4M9 10l3-3 3 3M12 7v6" />
          </CallButton>
        )}
        <button onClick={hangUp} aria-label="結束通話" className="grid size-14 place-items-center rounded-full bg-red-600 active:scale-95" data-testid="call-hangup">
          <PhoneIcon className="size-6 rotate-[135deg]" />
        </button>
      </div>
    </div>
  );
}

/** Info: (20261208 - Luphia) 來電：接聽或拒絕（拒絕只關閉提示，不影響對方） */
export function IncomingCall({ peer, onAccept, onDecline }: { peer: CallPeer; onAccept: () => void; onDecline: () => void }) {
  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-[#0d0a18] text-white" role="dialog" aria-label={`${peer.name} 來電`} data-testid="incoming-call">
      <div aria-hidden className="absolute inset-0 bg-[radial-gradient(70%_45%_at_50%_30%,rgba(239,93,168,0.35),transparent_70%)]" />
      <div className="relative mt-[calc(max(env(safe-area-inset-top),16px)+12vh)] flex flex-1 flex-col items-center gap-3 px-6 text-center">
        <div className="relative">
          <span className="absolute inset-0 animate-ping rounded-full bg-white/15" />
          <PeerAvatar peer={peer} className="relative size-28 text-4xl" />
        </div>
        <div className="max-w-full truncate text-2xl font-semibold">{peer.name}</div>
        <div className="text-sm text-white/70">邀請你通話…</div>
      </div>
      <div className="relative flex justify-center gap-20 pb-[max(env(safe-area-inset-bottom),32px)] pt-4">
        <div className="flex flex-col items-center gap-2 text-xs text-white/80">
          <button onClick={onDecline} aria-label="拒絕" className="grid size-16 place-items-center rounded-full bg-red-600 active:scale-95" data-testid="call-decline">
            <PhoneIcon className="size-7 rotate-[135deg]" />
          </button>
          拒絕
        </div>
        <div className="flex flex-col items-center gap-2 text-xs text-white/80">
          <button onClick={onAccept} aria-label="接聽" className="grid size-16 place-items-center rounded-full bg-emerald-500 active:scale-95" data-testid="call-accept">
            <PhoneIcon className="size-7" />
          </button>
          接聽
        </div>
      </div>
    </div>
  );
}

export function PhoneIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2" />
    </svg>
  );
}

function PeerAvatar({ peer, className }: { peer: CallPeer; className?: string }) {
  const hue = parseInt(peer.address.slice(2, 6), 16) % 360;
  return (
    <div className={cx("grid place-items-center rounded-full font-semibold text-white", className)} style={{ background: `hsl(${hue} 55% 55%)` }}>
      {peer.name.replace(/^@/, "").replace(/^0x/i, "").slice(0, 1).toUpperCase()}
    </div>
  );
}

function MicOffMark() {
  return (
    <svg viewBox="0 0 24 24" className="size-4 text-white/80" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-label="已靜音">
      <path d="M3 3l18 18M9 9v3a3 3 0 005.1 2.1M15 9.5V6a3 3 0 00-5.8-1M5 11a7 7 0 0011.5 5.4M12 18v3" />
    </svg>
  );
}

function Elapsed({ since }: { since: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = since ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
  return <span className="tabular-nums">{`${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`}</span>;
}

function CallButton({ children, label, on, onClick, disabled }: { children: ReactNode; label: string; on: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={on}
      title={label}
      className={cx("grid size-12 place-items-center rounded-full transition active:scale-95 disabled:opacity-40", on ? "bg-white text-black" : "bg-white/15 text-white")}
    >
      <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {children}
      </svg>
    </button>
  );
}

/** Info: (20261208 - Luphia) 位置由 className 決定（absolute／relative），避免與預設的 relative 衝突 */
function VideoBox({ track, className, mirror, fit = "cover" }: { track: Track; className?: string; mirror?: boolean; fit?: "cover" | "contain" }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);
  return (
    <div className={cx("bg-black", className)}>
      <video ref={ref} autoPlay playsInline muted className={cx("size-full", fit === "contain" ? "object-contain" : "object-cover", mirror && "-scale-x-100")} />
    </div>
  );
}
