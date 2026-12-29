import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { checkUpdate } from "./offline-update.mjs";

const assets = new URL("../../app/public/present/", import.meta.url);
const types = new Map([
  ["index.html", "text/html; charset=utf-8"], ["portable.html", "text/html; charset=utf-8"],
  ["sw.js", "application/javascript"], ["manifest.webmanifest", "application/manifest+json"],
  ["mark-192.png", "image/png"], ["mark-512.png", "image/png"],
]);
const server = createServer(async (req, res) => {
  const name = req.url.slice("/present/".length);
  if (!req.url.startsWith("/present/") || !types.has(name)) return res.writeHead(404).end();
  res.setHeader("Content-Type", types.get(name));
  res.end(await readFile(new URL(name, assets)));
});
const errors = [];
const attempts = [];
const pass = "synthetic offline test passphrase";
const wait = (p, name) => p.getByText(name, { exact: true }).first().waitFor();
const click = (p, name) => p.getByText(name, { exact: true }).first().click();

async function route(p, hash) {
  await p.evaluate(value => { location.hash = value; }, hash);
  await p.waitForFunction(fragment => location.hash === "#" + fragment && !!document.querySelector("h1"), hash);
}
async function secret(p, setup = false) {
  if (setup && !p.url().startsWith("file:")) await p.locator(".toggle").getByText("專用密語").click();
  const fields = p.locator('input[type="password"]');
  await fields.first().fill(pass);
  if (setup) await fields.last().fill(pass);
}
async function checkAll(p) {
  for (const input of await p.locator("input[type=checkbox]").all()) await input.check();
}
async function download(p, title) {
  const [item] = await Promise.all([p.waitForEvent("download"), click(p, title)]);
  const buffer = await readFile(await item.path());
  await item.delete();
  return { name: item.suggestedFilename(), buffer, mimeType: "application/json" };
}
const file = (p, value, index = 0) => p.locator('input[accept^=".json"]').nth(index).setInputFiles(value);

async function trust(p, status, pin, mode) {
  await route(p, "home");
  await wait(p, "只證明需要的事");
  await route(p, "sources");
  await wait(p, "加入或更新簽發來源");
  await file(p, status);
  await wait(p, "確認採信範圍");
  assert.equal(await p.locator("code").innerText(), pin);
  if (mode === "first") {
    await p.locator("input[autocomplete=off]").fill(pin);
    await p.locator("input[type=checkbox]").first().check();
  }
  await p.locator("input[type=checkbox]").last().check();
  await click(p, "確認採信範圍");
  if (mode === "rollback") {
    assert.match(await p.locator("[role=alert]").innerText(), /倒退/);
    return;
  }
  await wait(p, "簽發資料已保存");
}

// Info: (20261229 - Luphia) 直接讀取原始畫布會漏掉手機裁切。檢查白邊留在可見範圍，並從實際畫面擷取輪播碼。
async function fitsScreen(canvas) {
  const { box, fits } = await canvas.evaluate(el => {
    const r = el.getBoundingClientRect();
    const card = el.closest("main").getBoundingClientRect();
    const view = window.visualViewport;
    return {
      box: [r.x, r.y, r.width, r.height, el.width, el.height],
      fits: view.scale === 1 && el.width === el.height && r.width > 0 && Math.abs(r.width - r.height) < 1 &&
        r.left >= -1 && r.top >= -1 && r.right <= view.width + 1 && r.bottom <= view.height + 1 &&
        r.left >= card.left && r.right <= card.right && r.width <= 321 &&
        document.documentElement.scrollWidth <= view.width + 1,
    };
  });
  assert.ok(fits, "QR must fit the phone viewport without horizontal scrolling or zoom");
  return box;
}

// Info: (20261229 - Luphia) 只在開始前捲動一次，讓較短的末張自動輪回首張，避免逐張重新置中掩蓋跳動。
async function checkRotation(p) {
  const canvas = p.locator("canvas:visible").first();
  const counter = p.locator(".sequence span");
  await counter.waitFor();
  const total = Number((await counter.innerText()).split("/").at(-1));
  assert.ok(total > 1);
  await canvas.scrollIntoViewIfNeeded();
  const initial = await fitsScreen(canvas);
  for (let i = 0; i <= total; ++i) {
    await wait(p, "輪播 " + (i % total + 1) + " / " + total);
    await canvas.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.deepEqual(await fitsScreen(canvas), initial, "QR moved or changed grid size during automatic playback");
  }
}

