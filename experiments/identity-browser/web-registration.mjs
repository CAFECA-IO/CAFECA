// Info: (20261231 - Luphia) 接續拋棄式 Borg 網站演練。只換 Caloud 版本和公開網站政策，保留兩個原卷，不啟動派送或簽署端。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { hashOf } from "../../app/src/server/activation/trust.ts";

const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const pathOf = url => new URL(url).pathname;
const signup = "用 Passkey 註冊試辦身分";
const login = "以此裝置的 Passkey 登入";

async function website({ app, settings, root, port, output, borgMaterial }, policy, test) {
  const revision = randomBytes(20).toString("hex");
  writeFileSync(join(root, ".cafeca-build-commit"), revision, { mode: 0o600 });
  const env = { ...settings, PATH: "/bin:/usr/bin", CALOUD_BRANCH: "main", CALOUD_COMMIT: revision,
    CAFECA_WEBSITE_POLICY: encode(policy), CAFECA_PROOF_VOLUME: "1", CAFECA_BACKGROUND_JOBS: "on",
    NODE_OPTIONS: "--require " + join(root, "local-app.cjs") };
  for (const key of ["COMMIT", "GENESIS", "SUPPLY"]) delete env["CAFECA_PREVIOUS_" + key];
  if (borgMaterial) delete env.BORG_ENABLED;
  const proc = spawn(process.execPath, [join(app, "scripts/serve.mjs")], {
    env, cwd: root, stdio: ["ignore", "ignore", "pipe"],
  });
  proc.stderr.on("data", part => {
    const code = String(part).match(/\b[A-Z_]{6,58}\b/)?.[0];
    if (code) output({ stage: "WEBSITE_DIAGNOSTIC", code });
  });
  try {
    const url = "http://127.0.0.1:" + port;
    for (let i = 0; ; i++) {
      assert(i < 100 && proc.exitCode === null && !proc.signalCode, "WEBSITE_START_FAILED");
      const status = await fetch(url, { redirect: "error" }).then(async r => {
        await r.body?.cancel();
        return r.status;
      }, () => 0);
      if (status === 200) break;
      await delay(250);
    }
    await test();
    assert.equal(proc.exitCode, null);
  } finally {
    if (proc.exitCode === null && !proc.signalCode) {
      const exit = once(proc, "exit");
      proc.kill("SIGTERM");
      await exit;
    }
  }
}

// Info: (20261231 - Luphia) 第二位訪客已建立裝置憑證，第一次登記未送達。確認用原憑證登入能接續，且不會接管第一位訪客。
async function resumeSignup({ steps, one, port, output, leaks }, first) {
  const page = await steps.isolated(one.context().browser(), port, 360, leaks);
  const registration = () => page.waitForResponse(r =>
    pathOf(r.url()) === "/api/identity/register" && r.request().method() === "POST", { timeout: 35_000 });
  try {
    await steps.go(page, "/start");
    let blocked = false;
    await page.route("**/api/identity/register", route => {
      if (blocked || route.request().method() !== "POST") return route.fallback();
      blocked = true;
      return route.fulfill({ status: 503, json: { error: "TEST_INTERRUPTED" } });
    });
    const pending = registration();
    await steps.button(page, signup).click();
    const failed = await pending;
    assert.equal(failed.status(), 503);
    const original = failed.request().postDataJSON().passkey.credentialId;
    assert(original);
    await steps.go(page, "/start");
    assert.equal(await page.evaluate(async () => (await (await fetch("/api/auth/me")).json()).address), null);
    await steps.button(page, login).click();
    const resume = steps.button(page, "用這把 Passkey 完成試辦註冊");
    await resume.waitFor();
    assert.equal(await page.getByTestId("pilot-register").count(), 0);
    const next = registration();
    await resume.click();
    const completed = await next;
    assert.equal(completed.status(), 200);
    assert(completed.request().postDataJSON().passkey.credentialId === original);
    await page.waitForURL(url => url.pathname === "/id");
    await page.getByTestId("terms-read").check();
    await page.getByTestId("terms-accept").click();
    await page.getByTestId("trial-identity").waitFor();
    const me = await page.evaluate(async () => (await fetch("/api/auth/me")).json());
    assert(me.trial && me.address && first.toLowerCase() !== me.address.toLowerCase());
    output({ stage: "WEBSITE_RESUMED", samePasskey: true, distinctIdentity: true });
    return me.address;
  } finally {
    await page.context().close();
  }
}

