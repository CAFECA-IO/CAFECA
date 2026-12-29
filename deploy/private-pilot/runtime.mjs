import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { exerciseInstitution } from "../../app/sdk/acceptance.ts";
import { portal } from "./session.mjs";
import { settings, requireOk } from "./vault.mjs";
import { privacy } from "./view.mjs";

export { gateDigest, settings, unlock, privateStore, hosts, issuer, token, expires } from "./vault.mjs";
export { portal } from "./session.mjs";

function plain(res, status, text) {
  res.writeHead(status, { ...privacy, "content-type": "text/plain; charset=utf-8" });
  res.end(text);
}

async function incoming(req, res, policy, site) {
  const path = req.url;
  const health = req.method === "GET" && (path === "/" || path === "/health");
  if (!policy || path === "/health") return health ? plain(res, 200, "OK") : plain(res, 404, "");
  const headers = req.headersDistinct;
  const one = (name, value) => headers[name]?.length === 1 && headers[name][0] === value;
  // Info: (20261229 - Luphia) 只有 Caloud HTTPS 代理保留的原主機名和覆寫的兩個轉送標頭都符合，才可進入機構頁。
  if (!(one("host", policy.host) && one("x-forwarded-host", policy.host) && one("x-forwarded-proto", "https"))) {
    return plain(res, health ? 200 : 404, health ? "OK" : "");
  }
  requireOk(["GET", "POST"].includes(req.method) && !headers["transfer-encoding"] && !headers["content-encoding"] &&
    ["origin", "cookie", "content-type", "content-length", "sec-fetch-site"].every(h => (headers[h]?.length ?? 0) <= 1));
  if (path.length > 1400 || !/^\/(?:[a-z]+|callback\?[a-zA-Z0-9_.~%=&:+-]+)?$/.test(path)) {
    if (path.startsWith("/callback")) {
      res.writeHead(303, { ...privacy, location: "/invalid" });
      return res.end();
    }
    return plain(res, 404, "");
  }
  const post = req.method === "POST";
  const len = Number(req.headers["content-length"] ?? 0);
  requireOk(Number.isInteger(len) && (post ? len > 0 && len <= 512 : len === 0));
  const pieces = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    requireOk(size <= 512);
    pieces.push(part);
  }
  requireOk(size === len);
  const passed = new Headers();
  for (const name of ["cookie", "origin", "sec-fetch-site", "content-length", "content-type"]) {
    if (req.headers[name]) passed.set(name, req.headers[name]);
  }
  const request = new Request("https://" + policy.host + path, {
    method: req.method, headers: passed, body: post ? Buffer.concat(pieces) : undefined,
  });
  const answer = await site.handle(request);
  res.writeHead(answer.status, Object.fromEntries(answer.headers));
  res.end(Buffer.from(await answer.arrayBuffer()));
}

export function serverFor(policy, folder) {
  const site = policy && portal(policy, folder, exerciseInstitution);
  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 10_000, requestTimeout: 20_000 }, (req, res) => {
    incoming(req, res, policy, site).catch(() => {
      if (res.headersSent) res.destroy();
      else if (req.url?.startsWith("/callback")) {
        res.writeHead(303, { ...privacy, location: "/invalid" });
        res.end();
      } else plain(res, 400, "");
    });
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  const timer = setInterval(() => site?.sweep(), 5000).unref();
  server.once("close", () => { clearInterval(timer); site?.end(); });
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  try {
    const server = serverFor(settings(process.env), "/srv/records");
    server.on("error", () => { process.stderr.write("LISTEN_UNAVAILABLE\n"); process.exit(1); });
    server.listen(10003, "0.0.0.0");
    process.on("SIGTERM", () => server.close());
  } catch {
    process.stderr.write("PILOT_SETTINGS_REQUIRED\n");
    process.exitCode = 1;
  }
}