async function snapshots(p) {
  const canvas = p.locator("canvas:visible").first();
  await p.waitForFunction(() => [...document.querySelectorAll("canvas")].some(c => c.width > 330 && c.offsetWidth));
  const total = await p.locator(".sequence").count() ? Number((await p.locator(".sequence span").innerText()).split("/").at(-1)) : 1;
  const frames = [];
  for (let i = 1; i <= total; ++i) {
    if (total > 1) await wait(p, "手動 " + i + " / " + total);
    await canvas.scrollIntoViewIfNeeded();
    await fitsScreen(canvas);
    const uri = await canvas.evaluate(c => c.toDataURL());
    frames.push({ name: i + ".png", mimeType: "image/png", buffer: Buffer.from(uri.split(",")[1], "base64") });
    if (i < total) {
      await click(p, "下一張");
      await canvas.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    }
  }
  return frames;
}
async function scanImages(from, to) {
  const files = await snapshots(from);
  await click(to, "無法使用相機");
  await to.locator('input[accept^="image/"]').setInputFiles(files);
}

// Info: (20261229 - Luphia) 以實際 QR 畫面產生影像串流，從未向主機請求攝影機或原有憑證。
async function scanCamera(from, to, label) {
  const display = from.locator("canvas:visible").first();
  await from.waitForFunction(() => [...document.querySelectorAll("canvas")].some(c => c.width > 330 && c.offsetWidth));
  if (await from.locator(".sequence").count()) await wait(from, "暫停");
  await to.evaluate(() => {
    const cv = document.createElement("canvas");
    cv.width = 1000;
    cv.height = 800;
    const ctx = cv.getContext("2d");
    window.drawFrame = async data => {
      const img = new Image();
      img.src = data;
      await img.decode();
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 1000, 800);
      ctx.save();
      ctx.translate(500, 400);
      ctx.rotate(0.06);
      ctx.drawImage(img, -270, -270, 540, 540);
      ctx.restore();
    };
    navigator.mediaDevices.getUserMedia = async () => {
      window.testStream = cv.captureStream(20);
      return window.testStream;
    };
  });
  await click(to, label);
  const video = to.locator("video");
  await video.waitFor();
  await display.scrollIntoViewIfNeeded();
  const initial = await fitsScreen(display);
  const end = Date.now() + 24000;
  while (Date.now() < end && await video.count()) {
    assert.deepEqual(await fitsScreen(display), initial, "QR moved while scanning");
    const uri = "data:image/png;base64," + (await display.screenshot()).toString("base64");
    await to.evaluate(data => window.drawFrame(data), uri);
    await to.waitForTimeout(160);
  }
  await video.waitFor({ state: "hidden" });
  assert.equal(await to.evaluate(() => window.testStream.getTracks().every(t => t.readyState === "ended")), true);
}
async function preview(holder, verifier, fact, camera = false, revoked = false) {
  const feed = camera ? scanCamera : scanImages;
  await route(holder, "show");
  await route(verifier, "verify");
  await click(holder, fact);
  await click(verifier, fact);
  await wait(holder, "請對方掃描此碼");
  await wait(verifier, "掃描對方的連線碼");
  await feed(holder, verifier, "掃描連線碼");
  await wait(verifier, "請對方掃描請求碼");
  await click(holder, "對方已掃，下一步");
  await feed(verifier, holder, "掃描請求碼");
  await wait(holder, "已與面前的查驗人當面核對相同 8 碼");
  assert.equal(await holder.locator(".pair strong").innerText(), await verifier.locator(".pair strong").innerText());
  await click(verifier, "核對碼相同，下一步");
  await checkAll(holder);
  if (!camera) await secret(holder);
  await click(holder, camera ? "用 Passkey 解鎖預覽" : "解鎖預覽");
  if (revoked) {
    await wait(holder, "未通過");
    assert.match(await holder.locator("main").innerText(), /已撤銷/);
    assert.equal(await holder.locator("canvas").count(), 0);
    return;
  }
  await wait(holder, "確認出示一次");
  assert.equal((await holder.locator("main").innerText()).includes("林予安"), fact === "經核實姓名");
}

