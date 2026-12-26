import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { pilotSite } from "./site";

function requireSetting(ok: unknown): asserts ok {
  if (!ok) throw new Error("RP_CONFIG_REQUIRED");
}

// Info: (20261226 - Luphia) 僅供反向代理後的隔離主機。設定檔、結果及上層目錄限本人存取，不輸出請求、票據或金鑰。
function start() {
  const file = process.env.CAFECA_RP_FILE, origin = process.env.CAFECA_RP_ORIGIN;
  const port = Number(process.env.PORT ?? "10003");
  requireSetting(file && file.startsWith("/") && realpathSync(file) === file &&
    !file.startsWith(resolve(import.meta.dirname, "../../..") + "/") && origin && Number.isInteger(port) && port >= 1024 && port < 65536);
  const dir = dirname(file);
  const parent = lstatSync(dir);
  requireSetting(parent.isDirectory() && parent.uid === process.getuid?.() && !(parent.mode & 0o077));
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let config;
  try {
    const stat = fstatSync(fd);
    requireSetting(stat.isFile() && stat.uid === process.getuid?.() && stat.nlink === 1 && stat.size <= 2048 &&
      [0o400, 0o600].includes(stat.mode & 0o777));
    config = JSON.parse(readFileSync(fd, "utf8"));
  } finally { closeSync(fd); }
  requireSetting(Object.keys(config).sort().join(",") === "clientId,issuer,redirect,run,secret" && config.redirect === origin + "/callback" &&
    config.issuer === process.env.CAFECA_RP_ISSUER);
  const { run, ...institution } = config;
  const out = join(dir, "result.station-packet.json");
  requireSetting(!lstatSync(out, { throwIfNoEntry: false }));
  const serve = pilotSite(institution, run, data =>
    writeFileSync(out, JSON.stringify(data), { flag: "wx", mode: 0o600, flush: true }));
  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 15_000, headersTimeout: 8000 }, async (req, res) => {
    try {
      requireSetting(req.headers.host === new URL(origin).host && req.url?.startsWith("/") && !req.url.startsWith("//") &&
        ["GET", "POST"].includes(req.method ?? "") && !req.headers["transfer-encoding"]);
      const headers = new Headers();
      for (const name of ["origin", "cookie", "sec-fetch-site", "content-type", "content-length"]) {
        const value = req.headers[name];
        if (typeof value === "string") headers.set(name, value);
      }
      let raw = "";
      for await (const chunk of req) {
        raw += chunk.toString("utf8");
        requireSetting(raw.length <= 128);
      }
      const request = new Request(origin + req.url, { method: req.method, headers, body: raw || undefined });
      const reply = await serve(request);
      res.writeHead(reply.status, Object.fromEntries(reply.headers));
      res.end(await reply.text());
    } catch {
      res.writeHead(400, { "cache-control": "no-store", "referrer-policy": "no-referrer" });
      res.end();
    }
  });
  server.maxConnections = 16;
  server.on("error", () => { console.error("RP_LISTEN_FAILED"); process.exitCode = 1; });
  server.listen(port, "127.0.0.1");
}
try { start(); } catch { console.error("RP_CONFIG_REQUIRED"); process.exitCode = 1; }
