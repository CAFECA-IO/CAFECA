import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { constants, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { authority, encode } from "../../app/src/test/station.ts";
import { controlRecord, grantDigest } from "../../app/src/server/activation/control.ts";
import { hashOf } from "../../app/src/server/activation/trust.ts";
import { install, localPort, runServer } from "./browser-fixtures.mjs";

const hex = () => randomBytes(32).toString("hex");
const issuer = "https://pilot.example";
const api = "/api/admin/session";
const id = (page, name) => page.getByTestId(name);
const go = (page, path) => page.goto(issuer + path, { waitUntil: "domcontentloaded" });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const session = page => page.evaluate(async path => (await fetch(path)).json(), api);
const status = page => page.evaluate(async () => (await fetch("/api/admin/activation")).json());

// Info: (20261225 - Luphia) 只向本機臨時服務轉送合成網域。瀏覽器執行真實 WebAuthn 註冊與驗證，測試程式不取得裝置私鑰。
async function isolated(browser, port, width, leaks) {
  const page = await install(browser, null, issuer, assert.fail, { width, height: 900 });
  await page.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== issuer) return route.abort();
    const headers = await req.allHeaders();
    if (url.search.includes("token") || url.search.includes("code") || url.search.includes("invite")) leaks.push(url.pathname);
    const response = await route.fetch({
      url: "http://127.0.0.1:" + port + url.pathname + url.search,
      headers: { ...headers, host: url.host }, maxRedirects: 0,
    });
    await route.fulfill({ response });
  });
  page.on("pageerror", err => console.error("BROWSER_ERROR", err.name));
  page.on("response", async response => {
    if (response.status() >= 400 && response.url().includes("/api/admin/")) {
      const message = (await response.json().catch(() => ({}))).error;
      console.log("ADMIN_HTTP", new URL(response.url()).pathname, response.status(), message?.slice(0, 60));
    }
  });
  return page;
}

async function enroll(page, code, name) {
  await go(page, name ? "/admin/activation" : "/admin/join");
  if (name) await id(page, "bootstrap-name").fill(name);
  await id(page, "bootstrap-token").fill(code);
  await id(page, "bootstrap-check").click();
  await id(page, "bootstrap-submit").click();
  await id(page, "bootstrap-confirm").waitFor();
  assert.equal((await session(page)).staff, null);
  const confirmation = page.waitForResponse(r => r.url() === issuer + api && r.request().method() === "POST");
  await id(page, "bootstrap-confirm").click();
  assert.equal((await confirmation).status(), 200);
  if (!name) await page.waitForURL(issuer + "/admin");
  await id(page, name ? "staff-bootstrap" : "staff-join").waitFor({ state: "detached" });
  const logged = await session(page);
  assert.equal(logged.bootstrap, false);
  assert.deepEqual(logged.staff.roles, ["admin"]);
  return logged.staff;
}

async function invite(page, name) {
  await go(page, "/admin/staff");
  await id(page, "staff-list").waitFor();
  if (name) {
    await id(page, "invite-name").fill(name);
    await id(page, "invite-role-admin").check();
    await id(page, "invite-submit").click();
  } else await button(page, "新增備援 Passkey").click();
  const value = await id(page, "staff-invite-code").textContent();
  assert.ok(value.length >= 32 && !page.url().includes(value));
  return value;
}

async function login(page) {
  await go(page, "/admin/activation");
  await id(page, "staff-login").click();
  await page.getByText("提案與覆核", { exact: true }).first().waitFor();
  assert.ok((await session(page)).staff);
}

async function approve(page, keys) {
  await go(page, "/admin/activation");
  await page.getByRole("combobox", { name: /操作/ }).selectOption("directory");
  await id(page, "key-version").fill(keys);
  await id(page, "activation-preview").click();
  await id(page, "activation-approve").waitFor();
  const reason = page.getByLabel(/操作原因/);
  if (await reason.isEditable()) await reason.fill("合成站台目錄查核");
  const call = page.waitForResponse(r => r.url() === issuer + "/api/admin/activation" && r.request().method() === "POST");
  await id(page, "activation-approve").click();
  const response = await call;
  assert.equal(response.status(), 200);
  return (await response.json()).approved;
}

