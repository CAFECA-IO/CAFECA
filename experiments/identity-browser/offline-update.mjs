import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

// Info: (20261229 - Luphia) 前版會攔截原書籤，且只回覆 CACHED。保留舊分頁，驗證不完整更新不能取代可用版本。
const legacy = `
  self.oninstall = e => e.waitUntil(caches.open('cafeca-present-/present/-legacy')
    .then(c => c.put('./index.html', new Response('legacy', { headers: { 'content-type': 'text/html' } }))));
  self.onactivate = e => e.waitUntil(self.clients.claim());
  self.onfetch = e => {
    if (e.request.url === new URL('./index.html', self.registration.scope).href)
      e.respondWith(caches.match('./index.html'));
  };
  self.onmessage = e => e.ports[0].postMessage('CACHED');
`;

export async function checkUpdate(browser, assets, types) {
  const html = await readFile(new URL("index.html", assets), "utf8");
  const version = html.match(/<meta name="cafeca-build" content="([0-9a-f]{20})">/)?.[1];
  assert.ok(version);
  let mode = "legacy";
  const server = createServer(async (req, res) => {
    const name = req.url.split("?")[0].slice("/present/".length);
    if (!types.has(name)) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": types.get(name), "Cache-Control": "no-store" });
    if (mode === "legacy") return res.end(name === "sw.js" ? legacy : "legacy");
    if (mode === "partial" && name === "portable.html") return res.end("truncated");
    res.end(await readFile(new URL(name, assets)));
  });
  const context = await browser.newContext({
    viewport: { width: 402, height: 780 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
  });
  context.setDefaultTimeout(15000);
  const errors = [];
  context.on("page", page => page.on("pageerror", err => errors.push(err.name)));
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const bookmark = "http://localhost:" + server.address().port + "/present/index.html";
    const entry = bookmark + "?v=" + version;
    const old = await context.newPage();
    await old.goto(bookmark);
    await old.evaluate(async () => {
      await navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" });
      await navigator.serviceWorker.ready;
    });
    assert.ok((await old.reload()).fromServiceWorker());
    await old.evaluate(() => { document.body.textContent = "in progress"; });
    const next = await context.newPage();
    mode = "partial";
    assert.equal((await next.goto(entry + "#show")).fromServiceWorker(), false);
    await next.getByText("尚未離線保存", { exact: true }).waitFor();
    assert.equal(await next.getByText("離線可用", { exact: true }).count(), 0);
    assert.equal(await next.evaluate(async () => (await caches.match("./index.html",
      { cacheName: "cafeca-present-/present/-legacy" })).text()), "legacy");
    mode = "complete";
    await next.reload();
    await next.getByText("離線可用", { exact: true }).waitFor();
    assert.equal(next.url(), bookmark + "#show");
    assert.equal(await old.locator("body").innerText(), "in progress");
    assert.ok((await next.locator("footer").innerText()).includes(version.slice(0, 8)));
    const keys = await next.evaluate(() => caches.keys());
    assert.deepEqual(keys, ["cafeca-present-/present/-" + version]);
    await context.setOffline(true);
    assert.ok((await next.reload()).fromServiceWorker());
    await next.getByText("離線可用", { exact: true }).waitFor();
    assert.ok((await next.goto(entry + "#verify")).fromServiceWorker());
    await next.getByText("離線可用", { exact: true }).waitFor();
    assert.equal(next.url(), bookmark + "#verify");
    for (const query of ["?v=unrelated", "?v=" + version + "&extra=1"]) {
      await assert.rejects(next.goto(bookmark + query), /INTERNET_DISCONNECTED/);
    }
    assert.deepEqual(errors, []);
    console.log("PASS · verified offline update with old tab open, failed install preserved, exact version only");
  } finally {
    await context.close();
    server.close();
    server.closeAllConnections();
  }
}
