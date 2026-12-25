import assert from "node:assert/strict";
import { constants, cpSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { beginLogin, finishLogin, currentLogin } from "../../app/sdk/cafeca-private.ts";
import { exerciseLogin } from "../../app/sdk/acceptance.ts";
import { acceptanceFixture } from "../../app/src/test/acceptance.ts";
import { origin } from "../../app/src/test/station.ts";
import { hash } from "../../app/src/server/federation/vault.ts";
import { predictAccount, rootKeyIdOf } from "../../app/src/server/passkey-auth/identities.ts";
import { update } from "../../app/src/server/store.ts";
import { credential, install, localPort, runServer } from "./browser-fixtures.mjs";

test("雙站私密登入在隔離 HTTPS 來源以三把會員 Passkey 同意、拒絕、複查及停發", { timeout: 120000 }, async t => {
  const cwd = process.cwd();
  const port = await localPort();
  const local = "http://127.0.0.1:" + port;
  const native = globalThis.fetch;
  const keys = [credential(), credential(), credential()];
  const ids = keys.map(({ pub: k }) =>
    predictAccount("0x" + "1".repeat(40), "0x" + "2".repeat(40), k.qx, k.qy).toLowerCase());
  const { approve, signed, clients, node } = await acceptanceFixture(t, ids);
  const root = process.cwd();
  t.after(() => process.chdir(cwd));
  const copy = { recursive: true, mode: constants.COPYFILE_FICLONE,
    filter: p => !/^(\.env.*|data|data-next|deployments|content|migration-control)$/.test(basename(p)) };
  cpSync(join(cwd, ".next/standalone"), root, copy);
  cpSync(join(cwd, ".next/static"), join(root, ".next/static"), copy);
  cpSync(join(cwd, "public"), join(root, "public"), copy);
  await approve("pilot", signed("pilot"));
  await update(s => {
    s.identities = {};
    s.identityKeys = {};
    for (const [i, { pub: { qx, qy, credentialId } }] of keys.entries()) {
      const id = ids[i];
      const rootKeyId = rootKeyIdOf(qx, qy);
      s.identities[id] = { id, rootKeyId, factoryKind: "v2", createdAt: 1, source: "register" };
      s.identityKeys[id] = { [rootKeyId]: {
        qx, qy, rpIdHash: "0x" + hash(new URL(origin).hostname), keyClass: 1, credentialId, addedAt: 1, source: "register",
      } };
    }
  });
  const names = ["CAFECA_MODE", "CALOUD_ENV", "CALOUD_ORIGIN", "PUBLIC_ORIGIN", "CALOUD_COMMIT", "CAFECA_STATION", "CAFECA_BORG_NODE",
    "CAFECA_KEY_VERSION", "CAFECA_FEDERATION", "CAFECA_IDENTITY_VAULT_KEY", "CAFECA_RECORD_SECRET", "LOGIN_SIGNING_KEY",
    "DISCLOSURE_SIGNING_KEY", "CRON_SECRET", "KEY_BACKEND", "CAFECA_RELEASE", "CAFECA_ACCEPTANCE_SIGNER",
    "CAFECA_WORKER_SIGNER", "CAFECA_CONTRACT_SIGNER", "BORG_CHAIN_ID", "CAFECA_PEER_PROOF", "SESSION_SECRET"];
  const env = {
    ...Object.fromEntries(names.map(k => [k, process.env[k]])), BORG_ENABLED: "0", HOSTNAME: "127.0.0.1", PORT: port,
    CAFECA_BACKGROUND_JOBS: "off", NEXT_TELEMETRY_DISABLED: "1", NODE_OPTIONS: "--import=" + new URL("./test-node.mjs", import.meta.url).href,
  };
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true,
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] });
  t.after(() => browser.close());
  const pages = await Promise.all(keys.map(key => install(browser, key, origin, assert.fail, { width: 390, height: 844 })));
  const callbacks = new Map();
  const privateFields = [...ids, ...keys.flatMap(({ pub: k }) => [k.qx, k.qy, k.credentialId]), ...clients.map(c => c.secret)];
  for (const page of pages) {
    await page.route("**/*", async route => {
      const req = route.request(), url = new URL(req.url());
      if (clients.some(c => c.redirect === url.origin + url.pathname)) {
        callbacks.set(page, { href: url.href, referrer: req.headers().referer });
        return route.fulfill({ body: "test callback", contentType: "text/plain" });
      }
      if (url.origin !== origin) return route.abort();
      const response = await route.fetch({ url: local + url.pathname + url.search,
        headers: { ...await req.allHeaders(), host: url.host }, maxRedirects: 0 });
      return route.fulfill({ response });
    });
  }
  const runners = clients.map(institution => ({
    institution,
    async authorize(url, label, allow) {
      node(true);
      const page = pages["ABC".indexOf(label)];
      callbacks.delete(page);
      const response = await page.goto(url);
      assert.equal(response.headers()["referrer-policy"], "no-referrer");
      const yes = page.getByRole("button", { name: "用 Passkey 確認登入", exact: true });
      await yes.waitFor();
      const html = await page.content();
      assert.ok(!privateFields.some(value => html.includes(value)));
      const wait = page.waitForURL(institution.redirect + "**");
      await (allow ? yes : page.getByRole("button", { name: "取消並返回網站" })).click();
      await wait;
      const result = callbacks.get(page);
      assert.equal(result.referrer, undefined);
      assert.ok(!privateFields.some(value => result.href.includes(value)));
      return result.href;
    },
  }));
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, origin);
    const response = await native(local + url.pathname + url.search, init);
    if (!response.ok) {
      const code = (await response.clone().json().catch(() => ({}))).error;
      t.diagnostic(url.pathname + " " + response.status + " " + (/^[a-z_]+$/.test(code) ? code : "unknown"));
    }
    return response;
  });
  await runServer(root, env, async () => {
    const health = await (await native(local + "/api/rpc/health")).json();
    assert.equal(health.status, "ready");
    assert.equal(health.stable, true);
    const summary = await exerciseLogin(runners, "openid");
    assert.equal(summary.checks.consent, 8);
    assert.equal(summary.checks.deny, 2);
    assert.equal(summary.checks.accountsDistinct, 6);
    assert.ok(summary.outstanding.length > 0);
    assert.ok(!privateFields.some(value => JSON.stringify(summary).includes(value)));
    const c = runners[0].institution;
    await assert.rejects(beginLogin(c, { l2: true }));
    const { url, attempt } = await beginLogin(c);
    const callback = await runners[0].authorize(url, "A", true);
    const login = await finishLogin(c, callback, async state => state === attempt.state ? attempt : null);
    assert.equal(await currentLogin(c, login.sub, login.access), true);
    node(false);
    assert.equal(await currentLogin(c, login.sub, login.access).catch(() => false), false);
    await assert.rejects(beginLogin(c));
    t.diagnostic("兩家測試機構、八次同意、兩次取消、六個相異代號，另驗證未核准範圍與失去同步佐證");
  });
});
