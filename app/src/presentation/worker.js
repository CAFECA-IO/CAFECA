// Info: (20261229 - Luphia) 僅攔截本工具範圍的靜態清單。不得快取網站、登入、憑證檔或任何帶查詢參數的網址。
const known = __ASSETS__;
const prefix = "cafeca-present-" + new URL(self.registration.scope).pathname + "-";
const version = prefix + "__VERSION__";
const path = name => new URL(name, self.registration.scope).href;
const paths = new Map(Object.keys(known).map(name => [path(name), name]));
async function checked(response, name) {
  if (!response || !response.ok || response.redirected || response.type === "opaque") return false;
  const bytes = await response.clone().arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, n => n.toString(16).padStart(2, "0")).join("") === known[name];
}

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(version);
    for (const [url, name] of paths) {
      const response = await fetch(url, { cache: "no-store", credentials: "omit", redirect: "error" });
      if (!await checked(response, name)) throw new Error("INCOMPLETE_ASSET");
      await cache.put(url, response);
    }
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== version) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  url.hash = "";
  const name = paths.get(url.href);
  if (!name || event.request.method !== "GET") return;
  event.respondWith((async () => {
    const response = await (await caches.open(version)).match(url.href);
    if (await checked(response, name)) return response;
    return new Response("離線檔案不完整，請從可信來源重新取得。", {
      status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  })());
});

self.addEventListener("message", event => {
  if (event.data !== "CHECK" || !event.ports[0]) return;
  event.waitUntil((async () => {
    const cache = await caches.open(version);
    for (const [url, name] of paths) {
      if (!await checked(await cache.match(url), name)) return event.ports[0].postMessage("INCOMPLETE");
    }
    event.ports[0].postMessage("CACHED");
  })());
});