export async function verifyRegistration(cfg) {
  const { steps, site, one, root, blank, keys, grant, reader, producer, deploy, sponsor, port, output, leaks, release } = cfg;
  const { go, button } = steps;
  await blank();
  const file = join(root, "deployments/.cafeca-pilot-supply");
  const digest = () => createHash("sha256").update(readFileSync(file)).digest("hex");
  const supply = digest();
  const issue = scope => grant(keys, "caloud-website-v1", { v: 1, scope, branch: "main", station: hashOf(site),
    anchor: release.body.anchor, supply, source: hashOf(release.body), genesis: cfg.genesis,
    trust: release.body.trust, issued: Date.now(), expires: null });
  const visitor = await steps.isolated(one.context().browser(), port, 390, leaks);
  const register = button(visitor, signup);
  const account = async () => {
    await visitor.waitForURL(url => url.pathname === "/id", { timeout: 35_000 });
    if (!address) {
      await button(visitor, "重新讀取條款").waitFor();
      assert.equal(await visitor.getByTestId("trial-identity").count(), 0);
      await button(visitor, "重新讀取條款").click();
      await visitor.getByTestId("terms-read").check();
      const signed = visitor.waitForResponse(r => pathOf(r.url()) === "/api/terms" && r.request().method() === "POST");
      await visitor.getByTestId("terms-accept").click();
      assert.equal((await signed).status(), 200);
    }
    await visitor.getByTestId("trial-identity").waitFor();
    assert.equal(await visitor.getByRole("navigation").count(), 0);
    assert(await visitor.evaluate(async () => (await (await fetch("/api/auth/me")).json()).trial === true));
    const me = await visitor.evaluate(async () => (await fetch("/api/identity/me")).json());
    assert(me.registered && me.factoryKind === "v3" && me.root && me.keys.length === 1 && !me.keys[0].onChain);
    assert.equal((await steps.session(visitor)).staff, null);
    const restricted = await visitor.evaluate(async () => {
      const paths = ["documents", "identity/protection", "kyc", "company/agents", "private",
        "chat/invites", "agents/connections", "borg/owner", "tickets"];
      return Promise.all([...paths.map(async path => (await fetch("/api/" + path)).status),
        fetch("/api/identity/challenge", { method: "POST", headers: { "content-type": "application/json" },
          body: "{}" }).then(r => r.status)]);
    });
    assert.deepEqual(restricted, Array(10).fill(403));
    output({ stage: "VISITOR_LIMITS", memberApiDenied: restricted.length, admin: false });
    return me.address;
  };
  const leave = async () => {
    await button(visitor, "登出").click();
    await visitor.getByRole("alertdialog").getByRole("button", { name: "登出", exact: true }).click();
    await visitor.waitForURL(url => url.pathname === "/start");
    assert.equal(await visitor.evaluate(async () => (await (await fetch("/api/auth/me")).json()).address), null);
    await visitor.goto("about:blank");
  };
  const relogin = async () => {
    const success = visitor.waitForResponse(r => pathOf(r.url()) === "/api/auth/passkey" && r.request().method() === "POST");
    await button(visitor, login).click();
    assert.equal((await success).status(), 200);
    assert.equal(await account(), address);
    await leave();
  };
  let address, second;
  try {
    const allowed = issue("pilot-registration");
    await website(cfg, allowed, async () => {
      await go(visitor, "/start");
      assert.equal(await register.count(), 0);
      await visitor.getByText("正在確認節點", { exact: false }).waitFor();
      await button(visitor, login).waitFor();
      output({ stage: "WEBSITE_SYNC", registration: false });
      const started = Date.now();
      while (!await register.isVisible()) {
        assert(Date.now() - started < 480_000, "WEBSITE_NOT_READY");
        try {
          await register.waitFor({ timeout: 60_000 });
        } catch (error) {
          if (error.name !== "TimeoutError") throw error;
          const waiting = await visitor.evaluate(async () => {
            const node = await (await fetch("/api/rpc/health", { cache: "no-store" })).json();
            return { syncing: !!document.querySelector('[data-cafeca-registration="syncing"]'),
              healthy: node.status === "ready", stable: Number(node.stableSeconds) || 0 };
          });
          output({ stage: "WEBSITE_WAIT", ...waiting });
        }
      }
      assert.equal(await visitor.getByTestId("pilot-register").count(), 1);
      output({ stage: "WEBSITE_OPEN", automatic: true });
      await go(visitor, "/");
      await visitor.getByRole("link", { name: "登入或註冊", exact: true }).first().click();
      await register.waitFor();
      assert(await visitor.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      // Info: (20261231 - Luphia) 短暫讀不到條款時，應停在重試頁，不能跳過同意，也不用再建立 Passkey。
      await visitor.route("**/api/terms", route => route.fulfill({ status: 503, json: { error: "TEST_UNAVAILABLE" } }), { times: 1 });
      const registered = visitor.waitForResponse(r => pathOf(r.url()) === "/api/identity/register" &&
        r.request().method() === "POST", { timeout: 35_000 });
      await register.click();
      assert.equal((await registered).status(), 200);
      address = await account();
      await leave();
      output({ stage: "WEBSITE_REGISTERED", passkeys: 1, role: "visitor", transaction: false });
      second = await resumeSignup(cfg, address);
    });
    await website(cfg, allowed, async () => {
      await go(visitor, "/start");
      await relogin();
      output({ stage: "WEBSITE_RELOGIN", samePolicy: true, sameIdentity: true });
    });
    const existing = issue("existing-directory");
    await website(cfg, existing, async () => {
      await go(visitor, "/");
      assert.equal(await visitor.getByRole("link", { name: "登入或註冊", exact: true }).count(), 0);
      await go(visitor, "/start");
      await visitor.getByText("目前暫停建立新身分", { exact: false }).waitFor();
      assert.equal(await register.count(), 0);
      await relogin();
    });
    assert.equal(digest(), supply);
    assert.equal(leaks.length, 0);
    for (const { client } of [producer, reader]) {
      assert.equal(await client.getTransactionCount({ address: deploy.address }), 30);
      assert.equal(await client.getTransactionCount({ address: sponsor.address }), 1);
      for (const visitorAddress of [address, second]) {
        assert.equal(await client.getTransactionCount({ address: visitorAddress }), 0);
        assert(!await client.getCode({ address: visitorAddress }));
      }
    }
    output({ stage: "WEBSITE_VERIFIED", releases: 3, sameSupply: true, sameIdentity: true,
      registrationClosed: true, login: true, additionalTransactions: 0 });
    if (cfg.borgMaterial) {
      const { verifyOperations } = await import("../../app/scripts/test-borg-operations.mjs");
      // Info: (20270102 - Luphia) 原服務只開既有帳戶，縮短結算期的演練另驗開放試辦註冊時的權限分隔。
      const base = process.argv[3] === "--web-borg-short" ? allowed : existing;
      await verifyOperations(cfg, { visitor, address, allowed: base, website });
      assert.equal(digest(), supply);
      assert.equal(leaks.length, 0);
    }
  } finally {
    await visitor.context().close();
  }
}
