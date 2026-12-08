"use client";

import { useEffect, useRef, useState } from "react";
import type { LocalParticipant, Participant, RemoteParticipant, Room, Track } from "livekit-client";
import { cx, Spinner, errMsg, useToast } from "./ui";

type Tile = { id: string; name: string; local: boolean; video: Track | null; screen: Track | null; muted: boolean; speaking: boolean };

/**
 * 視訊通話（DropHere 自架的 LiveKit SFU）：取得入場憑證後以 livekit-client 連線，
 * 發布相機與麥克風；兩人時對方滿版、自己子母畫面，多人時以格狀排列。
 */
export function CallView({
  getToken,
  nameOf,
  onClose,
}: {
  getToken: () => Promise<{ url: string; token: string }>;
  /** 以 identity（房內代號）或 LiveKit 的 name 決定顯示名稱 */
  nameOf: (identity: string, fallback: string) => string;
  onClose: () => void;
}) {
  const toast = useToast();
  const roomRef = useRef<Room | null>(null);
  const [tiles, setTiles] = useState<Tile[]>([]);
  const [state, setState] = useState<"connecting" | "connected" | "error">("connecting");
  const [mic, setMic] = useState(true);
  const [cam, setCam] = useState(true);
  const [sharing, setSharing] = useState(false);
  const [needAudio, setNeedAudio] = useState(false);
  const audioEls = useRef<Map<string, HTMLMediaElement>>(new Map());
  const nameRef = useRef(nameOf);
  const closeRef = useRef(onClose);
  useEffect(() => {
    nameRef.current = nameOf;
    closeRef.current = onClose;
  }, [nameOf, onClose]);

  useEffect(() => {
    let cancelled = false;
    let room: Room | null = null;
    const audios = audioEls.current;
    (async () => {
      try {
        const lk = await import("livekit-client");
        const { url, token } = await getToken();
        if (cancelled) return;
        room = new lk.Room({ adaptiveStream: true, dynacast: true });
        roomRef.current = room;

        const tileOf = (p: Participant, local: boolean): Tile => {
          const pub = (src: Track.Source) => p.getTrackPublication(src);
          const cameraPub = pub(lk.Track.Source.Camera);
          const screenPub = pub(lk.Track.Source.ScreenShare);
          return {
            id: p.identity,
            name: local ? "你" : nameRef.current(p.identity, p.name || "對方"),
            local,
            video: cameraPub && !cameraPub.isMuted ? (cameraPub.track ?? null) : null,
            screen: screenPub?.track ?? null,
            muted: !(pub(lk.Track.Source.Microphone)?.isMuted === false),
            speaking: p.isSpeaking,
          };
        };
        const refresh = () => {
          if (!room) return;
          const remotes = [...room.remoteParticipants.values()].map((p: RemoteParticipant) => tileOf(p, false));
          setTiles([...remotes, tileOf(room.localParticipant as LocalParticipant, true)]);
        };

        room
          .on(lk.RoomEvent.TrackSubscribed, (track) => {
            if (track.kind === lk.Track.Kind.Audio) {
              const el = track.attach();
              el.style.display = "none";
              document.body.appendChild(el);
              audios.set(track.sid ?? String(Math.random()), el);
            }
            refresh();
          })
          .on(lk.RoomEvent.TrackUnsubscribed, (track) => {
            track.detach().forEach((el) => el.remove());
            if (track.sid) audios.delete(track.sid);
            refresh();
          })
          .on(lk.RoomEvent.ParticipantConnected, refresh)
          .on(lk.RoomEvent.ParticipantDisconnected, refresh)
          .on(lk.RoomEvent.TrackMuted, refresh)
          .on(lk.RoomEvent.TrackUnmuted, refresh)
          .on(lk.RoomEvent.LocalTrackPublished, refresh)
          .on(lk.RoomEvent.LocalTrackUnpublished, refresh)
          .on(lk.RoomEvent.ActiveSpeakersChanged, refresh)
          .on(lk.RoomEvent.AudioPlaybackStatusChanged, () => setNeedAudio(!room?.canPlaybackAudio))
          .on(lk.RoomEvent.Disconnected, () => {
            if (!cancelled) closeRef.current();
          });

        await room.connect(url, token);
        if (cancelled) return room.disconnect();
        setState("connected");
        await room.localParticipant.setMicrophoneEnabled(true).catch(() => {
          setMic(false);
          toast("無法使用麥克風，請在瀏覽器設定中允許", "danger");
        });
        await room.localParticipant.setCameraEnabled(true).catch(() => {
          setCam(false);
          toast("無法使用相機，請在瀏覽器設定中允許", "danger");
        });
        setNeedAudio(!room.canPlaybackAudio);
        refresh();
      } catch (e) {
        if (cancelled) return;
        setState("error");
        toast(errMsg(e), "danger");
        closeRef.current();
      }
    })();
    return () => {
      cancelled = true;
      room?.disconnect();
      audios.forEach((el) => el.remove());
      audios.clear();
      roomRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  const remotes = tiles.filter((t) => !t.local);
  const local = tiles.find((t) => t.local);
  const solo = remotes.length <= 1;
  const canShare = typeof navigator !== "undefined" && !!navigator.mediaDevices && "getDisplayMedia" in navigator.mediaDevices;

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black text-white" data-testid="call-view">
      <div className="relative flex-1 overflow-hidden">
        {state === "connecting" && (
          <div className="absolute inset-0 grid place-items-center text-sm text-white/70">
            <span className="flex items-center gap-2"><Spinner className="size-4" /> 連線中…</span>
          </div>
        )}
        {state === "connected" && remotes.length === 0 && (
          <div className="absolute inset-x-0 top-1/3 text-center text-sm text-white/70">等待對方加入通話…</div>
        )}
        {solo ? (
          <>
            {remotes[0] && <VideoTile tile={remotes[0]} className="absolute inset-0" fit="contain" />}
            {local && (
              <VideoTile
                tile={local}
                className={cx(
                  "absolute right-3 top-[max(env(safe-area-inset-top),12px)] aspect-[3/4] w-28 overflow-hidden rounded-2xl border border-white/20 shadow-xl",
                  remotes.length === 0 && "inset-0 m-auto aspect-auto size-full w-full rounded-none border-0",
                )}
                mirror
              />
            )}
          </>
        ) : (
          <div className={cx("grid size-full gap-1 p-1", tiles.length <= 4 ? "grid-cols-2" : "grid-cols-3")}>
            {tiles.map((t) => (
              <VideoTile key={t.id} tile={t} className="overflow-hidden rounded-xl" mirror={t.local} />
            ))}
          </div>
        )}
        {needAudio && (
          <button className="absolute inset-x-0 bottom-4 mx-auto w-fit rounded-full bg-white/90 px-4 py-2 text-sm text-black" onClick={() => roomRef.current?.startAudio()}>
            點此開啟聲音
          </button>
        )}
      </div>

      <div className="flex items-center justify-center gap-4 bg-black/80 px-4 pb-[max(env(safe-area-inset-bottom),16px)] pt-4">
        <CallButton label={mic ? "關閉麥克風" : "開啟麥克風"} active={mic} onClick={() => toggle("mic")}>
          {mic ? <path d="M12 3a3 3 0 00-3 3v6a3 3 0 006 0V6a3 3 0 00-3-3zM5 11a7 7 0 0014 0M12 18v3" /> : <path d="M3 3l18 18M9 9v3a3 3 0 005.1 2.1M15 9.5V6a3 3 0 00-5.8-1M5 11a7 7 0 0011.5 5.4M19 11a7 7 0 01-.7 3M12 18v3" />}
        </CallButton>
        <CallButton label={cam ? "關閉相機" : "開啟相機"} active={cam} onClick={() => toggle("cam")}>
          {cam ? <path d="M3 7h12v10H3zM15 10l6-3v10l-6-3" /> : <path d="M3 3l18 18M15 11V7H8M3 7v10h12v-2M15 10l6-3v10l-4-2" />}
        </CallButton>
        {canShare && (
          <CallButton label={sharing ? "停止分享畫面" : "分享畫面"} active={!sharing} onClick={() => toggle("screen")}>
            <path d="M3 4h18v12H3zM8 20h8M12 16v4M9 10l3-3 3 3M12 7v6" />
          </CallButton>
        )}
        <button
          onClick={() => {
            roomRef.current?.disconnect();
            onClose();
          }}
          aria-label="結束通話"
          className="grid size-14 place-items-center rounded-full bg-red-600 active:scale-95"
          data-testid="call-hangup"
        >
          <svg viewBox="0 0 24 24" className="size-6 rotate-[135deg]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2" />
          </svg>
        </button>
      </div>
    </div>
  );
}

function CallButton({ children, label, active, onClick }: { children: React.ReactNode; label: string; active: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} aria-label={label} title={label} className={cx("grid size-12 place-items-center rounded-full active:scale-95", active ? "bg-white/15" : "bg-white text-black")}>
      <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {children}
      </svg>
    </button>
  );
}

function VideoTile({ tile, className, mirror, fit = "cover" }: { tile: Tile; className?: string; mirror?: boolean; fit?: "cover" | "contain" }) {
  const ref = useRef<HTMLVideoElement>(null);
  const track = tile.screen ?? tile.video;
  useEffect(() => {
    const el = ref.current;
    if (!el || !track) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);
  return (
    <div className={cx("relative bg-neutral-900", tile.speaking && "ring-2 ring-emerald-400", className)}>
      {track ? (
        <video ref={ref} autoPlay playsInline muted={tile.local} className={cx("size-full", fit === "contain" ? "object-contain" : "object-cover", mirror && !tile.screen && "-scale-x-100")} />
      ) : (
        <div className="grid size-full place-items-center">
          <div className="grid size-16 place-items-center rounded-full bg-white/10 text-2xl font-semibold">{tile.name.replace(/^@/, "").slice(0, 1).toUpperCase()}</div>
        </div>
      )}
      <div className="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-full bg-black/50 px-2 py-0.5 text-[11px]">
        {tile.muted && <span aria-label="已靜音">🔇</span>}
        {tile.name}
      </div>
    </div>
  );
}