const options = {
  ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: "chrome" }),
  headless: true, chromiumSandbox: true,
  args: ["--disable-background-networking", "--disable-sync", "--disable-extensions",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"],
};
const browser = await chromium.launch(options);
const tempRoot = await mkdtemp(join(tmpdir(), "cafeca-demo-"));
const tempProfile = join(tempRoot, "profile");
try {
  await checkUpdate(browser, assets, types);
  const standaloneFile = pathToFileURL(join(tempRoot, "CAFECA-offline.html"));
  await copyFile(new URL("portable.html", assets), standaloneFile);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://localhost:" + server.address().port;
  const href = origin + "/present/index.html";
  const pages = [];
  let stopped = false;
  function observe(page) {
    page.setDefaultTimeout(10000);
    page.on("pageerror", err => errors.push(err.name));
    page.on("request", req => {
      if (stopped && ["xhr", "fetch", "websocket", "eventsource"].includes(req.resourceType())) attempts.push(req.resourceType());
    });
  }
  async function instance(hash, width, standalone = false) {
    const context = await browser.newContext({
      viewport: { width, height: width === 320 ? 568 : 780 }, deviceScaleFactor: width === 320 ? 1 : 2,
      isMobile: true, hasTouch: true, locale: "zh-TW",
      reducedMotion: "reduce", colorScheme: width === 360 ? "dark" : "light", offline: standalone,
    });
    await context.route("**/*", request => {
      const target = new URL(request.request().url());
      if (target.origin === origin || (standalone && target.protocol === "file:")) return request.continue();
      attempts.push("external");
      return request.abort();
    });
    const page = await context.newPage();
    pages.push(page);
    observe(page);
    await page.goto((standalone ? standaloneFile.href : href) + "#" + hash);
    await wait(page, standalone ? "單檔離線版" : "離線可用");
    return page;
  }
  const a = await instance("sample", 320), b = await instance("verify", 360);
  const issuer = await instance("issue", 430), wallet = await instance("join", 375);
  const sample = await instance("sample", 320, true);
  // Info: (20261229 - Luphia) 只在本次建立的拋棄式目錄寫入合成資料，完整退出瀏覽器後才停止伺服器。
  async function boot(offline, exercise) {
    const app = await chromium.launchPersistentContext(tempProfile, { ...options, offline });
    try {
      const page = app.pages()[0];
      observe(page);
      await page.goto(href + (offline ? "#manage" : "#sample"));
      await wait(page, "離線可用");
      await exercise(page);
    } finally { await app.close(); }
  }
  await boot(false, async page => {
    await secret(page, true);
    await click(page, "建立範例");
    await wait(page, "先讓對方加入範例");
  });
  const virtual = await a.context().newCDPSession(a);
  await virtual.send("WebAuthn.enable");
  await virtual.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true,
  } });
  server.close();
  server.closeAllConnections();
  stopped = true;
  await boot(true, async page => {
    await wait(page, "我的離線證明");
    assert.equal(await page.locator(".stock li").count(), 6);
    await page.evaluate(() => {
      window.attemptedPersist = 0;
      navigator.storage.persist = async () => { window.attemptedPersist++; return false; };
    });
    await route(page, "help");
    await click(page, "減少瀏覽器自動清除資料的機會");
    assert.equal(await page.evaluate(() => window.attemptedPersist), 0);
    await click(page, "請求保留本機資料");
    await page.getByText(/瀏覽器未同意/).waitFor();
    assert.equal(await page.evaluate(() => window.attemptedPersist), 1);
    const urls = await page.evaluate(async () => {
      const [name] = await caches.keys();
      const cache = await caches.open(name);
      return (await cache.keys()).map(r => new URL(r.url).pathname).sort();
    });
    assert.deepEqual(urls, [...types.keys()].filter(s => s !== "sw.js").map(s => "/present/" + s).sort());
    await page.evaluate(async () => {
      const cache = await caches.open((await caches.keys())[0]);
      await cache.put("./index.html", new Response("corrupt", { headers: { "Content-Type": "text/html" } }));
    });
    assert.equal((await page.reload()).status(), 503);
    assert.match(await page.locator("body").innerText(), /離線檔案不完整/);
  });
  console.log("PASS · browser restart with server stopped, static cache only, corrupt shell refused");
  // Info: (20261229 - Luphia) 僅複製 HTML，沒有任何網站檔案或快取可用。連續兩次斷網冷啟動。
  for (const first of [true, false]) {
    const app = await chromium.launchPersistentContext(tempProfile, { ...options, offline: true });
    try {
      const page = app.pages()[0];
      observe(page);
      page.on("request", req => { if (!req.url().startsWith(standaloneFile.href)) attempts.push("outside-file"); });
      await page.goto(standaloneFile.href + (first ? "#sample" : "#manage"));
      await wait(page, "單檔離線版");
      if (first) {
        await secret(page, true);
        await click(page, "建立範例");
        await wait(page, "先讓對方加入範例");
      } else {
        await wait(page, "我的離線證明");
        assert.equal(await page.locator(".stock li").count(), 6);
        await click(page, "管理本機資料");
        await click(page, "清除已過期或撤銷的證明");
        await secret(page);
        await click(page, "確認刪除");
        await page.getByText("確認刪除", { exact: true }).waitFor({ state: "detached" });
        assert.equal(await page.locator(".stock li").count(), 6);
      }
    } finally { await app.close(); }
  }
  console.log("PASS · standalone file only, cold restart without server, decrypt after browser exit");
  for (const p of pages) {
    await p.context().setOffline(true);
    await p.reload();
    await wait(p, p === sample ? "單檔離線版" : "離線可用");
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await a.emulateMedia({ reducedMotion: "no-preference" });
  await b.emulateMedia({ reducedMotion: "no-preference" });
  await click(a, "建立 Passkey 並建立範例");
  await click(a, "顯示公開資料 QR");
  await checkRotation(a);
  console.log("PASS · mobile QR rotation through wraparound at default zoom, fixed size and position");
  await click(b, "加入簽發來源");
  await scanCamera(a, b, "掃描公開資料 QR");
  await wait(b, "加入示範來源");
  await checkAll(b);
  await click(b, "加入示範來源");
  await wait(b, "簽發資料已保存");
  await a.reload();
  await b.reload();
  await preview(a, b, "年滿 18 歲", true);
  await click(a, "確認出示一次");
  await scanCamera(a, b, "掃描回應碼");
  await wait(b, "這是範例資料");
  assert.doesNotMatch(await b.locator("main").innerText(), /林予安/);
  await click(b, "結束並清除畫面");
  await b.emulateMedia({ reducedMotion: "reduce" });
  console.log("PASS · offline PRF, four live rotating QR transfers, camera release and limited disclosure");

  await secret(sample, true);
  await click(sample, "建立範例");
  await wait(sample, "先讓對方加入範例");
  const statusSample = await download(sample, "下載簽發者公開資料");
  await route(b, "sources");
  await file(b, statusSample);
  await wait(b, "加入示範來源");
  await checkAll(b);
  await click(b, "加入示範來源");
  await wait(b, "簽發資料已保存");
  await sample.reload();
  await preview(sample, b, "經核實姓名");
  await click(sample, "取消本次查驗");
  await click(b, "取消本次查驗");
  await route(sample, "manage");
  await wait(sample, "我的離線證明");
  assert.equal(await sample.locator(".stock li").count(), 6);
  await preview(sample, b, "經核實姓名");
  await click(sample, "確認出示一次");
  await scanImages(sample, b);
  await wait(b, "這是範例資料");
  await wait(b, "林予安");
  await click(b, "結束並清除畫面");
  await route(sample, "manage");
  await wait(sample, "我的離線證明");
  assert.equal(await sample.locator(".stock li").count(), 5);
  console.log("PASS · portable HTML, consent, cancellation and single-use stock");

  // Info: (20261229 - Luphia) 在拋棄式測試環境單獨回復舊版密文，確認程式不會把用過的證明再列為可出示。
  async function copyRecord(from, to) {
    await sample.evaluate(([src, dst]) => new Promise((resolve, reject) => {
      const request = indexedDB.open("cafeca.offline.proofs");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("offline", "readwrite");
        const store = tx.objectStore("offline");
        const record = store.get(src);
        record.onsuccess = () => store.put(record.result, dst);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    }), [from, to]);
  }
  await copyRecord("v1", "synthetic-previous");
  // Info: (20261229 - Luphia) 兩個分頁選中同一份證明，各自核對不同的查驗請求。只有成功提交本機異動的分頁能交付。
  async function secondTab(page) {
    const second = await page.context().newPage();
    observe(second);
    await second.goto(page.url().split("#")[0] + "#home");
    await wait(second, "只證明需要的事");
    return second;
  }
  const secondHolder = await secondTab(sample), secondVerifier = await secondTab(b);
  await Promise.all([preview(sample, b, "年滿 18 歲"), preview(secondHolder, secondVerifier, "年滿 18 歲")]);
  const holders = [sample, secondHolder];
  await Promise.all(holders.map(p => click(p, "確認出示一次")));
  const outcomes = await Promise.all(holders.map(async p => {
    const heading = p.locator("h1").filter({ hasText: /^出示加密回應$|^目前無法確認$/ });
    await heading.waitFor();
    return heading.innerText();
  }));
  assert.equal(outcomes.filter(s => s === "出示加密回應").length, 1);
  const rejected = holders[outcomes.indexOf("目前無法確認")];
  assert.match(await rejected.locator("[role=alert]").innerText(), /其他分頁/);
  await click(rejected, "重新選擇");
  await wait(rejected, "想出示什麼？");
  await secondHolder.close();
  await secondVerifier.close();
  await sample.reload();
  await route(sample, "manage");
  await wait(sample, "我的離線證明");
  assert.equal(await sample.locator(".stock li").count(), 4);
  await click(b, "取消本次查驗");
  await copyRecord("synthetic-previous", "v1");
  await sample.reload();
  await wait(sample, "無法使用本機安全儲存");
  assert.match(await sample.locator("[role=alert]").innerText(), /版本不一致/);
  assert.equal(await sample.locator(".stock li").count(), 0);
  console.log("PASS · two tabs, one delivery, interrupted scan and old inventory refused");

  await issuer.locator("input:not([type])").first().fill("青川測試協會");
  await secret(issuer, true);
  await click(issuer, "建立簽發來源");
  await wait(issuer, "青川測試協會");
  const pin = await issuer.locator("code").innerText();
  const status = await download(issuer, "下載簽發者公開資料");
  await trust(wallet, status, pin, "first");
  await trust(b, status, pin, "first");
  await click(wallet, "向這個來源申請證明");
  await secret(wallet, true);
  await click(wallet, "建立申請");
  await wait(wallet, "下載申請檔");
  const digest = await wallet.locator("code").innerText();
  const request = await download(wallet, "下載申請檔");
  await file(issuer, request);
  await wait(issuer, "審查原裝置申請");
  assert.equal(await issuer.locator("code").innerText(), digest);
  await checkAll(issuer);
  await secret(issuer);
  await click(issuer, "確認簽發");
  const response = await download(issuer, "下載加密回覆");
  await click(issuer, "已保存，返回");
  assert(!response.buffer.toString().includes("documents"));
  await file(wallet, response);
  await wait(wallet, "驗證簽發回覆");
  await secret(wallet);
  await click(wallet, "驗證並加入");
  await wait(wallet, "證明已加入");
  await preview(wallet, b, "年滿 18 歲");
  await click(wallet, "確認出示一次");
  await scanImages(wallet, b);
  await wait(b, "已證明年滿 18 歲");
  await click(b, "結束並清除畫面");
  await click(wallet, "結束並清除畫面");
  await click(issuer, "撤銷已發出的證明");
  await file(issuer, request, 1);
  await wait(issuer, "撤銷這批證明？");
  await checkAll(issuer);
  await secret(issuer);
  await click(issuer, "撤銷並更新狀態");
  await wait(issuer, "已發布新狀態。請分送最新公開資料，舊快照在期限內仍可能被採用。");
  const latest = await download(issuer, "下載簽發者公開資料");
  await trust(b, latest, pin, "update");
  await trust(b, status, pin, "rollback");
  await preview(wallet, b, "年滿 18 歲");
  await click(wallet, "確認出示一次");
  await scanImages(wallet, b);
  await wait(b, "未通過");
  assert.match(await b.locator("main").innerText(), /已撤銷/);
  await issuer.clock.setFixedTime(new Date(Date.now() + 86400000));
  await issuer.reload();
  await issuer.getByText(/簽發前請先更新今天的整批狀態/).waitFor();
  assert.equal(await issuer.getByText("讀取申請與核實資料").count(), 0);
  await click(issuer, "更新整批狀態");
  await secret(issuer);
  await click(issuer, "簽署新狀態");
  await wait(issuer, "讀取申請與核實資料");
  const nextDay = new Date(Date.now() + 86400000 + 5000);
  await wallet.clock.install({ time: nextDay });
  await b.clock.install({ time: nextDay });
  await wallet.reload();
  await wait(wallet, "請更新簽發資料");
  assert.equal(await wallet.getByText("年滿 18 歲", { exact: true }).count(), 0);
  const fresh = await download(issuer, "下載簽發者公開資料");
  await trust(wallet, fresh, pin, "update");
  await click(wallet, "出示證明");
  await wait(wallet, "想出示什麼？");
  await trust(b, fresh, pin, "update");
  await preview(wallet, b, "年滿 18 歲", false, true);
  await click(wallet, "管理本機證明");
  await click(wallet, "管理本機資料");
  await click(wallet, "清除已過期或撤銷的證明");
  await secret(wallet);
  await click(wallet, "確認刪除");
  await wait(wallet, "目前尚無已簽發的證明。");
  await route(wallet, "show");
  await wait(wallet, "還沒有可用的證明");
  assert.equal(await wallet.locator("canvas").count(), 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(attempts, []);
  console.log("PASS · independent issuance, encrypted delivery, revocation, rollback, expiry and offline update");
} finally {
  server.close();
  await browser.close();
  await rm(tempRoot, { recursive: true, force: true });
}
