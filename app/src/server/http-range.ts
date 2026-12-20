import { promises as fs } from "fs";

/** Info: (20261211 - Luphia) 支援 Range（Safari 只播放回應 206 的影片；拖曳進度也需要） */
export async function serveFile(req: Request, file: string, type: string) {
  const size = (await fs.stat(file)).size;
  const headers: Record<string, string> = {
    "content-type": type,
    "accept-ranges": "bytes",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : size - Number(m[2]);
    let end = m[1] && m[2] ? Number(m[2]) : size - 1;
    start = Math.max(0, start);
    end = Math.min(end, size - 1);
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
    const fh = await fs.open(file, "r");
    try {
      const buf = Buffer.alloc(end - start + 1);
      await fh.read(buf, 0, buf.length, start);
      return new Response(new Uint8Array(buf), { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(buf.length) } });
    } finally {
      await fh.close();
    }
  }
  return new Response(new Uint8Array(await fs.readFile(file)), { headers: { ...headers, "content-length": String(size) } });
}