test("託管站台首次認領、雙人邀請及備援、重啟與目錄提案在不同裝置完成", async t => {
  const original = process.cwd();
  assert(existsSync(".next/standalone/server.js"), "請先以 CAFECA_STANDALONE=1 建置");
  const root = mkdtempSync(join(tmpdir(), "cafeca-activation-"));
  t.after(() => { process.chdir(original); rmSync(root, { recursive: true, force: true }); });
  const copy = { recursive: true, mode: constants.COPYFILE_FICLONE,
    filter: p => !/^(\.env.*|data|data-next|migration-control|deployments)$/.test(basename(p)) };
  cpSync(".next/standalone", root, copy);
  cpSync(".next/static", join(root, ".next/static"), copy);
  cpSync("public", join(root, "public"), copy);
  mkdirSync(join(root, "data"));
  mkdirSync(join(root, "deployments"));
  const port = await localPort();
  const keys = [authority(), authority()];
  const profile = { v: 2, project: "cafeca", environment: "production", purpose: "pilot", origin: issuer, rpId: new URL(issuer).hostname,
    volume: "synthetic", generation: 1, custodians: keys.map(k => k.x) };
  const signed = (type, body) => encode({ body, proofs: keys.map(k => k.sign(type, body)) });
  const env = {
    CALOUD_ENV: "production", CALOUD_ORIGIN: issuer, PUBLIC_ORIGIN: issuer, CALOUD_COMMIT: "3".repeat(40),
    HOSTNAME: "127.0.0.1", PORT: port, NEXT_TELEMETRY_DISABLED: "1", CAFECA_BACKGROUND_JOBS: "off",
    CAFECA_STATION: encode(profile), CAFECA_PREPARE_STATION: "1", SESSION_SECRET: hex(), BORG_ENABLED: "0", KEY_BACKEND: "local",
    CAFECA_CONTRACT_SIGNER: authority().x, CAFECA_ACCEPTANCE_SIGNER: authority().x, CAFECA_WORKER_SIGNER: authority().x,
  };
  process.chdir(root);
  Object.assign(process.env, env);
  const verify = { ...env, CALOUD_ENV: "verify", CAFECA_ADMIN_SETUP: "v2.invalid", KYC_REVIEW_TOKEN: hex(),
    CAFECA_DEPLOYMENT: JSON.stringify({ chainId: 31337, deployed: true, keyring: "0x" + "1".repeat(40) }) };
  await runServer(root, verify, async () => {
    const local = "http://127.0.0.1:" + port;
    const state = await (await fetch(local + api)).json();
    assert.equal(state.bootstrap, false);
    const html = await (await fetch(local)).text();
    const site = JSON.parse(html.match(/window\.__CAFECA_DEPLOYMENT__=(\{[^<]*?\});/)[1]);
    assert.equal(site.deployed, false);
    const start = await (await fetch(local + "/start")).text();
    assert.ok(start.includes("錢包合約尚未設定完成") && start.includes("以此裝置的 Passkey 登入"));
    assert.ok(!start.includes("建立新的數位身分"));
    assert.deepEqual(readdirSync("deployments"), []);
    assert.deepEqual(readdirSync("data").filter(k => k.startsWith(".cafeca")), []);
  });
  await runServer(root, env, async () => {
    const state = await (await fetch("http://127.0.0.1:" + port + api)).json();
    assert.equal(state.setup, "missing");
    assert.equal(state.bootstrap, false);
  });
  const { anchor } = controlRecord();
  const issued = Date.now() - 1000;
  const grant = { anchor, serial: randomBytes(16).toString("hex"), previous: "", issued, expires: issued + 3_600_000,
    restore: hashOf("synthetic"), verified: "empty-site-restored" };
  const code = randomBytes(24).toString("base64url");
  env.CAFECA_ADMIN_SETUP = "v2." + signed("claim", { ...grant, digest: grantDigest(grant, code) });
  delete env.CAFECA_PREPARE_STATION;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true,
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] });
  t.after(() => browser.close());
  const leaks = [];
  const [one, backup, two, extra] = await Promise.all([1360, 390, 390, 1360].map(w => isolated(browser, port, w, leaks)));
  await runServer(root, env, async () => {
    const first = await enroll(one, code, "站台測試甲");
    assert.equal(first.passkeys.length, 1);
    const again = await enroll(backup, await invite(one));
    assert.equal(again.id, first.id);
    assert.equal(again.passkeys.length, 2);
    assert.equal((await session(one)).staff, null);
    await login(one);
    const second = await enroll(two, await invite(one, "站台測試乙"));
    assert.notEqual(first.id, second.id);
    assert.equal((await enroll(extra, await invite(two))).id, second.id);
    await login(two);
    const checks = await status(one);
    assert.deepEqual(checks.roster.map(o => o.devices), [2, 2]);
    assert.equal(checks.anchor, anchor);
    env.CAFECA_RELEASE = signed("release", {
      anchor, commit: env.CALOUD_COMMIT, image: hashOf("image"), compose: hashOf("compose"), runner: hashOf("runner"),
      restore: hashOf("restore"), isolation: "synthetic-only", trust: checks.trust, operators: checks.roster.map(o => o.fingerprint),
      issued: Date.now() - 1000, expires: Date.now() + 3_600_000,
    });
    for (const p of [one, backup, two, extra]) await p.goto("about:blank");
  });
  delete env.CAFECA_ADMIN_SETUP;
  await runServer(root, env, async () => {
    assert.equal(await approve(one, hashOf("test-keys")), false);
    assert.equal(await approve(two, hashOf("test-keys")), true);
    const ready = await status(two);
    assert.ok(ready.directory.operation && !ready.directory.installed && ready.audit.ok);
    assert.equal(ready.pending.length, 0);
    assert.equal((await session(one)).bootstrap, false);
    for (const page of [one, two]) {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      if (process.env.ACTIVATION_SCREENSHOTS) await page.screenshot({
        path: join(process.env.ACTIVATION_SCREENSHOTS, "activation-" + page.viewportSize().width + ".png"),
      });
    }
    assert.deepEqual(leaks, []);
  });
});
