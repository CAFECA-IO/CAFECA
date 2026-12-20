import { promises as fs } from "fs";
import path from "path";
import { handle, HttpError, requireSession } from "@/server/session";

/**
 * Info: (20261209 - Luphia)
 * GET /api/map/tile/<z>/<x>/<y>：聊天位置縮圖用的地圖圖磚（PNG）
 * 由伺服器代為取得並快取 7 天：對方的瀏覽器不直接連到地圖服務，地圖服務看不到是誰在看哪個位置。
 * 來源預設 OpenStreetMap（MAP_TILE_URL 可換成自架或商用圖磚，{z}/{x}/{y} 為佔位）；畫面上需標示來源。
 * 只限登入的使用者，避免被當成公開的圖磚代理。
 */
const SOURCE = () => process.env.MAP_TILE_URL?.trim() || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const TTL = 7 * 24 * 3600 * 1000;
const cacheFile = (z: number, x: number, y: number) => path.join(/*turbopackIgnore: true*/ process.cwd(), "data", "map-tiles", String(z), String(x), `${y}.png`);
const HEADERS = { "content-type": "image/png", "cache-control": "private, max-age=604800, immutable" };

export const GET = handle(async (_req: Request, { params }: { params: Promise<{ z: string; x: string; y: string }> }) => {
  await requireSession();
  const p = await params;
  const z = Number(p.z), x = Number(p.x), y = Number(String(p.y).replace(/\.png$/, ""));
  if (![z, x, y].every(Number.isInteger) || z < 3 || z > 18 || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) throw new HttpError(400, "圖磚座標錯誤");

  const file = cacheFile(z, x, y);
  const st = await fs.stat(file).catch(() => null);
  if (st && Date.now() - st.mtimeMs < TTL) return new Response(new Uint8Array(await fs.readFile(file)), { headers: HEADERS });

  const url = SOURCE().replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
  const r = await fetch(url, { headers: { "user-agent": "CAFECA/1.0 (+https://cafeca.io; contact@cafeca.io)", accept: "image/png" }, signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!r?.ok) {
    // Info: (20261209 - Luphia) 地圖服務暫時無法連線：有舊的快取就先用
    if (st) return new Response(new Uint8Array(await fs.readFile(file)), { headers: HEADERS });
    throw new HttpError(502, "地圖暫時無法載入");
  }
  const buf = Buffer.from(await r.arrayBuffer());
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, buf).catch(() => undefined);
  return new Response(new Uint8Array(buf), { headers: HEADERS });
});
