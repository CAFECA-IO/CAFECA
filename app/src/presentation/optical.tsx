import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import QRCode from "qrcode";
import { CafecaMark } from "../components/cafeca-logo";
import { collect, frames } from "./frames";
import { Action, message } from "./ui";
import { ensure } from "./profile";

export function OpticalCode({ value, label }: { value: string; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pieces, setPieces] = useState<string[]>([]);
  const [index, setIndex] = useState(0);
  const [pause, setPause] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [error, setError] = useState(false);
  useEffect(() => {
    let open = true;
    frames(value).then(parts => { if (open) { setIndex(0); setPieces(parts); } })
      .catch(() => { if (open) setError(true); });
    return () => { open = false; };
  }, [value]);
  useEffect(() => {
    if (!canvas.current || !pieces[index]) return;
    void QRCode.toCanvas(canvas.current, pieces[index], {
      // Info: (20261229 - Luphia) 版本 14-M 可容納 362 位元組。分幀含標頭最多 358，末張也沿用相同格數。
      version: pieces.length > 1 ? 14 : undefined,
      errorCorrectionLevel: "M", margin: 4, scale: 9, color: { dark: "#171221", light: "#ffffff" },
    }).catch(() => setError(true));
    if (pause || pieces.length < 2) return;
    const t = window.setTimeout(() => setIndex((index + 1) % pieces.length), 620);
    return () => window.clearTimeout(t);
  }, [pieces, index, pause]);
  if (error) return <p className="warning" role="alert">無法顯示完整 QR，請改用檔案或重新開始。</p>;
  return <div className="optical">
    <canvas ref={canvas} aria-label={label} role="img" />
    {pieces.length > 1 && <div className="sequence">
      <span>{pause ? "手動" : "輪播"} {index + 1} / {pieces.length}</span>
      <button type="button" onClick={() => setPause(!pause)}>{pause ? "自動播放" : "暫停"}</button>
      {pause && <button type="button" onClick={() => setIndex((index + 1) % pieces.length)}>下一張</button>}
    </div>}
  </div>;
}

function readCode(source: CanvasImageSource, width: number, height: number) {
  const ratio = Math.min(1, 1100 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ensure(ctx && width > 0 && height > 0);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const result = jsQR(image.data, image.width, image.height, { inversionAttempts: "dontInvert" });
  image.data.fill(0);
  canvas.width = 0;
  return result?.data;
}

// Info: (20261229 - Luphia) 相機只在按下掃描後開啟。離開、切到背景或收到完整訊息即停止，影像不送出、不寫入儲存空間。
export function Scan({ prefix, onValue, label }: { prefix: string; onValue: (s: string) => void; label: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [running, setRunning] = useState(false);
  const [hint, setHint] = useState("");
  const [failed, setFailed] = useState(false);
  const [reading, setReading] = useState(false);
  const callback = useRef(onValue);
  useEffect(() => { callback.current = onValue; }, [onValue]);
  useEffect(() => {
    if (!running) return;
    const accept = collect(prefix);
    const player = video.current!;
    let alive = true, stream: MediaStream | undefined, timer: number | undefined;
    const stop = () => {
      alive = false;
      stream?.getTracks().forEach(t => t.stop());
      player.srcObject = null;
      window.clearTimeout(timer);
    };
    const hide = () => {
      if (document.hidden) { stop(); setRunning(false); setHint(""); }
    };
    const read = async () => {
      if (!alive) return;
      try {
        if (player.readyState >= 2) {
          const data = readCode(player, player.videoWidth, player.videoHeight);
          if (data) {
            const { have, total, value } = await accept(data);
            if (!alive) return;
            if (value) {
              stop();
              setRunning(false);
              setHint("");
              callback.current(value);
              return;
            }
            setHint("持續對準，已讀取 " + have + " / " + total);
          }
        }
        timer = window.setTimeout(read, 120);
      } catch (err) {
        if (alive) {
          stop();
          setRunning(false);
          setFailed(true);
          setHint(message(err));
        }
      }
    };
    async function open() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 960 } },
        });
        if (!alive) return stop();
        player.srcObject = stream;
        await player.play();
        void read();
      } catch {
        if (alive) {
          stop();
          setRunning(false);
          setFailed(true);
          setHint("相機無法啟動。請檢查權限，或用本機 QR 圖片。");
        }
      }
    }
    document.addEventListener("visibilitychange", hide);
    void open();
    return () => { document.removeEventListener("visibilitychange", hide); stop(); };
  }, [running, prefix]);

  async function pictures(files: File[]) {
    setReading(true);
    setFailed(false);
    try {
      ensure(files.length <= 16 && files.every(file => file.size <= 6_000_000 && ["image/jpeg", "image/png", "image/webp"].includes(file.type)));
      const accept = collect(prefix);
      for (const file of files) {
        const bitmap = await createImageBitmap(file);
        try {
          const data = readCode(bitmap, bitmap.width, bitmap.height);
          ensure(data);
          const { value } = await accept(data);
          if (value) {
            setHint("");
            callback.current(value);
            return;
          }
        } finally { bitmap.close(); }
      }
      setFailed(true);
      setHint("圖片不完整，請一次選取所有分頁。");
    } catch {
      setFailed(true);
      setHint("無法讀取這組 QR。請核對步驟與圖片。");
    } finally { setReading(false); }
  }
  return <div className="scan">
    {running && <video ref={video} autoPlay playsInline muted aria-label="掃描預覽" />}
    <Action disabled={reading} onClick={() => { setRunning(!running); setHint(""); setFailed(false); }}>
      {running ? "關閉相機" : label}
    </Action>
    {hint && <p className={failed ? "warning" : "hint"} role="status">{hint}</p>}
    {!running && <details><summary>無法使用相機</summary>
      <p className="hint">選取一張或整組 QR 圖片，只在本機讀取。避免雲端備份，使用後請刪除圖片。</p>
      <label className="action alt file"><CafecaMark />讀取本機 QR 圖片
        <input type="file" multiple disabled={reading} accept="image/png,image/jpeg,image/webp" onChange={e => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length) void pictures(files);
        }} />
      </label>
    </details>}
  </div>;
}
