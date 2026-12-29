import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { request } from "node:http";
import { gateDigest, settings, unlock, privateStore, hosts, issuer, token, expires, portal, serverFor } from "./runtime.mjs";

// Info: (20261229 - Luphia) 全部為當次合成材料。模擬後端只驗收 HTTP 邊界與時序，真實 SDK 的瀏覽器流程另行測試。
const root = mkdtempSync(join(tmpdir(), "private-rp-test-"));
after(() => rmSync(root, { force: true, recursive: true }));
const dir = () => mkdtempSync(join(root, "v-"));
const wrap = () => token().replace(/[-_]/g, "0").slice(0, 32);
const client = () => ({ client: "cl_" + token(), secret: token() });
function fixture(i = 0, code = token()) {
  const host = hosts[i];
  const raw = { CALOUD_ENV: "production", RP_HOST: host, RP_GATE_DIGEST: gateDigest(host, code), RP_WRAP: wrap() };
  return { code, host, raw, policy: settings(raw), folder: dir(), origin: "https://" + host };
}
const sha = v => createHash("sha256").update(JSON.stringify(v)).digest("hex");
function flow(options = {}) {
  const steps = [];
  let called = 0;
  async function exercise({ institution: c, authorize }, scope, run) {
    called++;
    assert.equal(scope, "openid");
    assert.equal(c.issuer, issuer);
    const source = sha(["cafeca/private-pilot/1", run, "source", [issuer, c.clientId, c.redirect]]);
    for (const [i, label] of ["A", "B", "C", "A", "A"].entries()) {
      const state = token();
      const url = issuer + "/authorize?" + new URLSearchParams({ client_id: c.clientId,
        request_uri: "urn:ietf:params:oauth:request_uri:" + token() });
      const callback = "/callback?" + new URLSearchParams({ state, iss: issuer,
        ...(i === 4 ? { error: "access_denied" } : { code: token() }) });
      steps.push({ callback, url, label });
      const received = await authorize(options.badOrigin ? "https://bad.example" : url, label, i < 4,
        { state, scope, expires: expires, clientId: c.clientId, issuer, redirect: c.redirect });
      assert.equal(received, new URL(callback, c.redirect).href);
    }
    const first = { sub: token() };
    return { version: "private-a/2", run, scope, source, kid: token(),
      tags: [first, { sub: token() }, { sub: token() }, first], ...options.extra };
  }
  return { steps, exercise, calls: () => called };
}

function browser(f = fixture(), sim = flow(), folder = f.folder) {
  let time = expires - 3600_000;
  const site = portal(f.policy, folder, sim.exercise, () => time);
  let session = "", csrf = "";
  async function send(path = "/", body, extra = {}, capture = true) {
    const req = new Request(f.origin + path, { method: body ? "POST" : "GET",
      headers: { cookie: session, ...(body && { origin: f.origin, "sec-fetch-site": "same-origin" }), ...extra },
      ...(body && { body: new URLSearchParams(body) }) });
    const r = await site.handle(req);
    assert.match(r.headers.get("cache-control"), /no-store/);
    const value = r.headers.get("set-cookie");
    if (value && capture) {
      for (const part of ["Path=/", "Secure", "HttpOnly", "SameSite=Lax"]) assert.ok(value.includes(part));
      assert.ok(value.startsWith("__Host-") && !/domain/i.test(value));
      session = value.split(";")[0];
    }
    return r;
  }
  async function get() {
    const r = await send();
    assert.equal(r.status, 200);
    const html = await r.text();
    assert.ok(!html.includes(f.code));
    csrf = html.match(/name="csrf" value="([\w-]+)"/)?.[1] ?? "";
    return html;
  }
  const post = (path, body, extra) => send(path, { csrf, ...body }, extra);
  async function login() {
    const r = await send("/access", { code: f.code });
    assert.equal(r.status, 303);
    return get();
  }
  async function enroll(c = client()) {
    assert.match(await login(), /連結這家機構/);
    assert.equal((await post("/enroll", c)).status, 303);
    const page = await get();
    assert.ok(!page.includes(c.secret) && !page.includes(c.client));
    return c;
  }
  async function start(run = token()) {
    assert.equal((await post("/start", { run })).status, 303);
    return get();
  }
  async function finish() {
    for (let i = 0; i < 5; i++) {
      const next = await post("/next");
      const { url, callback } = sim.steps[i];
      assert.equal(next.headers.get("location"), url);
      const answer = await send(callback);
      assert.equal(answer.headers.get("location"), "/");
      assert.equal(answer.headers.get("referrer-policy"), "no-referrer");
      assert.equal((await send(callback)).headers.get("location"), "/invalid");
      await get();
    }
    return get();
  }
  return { send, get, login, enroll, post, start, finish, f, sim, site, cookie: () => session, csrf: () => csrf,
    advance: n => { time += n; site.sweep(); } };
}

