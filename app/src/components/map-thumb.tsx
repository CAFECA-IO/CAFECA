"use client";

import { useState } from "react";
import { cx } from "./ui";

const TILE = 256;
const ZOOM = 16;

/** Info: (20261209 - Luphia) 經緯度 → 該縮放層級的世界像素座標（Web Mercator） */
function worldPx(lat: number, lng: number, z: number) {
  const n = 2 ** z * TILE;
  const s = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
}

/**
 * Info: (20261209 - Luphia)
 * 位置的地圖縮圖：以伺服器代理的圖磚（/api/map/tile）拼出以位置為中心的小地圖，中央放定位點；
 * 有誤差範圍時畫出誤差圈。點擊開啟外部地圖。圖磚載入失敗時仍顯示定位點與座標底圖。
 */
export function MapThumb({ lat, lng, accuracy, href, width = 240, height = 140, className }: { lat: number; lng: number; accuracy?: number | null; href: string; width?: number; height?: number; className?: string }) {
  const [failed, setFailed] = useState(0);
  const c = worldPx(lat, lng, ZOOM);
  const left = c.x - width / 2;
  const top = c.y - height / 2;
  const count = 2 ** ZOOM;
  const tiles: { key: string; src: string; x: number; y: number }[] = [];
  for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + height - 1) / TILE); ty++) {
    if (ty < 0 || ty >= count) continue;
    for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + width - 1) / TILE); tx++) {
      const wx = ((tx % count) + count) % count;
      tiles.push({ key: `${tx}:${ty}`, src: `/api/map/tile/${ZOOM}/${wx}/${ty}`, x: tx * TILE - left, y: ty * TILE - top });
    }
  }
  // Info: (20261209 - Luphia) 誤差圈半徑（像素）：每像素公尺數 = 地球周長 × cos(緯度) ÷ 世界寬度
  const mPerPx = (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (count * TILE);
  const r = accuracy ? Math.min(Math.max(accuracy / mPerPx, 6), Math.max(width, height)) : 0;

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cx("relative block overflow-hidden rounded-xl bg-[linear-gradient(135deg,#e8eef3,#d7e3ec)]", className)}
      style={{ width, height, maxWidth: "100%" }}
      aria-label="在地圖上開啟這個位置"
      data-testid="map-thumb"
    >
      {failed < tiles.length &&
        tiles.map((t) => (
          // Deprecated: (20261220 - Luphia) remove eslint-disable
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={t.key}
            src={t.src}
            alt=""
            width={TILE}
            height={TILE}
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => setFailed((n) => n + 1)}
            className="pointer-events-none absolute max-w-none select-none"
            style={{ left: t.x, top: t.y, width: TILE, height: TILE }}
          />
        ))}
      {r > 0 && (
        <span
          aria-hidden
          className="absolute rounded-full border border-sky-500/60 bg-sky-500/15"
          style={{ width: r * 2, height: r * 2, left: width / 2 - r, top: height / 2 - r }}
        />
      )}
      {/* Info: (20261209 - Luphia) 定位點：尖端對準中心 */}
      <svg aria-hidden viewBox="0 0 24 32" className="absolute drop-shadow" style={{ width: 26, height: 34, left: width / 2 - 13, top: height / 2 - 33 }}>
        <path d="M12 31s-10-9.2-10-18a10 10 0 0120 0c0 8.8-10 18-10 18z" fill="#e5484d" stroke="#fff" strokeWidth="2" />
        <circle cx="12" cy="13" r="3.6" fill="#fff" />
      </svg>
      <span className="absolute bottom-0 right-0 rounded-tl bg-white/80 px-1 text-[9px] leading-tight text-neutral-600">© OpenStreetMap</span>
    </a>
  );
}