test("驗證環境沒有機構功能，production 不接受錯站、弱包裝鑰或缺少摘要", () => {
  const { raw } = fixture();
  for (const env of ["", "staging", "verify", undefined]) assert.equal(settings({ ...raw, CALOUD_ENV: env }), null);
  for (const delta of [{ RP_HOST: "other.example" }, { RP_HOST: hosts[0] + ".evil.example" },
    { RP_WRAP: "a".repeat(32) }, { RP_WRAP: "" }, { RP_GATE_DIGEST: "0".repeat(64) }, { RP_GATE_DIGEST: "raw" }]) {
    assert.throws(() => settings({ ...raw, ...delta }));
  }
});

test("加密檔綁定主機、角色、包裝鑰及進入碼，拒絕複寫、密文替換與位元損毀", () => {
  const a = fixture(), b = fixture(1, a.code);
  const key = unlock(a.policy, a.code);
  const db = privateStore(a.folder, a.policy);
  const x = client();
  db.write("institution", x, key);
  const p = join(a.folder, "institution.sealed");
  const bytes = readFileSync(p);
  assert.ok(!bytes.includes(x.secret) && !bytes.includes(x.client));
  assert.deepEqual(db.read("institution", key), x);
  assert.throws(() => db.write("institution", client(), key));
  assert.throws(() => db.read("institution", unlock({ ...a.policy, wrap: wrap() }, a.code)));
  assert.throws(() => privateStore(a.folder, b.policy).read("institution", key));
  copyFileSync(p, join(a.folder, "packet.sealed"));
  assert.throws(() => db.read("packet", key));
  bytes[15] ^= 1;
  writeFileSync(p, bytes);
  assert.throws(() => db.read("institution", key));
});

test("拒絕非私有目錄、符號連結、多重連結、不當權限及超限檔", () => {
  const f = fixture(), key = unlock(f.policy, f.code);
  assert.throws(() => privateStore(root + "/../" + root.split("/").pop(), f.policy));
  const sub = join(f.folder, "link");
  symlinkSync(f.folder, sub);
  assert.throws(() => privateStore(sub, f.policy));
  const db = privateStore(f.folder, f.policy);
  db.write("institution", client(), key);
  const p = join(f.folder, "institution.sealed");
  symlinkSync(p, join(f.folder, "run.sealed"));
  assert.throws(() => db.read("run", key));
  chmodSync(p, 0o644);
  assert.throws(() => db.read("institution", key));
  chmodSync(p, 0o600);
  linkSync(p, join(f.folder, "packet.sealed"));
  assert.throws(() => db.read("institution", key));
  chmodSync(f.folder, 0o750);
  assert.throws(() => privateStore(f.folder, f.policy));
  const another = dir();
  writeFileSync(join(another, "run.sealed"), Buffer.alloc(4097), { mode: 0o600 });
  assert.throws(() => privateStore(another, f.policy).read("run", key));
});

test("兩站進入碼和 Cookie 不通用，來源錯誤、混用憑據、重複值與平行占用一律拒絕", async () => {
  const a = browser(), b = browser(fixture(1));
  assert.equal((await b.send("/access", { code: a.f.code })).status, 400);
  assert.equal((await b.send("/access", { code: b.f.code }, { origin: a.f.origin })).status, 403);
  assert.equal((await b.send("/access", { code: b.f.code }, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await b.send("/access", [["code", b.f.code], ["code", b.f.code]])).status, 403);
  await a.login();
  await b.login();
  assert.match(await (await b.send("/", null, { cookie: a.cookie() })).text(), /進入碼/);
  assert.equal((await b.post("/enroll", client(), { cookie: a.cookie() })).status, 403);
  assert.equal((await b.post("/enroll", client(), { cookie: b.cookie() + "; " + b.cookie() })).status, 403);
  assert.equal((await b.post("/enroll", { ...client(), csrf: a.csrf() })).status, 403);
  assert.equal((await b.send("/access", { code: b.f.code })).status, 409);
  assert.equal((await b.post("/enroll", { ...client(), extra: "no" })).status, 403);
  const old = b.cookie();
  assert.equal((await b.post("/enroll", client())).status, 303);
  assert.notEqual(old, b.cookie());
  assert.equal((await b.post("/enroll", client())).status, 403);
});

test("進入碼限速，登入閒置 15 分鐘後失效，已過期的網站禁止再進入", async () => {
  const x = browser();
  for (let i = 0; i < 10; i++) assert.equal((await x.send("/access", { code: token() })).status, 400);
  assert.equal((await x.send("/access", { code: x.f.code })).status, 429);
  x.advance(60_100);
  await x.login();
  x.advance(900_001);
  assert.equal((await x.post("/enroll", client())).status, 403);
  x.advance(3600_000);
  assert.equal((await x.send()).status, 410);
  assert.equal((await x.send("/access", { code: x.f.code })).status, 410);
});

test("兩家各完成 A、B、C、A 及取消，下載只含本輪摘要，重啟可讀且不能改寫", async () => {
  const run = token();
  for (const [i, label] of ["a", "b"].entries()) {
    const a = browser(fixture(i));
    const c = await a.enroll();
    assert.match(await a.start(run), /用測試身分 A/);
    assert.match(await a.finish(), /下載本站摘要/);
    const r = await a.post("/download");
    assert.equal(r.headers.get("content-disposition"), 'attachment; filename="station-' + label + '.json"');
    const packet = await r.text();
    assert.equal(JSON.parse(packet).run, run);
    assert.ok(![a.f.code, c.client, c.secret, '"account":', '"access_token":', '"pairwise_id":'].some(v => packet.includes(v)));
    assert.equal((await a.post("/logout")).status, 303);
    assert.equal((await a.post("/download")).status, 403);
    const b = browser(a.f);
    assert.match(await b.login(), /本站驗收摘要已備妥/);
    assert.equal((await b.post("/start", { run: token() })).status, 403);
    assert.equal(await (await b.post("/download")).text(), packet);
    const wrong = browser({ ...a.f, policy: { ...a.f.policy, wrap: wrap() } });
    assert.equal((await wrong.send("/access", { code: a.f.code })).status, 503);
  }
});

test("同時送出只啟動一次，錯站、錯 state、重複欄位、逾時及重放都不消耗另一個請求", async () => {
  const a = browser();
  await a.enroll();
  const run = token();
  const calls = await Promise.all([a.post("/start", { run }), a.post("/start", { run })]);
  assert.deepEqual(calls.map(q => q.status).sort(), [303, 403]);
  assert.equal(a.sim.calls(), 1);
  await a.get();
  const first = a.sim.steps[0].callback;
  assert.equal((await a.send(first)).headers.get("location"), "/invalid");
  assert.equal((await a.post("/next")).status, 303);
  for (const bad of [first + "&iss=x", first.replace("state=", "state=X"), first.replace("code=", "error="),
    first.replace("a1txikal", "invalid"), first + "&account=0x1"]) {
    const r = await a.send(bad);
    assert.equal(r.headers.get("location"), "/invalid");
    assert.equal(r.headers.get("referrer-policy"), "no-referrer");
    assert.equal(await r.text(), "");
  }
  assert.equal((await a.send(first, null, { cookie: "" })).headers.get("location"), "/invalid");
  const replies = await Promise.all([a.send(first), a.send(first)]);
  assert.deepEqual(replies.map(x => x.headers.get("location")).sort(), ["/", "/invalid"]);
  await a.get();
  assert.equal((await a.post("/next")).status, 303);
  a.advance(240_001);
  assert.equal((await a.send(a.sim.steps[1].callback)).headers.get("location"), "/invalid");
  await new Promise(resolve => setImmediate(resolve));
  assert.match(await a.get(), /驗證已停止/);
});

test("不接受外部跳轉或附帶帳戶資訊的驗收結果", async () => {
  for (const options of [{ badOrigin: true }, { extra: { account: "synthetic" } }]) {
    const a = browser(fixture(), flow(options));
    await a.enroll();
    await a.start();
    if (!options.badOrigin) await a.finish();
    assert.match(await a.get(), /驗證已停止/);
    assert.equal((await a.post("/download")).status, 403);
  }
});

test("輸入格式錯誤能在當頁修正，未成功前不儲存資料或送出請求", async () => {
  const a = browser();
  await a.login();
  const c = client();
  const first = await a.post("/enroll", { ...c, client: "a".repeat(46) });
  assert.equal(first.status, 400);
  assert.ok(!(await first.text()).includes(c.secret));
  const no = await a.post("/enroll", { ...c, secret: "invalid" });
  assert.equal(no.status, 400);
  assert.equal((await a.post("/enroll", c)).status, 303);
  await a.get();
  assert.equal((await a.post("/start", { run: "?" })).status, 400);
  assert.equal(a.sim.calls(), 0);
  assert.match(await a.start(), /用測試身分 A/);
  a.site.end();
});

test("中途離開可回到同一輪，舊回呼和重複開始都不會兌換，重啟仍綁定原代號", async () => {
  const a = browser();
  const run = token();
  await a.enroll();
  await a.start(run);
  const stale = a.sim.steps[0].callback;
  assert.equal((await a.post("/next")).status, 303);
  assert.match(await a.get(), /結束這次請求/);
  assert.equal((await a.post("/next")).status, 403);
  assert.equal((await a.post("/abandon")).status, 303);
  assert.match(await a.get(), /重新開始本輪驗收/);
  assert.equal((await a.send(stale)).headers.get("location"), "/invalid");
  a.site.end();
  const b = browser(a.f);
  assert.match(await b.login(), /重新開始本輪驗收/);
  assert.equal((await b.post("/start", { run: token() })).status, 403);
  assert.equal((await b.post("/start")).status, 303);
  assert.match(await b.get(), /用測試身分 A/);
  assert.equal((await b.send(stale)).headers.get("location"), "/invalid");
  await b.finish();
  assert.equal((await (await b.post("/download")).json()).run, run);
  b.site.end();
});

test("後端失效不產生成功摘要，使用者明確按下重試才會開始下一次", async () => {
  const sim = flow();
  const a = browser(fixture(), { ...sim, exercise: async () => { throw Error("synthetic"); } });
  await a.enroll();
  assert.match(await a.start(), /驗證已停止/);
  assert.equal((await a.post("/download")).status, 403);
  assert.equal((await a.post("/start", { run: token() })).status, 403);
  assert.equal((await a.post("/retry")).status, 303);
  assert.match(await a.get(), /準備三個驗收身分/);
  a.site.end();
});

test("僅允許綁定的 HTTPS 入口，驗證模式不開登入且 HTTP 回呼清除查詢", async t => {
  const f = fixture();
  for (const active of [false, true]) {
    const s = serverFor(active ? { ...f.policy, expires: Date.now() + 60000 } : null, f.folder);
    s.listen(0, "127.0.0.1");
    await once(s, "listening");
    t.after(() => s.close());
    const send = (path, options = {}) => new Promise((resolve, reject) => {
      const req = request({ hostname: "127.0.0.1", port: s.address().port, path, method: options.method || "GET",
        headers: { host: f.host, "x-forwarded-host": f.host, "x-forwarded-proto": "https", ...options.headers } }, res => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", c => { text += c; });
        res.on("end", () => resolve({ status: res.statusCode, text, headers: res.headers }));
      });
      req.on("error", reject);
      req.end(options.body);
    });
    assert.equal((await send("/health")).text, "OK");
    assert.equal((await send("/", { headers: { host: hosts[1] } })).text, "OK");
    assert.equal((await send("/", { headers: { "x-forwarded-proto": "http" } })).text, "OK");
    assert.equal((await send("/", { headers: { "x-forwarded-host": hosts[1] } })).text, "OK");
    if (!active) {
      assert.equal((await send("/")).text, "OK");
      assert.equal((await send("/access", { method: "POST" })).status, 404);
    } else {
      assert.match((await send("/")).text, /進入碼/);
      assert.equal((await send("/callback?code=redact")).headers.location, "/invalid");
      assert.equal((await send("/callback?code=redact;")).headers.location, "/invalid");
      assert.equal((await send("/access", { method: "POST", body: "a".repeat(513) })).status, 400);
      assert.equal((await send("/access", { method: "POST", body: "a", headers: { "x-forwarded-host": hosts[1] } })).status, 404);
    }
  }
});
