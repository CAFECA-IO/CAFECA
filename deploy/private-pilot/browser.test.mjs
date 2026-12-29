import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createServer } from "node:https";
import { request } from "node:http";
import { once } from "node:events";
import { basename, join, resolve } from "node:path";
import { constants, cpSync, lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { mergeInstitutions } from "../../app/sdk/acceptance.ts";
import { acceptanceFixture } from "../../app/src/test/acceptance.ts";
import { origin } from "../../app/src/test/station.ts";
import { hash } from "../../app/src/server/federation/vault.ts";
import { predictAccount, rootKeyIdOf } from "../../app/src/server/passkey-auth/identities.ts";
import { update } from "../../app/src/server/store.ts";
import { credential, localPort, runServer } from "../../experiments/identity-browser/browser-fixtures.mjs";

const requireBrowser = createRequire(new URL("../../experiments/identity-browser/package.json", import.meta.url));
const { chromium } = requireBrowser("playwright-core");
const { gateDigest, token, serverFor } = await import(pathToFileURL(resolve(process.env.PILOT_TEST_RUNTIME)).href);

// Info: (20261229 - Luphia) 讓每次 303 轉址都經過本機 HTTPS。只在本輪無頭瀏覽器信任這把短期公鑰，不寫入系統信任庫。
async function proxy(t, sites, observe) {
  const names = ["pilot.example", "one.example", "two.example"];
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const key = privateKey.export({ type: "pkcs8", format: "pem" });
  const fingerprint = createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("base64");
  const cert = execFileSync("openssl", ["req", "-x509", "-new", "-days", "1", "-key", "/dev/stdin",
    "-subj", "/CN=pilot.example", "-addext", "subjectAltName=" + names.map(n => "DNS:" + n).join(",")],
    { input: key, stdio: ["pipe", "pipe", "pipe"] });
  const tls = createServer({ key, cert }, (req, res) => {
    const host = req.headers.host;
    const target = sites.get(host);
    if (!names.includes(host) || !target || !req.url.startsWith("/") || req.url.startsWith("//") ||
        !/^http:\/\/127\.0\.0\.1:\d+$/.test(target)) {
      res.writeHead(421); res.end(); return;
    }
    const upstream = request(target, { method: req.method, path: req.url, headers: { ...req.headers,
      "x-forwarded-host": host, "x-forwarded-proto": "https" } }, answer => {
      observe(req, answer);
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    upstream.on("error", () => { res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });
  tls.listen(0, "127.0.0.1");
  await once(tls, "listening");
  t.after(() => { tls.closeAllConnections(); tls.close(); });
  const rules = names.map(name => "MAP " + name + " 127.0.0.1:" + tls.address().port);
  return ["--disable-background-networking", "--no-proxy-server", "--ignore-certificate-errors-spki-list=" + fingerprint,
    "--host-resolver-rules=" + [...rules, "MAP * ~NOTFOUND"].join(", ")];
}

// Info: (20261229 - Luphia) 只在沒有正式設定和資料的獨立副本執行。三個 HTTPS 來源全部映射至本機回環。
test("雙站完整瀏覽器流程、三把虛擬 Passkey、重登、取消、下載及比對", { timeout: 140_000 }, async t => {
  const cwd = process.cwd();
  assert.ok(cwd.endsWith("/app") && origin === "https://pilot.example" &&
    !readdirSync(cwd).some(n => n === "data" || n.startsWith(".env") || n === "migration-control"));
  const native = globalThis.fetch;
  const keys = [credential(), credential(), credential()];
  const ids = keys.map(({ pub: k }) =>
    predictAccount("0x" + "1".repeat(40), "0x" + "2".repeat(40), k.qx, k.qy).toLowerCase());
  const { approve, signed, clients, node, draft } = await acceptanceFixture(t, ids);
  const root = process.cwd();
  assert.ok(basename(root).startsWith("cafeca-test-"));
  t.after(() => process.chdir(cwd));
  const copy = { recursive: true, mode: constants.COPYFILE_FICLONE,
    filter: path => !/^(\.env.*|data|data-next|deployments|content|migration-control)$/.test(basename(path)) };
  cpSync(join(cwd, ".next/standalone"), root, copy);
  cpSync(join(cwd, ".next/static"), join(root, ".next/static"), copy);
  cpSync(join(cwd, "public"), join(root, "public"), copy);
  const run = await approve("pilot", signed("pilot"));
  assert.match(run, /^[\w-]{43}$/);
  await update(s => {
    s.identities = {};
    s.identityKeys = {};
    for (const [i, { pub: { qx, qy, credentialId } }] of keys.entries()) {
      const id = ids[i], rootKeyId = rootKeyIdOf(qx, qy);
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
  const port = await localPort(), local = "http://127.0.0.1:" + port;
  const env = {
    ...Object.fromEntries(names.map(k => [k, process.env[k]])), BORG_ENABLED: "0", HOSTNAME: "127.0.0.1", PORT: port,
    CAFECA_BACKGROUND_JOBS: "off", NEXT_TELEMETRY_DISABLED: "1",
    NODE_OPTIONS: "--import=" + new URL("../../experiments/identity-browser/test-node.mjs", import.meta.url).href,
  };
  const stations = [];
  const secrets = [...ids, ...keys.flatMap(({ pub: k }) => [k.qx, k.qy, k.credentialId]), ...clients.map(c => c.secret)];
  for (const [i, c] of clients.entries()) {
    const url = new URL(c.redirect);
    assert.ok(["one.example", "two.example"].includes(url.hostname));
    const code = token(), wrap = token().slice(0, 32), folder = join(root, "rp" + i);
    secrets.push(code, wrap);
    mkdirSync(folder, { mode: 0o700 });
    const server = serverFor({ host: url.host, label: i ? "乙" : "甲", issuer: origin, expires: Date.now() + 600000,
      digest: gateDigest(url.host, code), wrap }, folder);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    stations.push({ server, folder, code, c, base: url.origin, target: "http://127.0.0.1:" + server.address().port });
  }
  const stats = { par: 0, token: 0, status: 0, clean: 0, deny: 0 };
  const raw = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const u = new URL(String(input));
    assert.equal(u.origin, origin);
    if (init?.body) {
      const op = u.pathname.split("/").pop();
      assert.ok(["par", "token", "status"].includes(op));
      stats[op]++;
      if (op === "par") assert.equal(init.body.get("scope"), "openid");
    }
    const response = await native(local + u.pathname + u.search, init);
    if (u.pathname.endsWith("/status")) raw.push(init.body.get("sub"));
    if (u.pathname.endsWith("/token") && response.ok) {
      const { access_token, id_token } = await response.clone().json();
      secrets.push(access_token, id_token);
    }
    return response;
  });
  const errors = [];
  const sites = new Map([[new URL(origin).hostname, local], ...stations.map(s => [new URL(s.base).hostname, s.target])]);
  const args = await proxy(t, sites, (req, res) => {
    const url = new URL(req.url, "https://" + req.headers.host);
    if (url.pathname === "/callback") {
      if (req.headers.referer || secrets.some(s => url.href.includes(s))) errors.push("callback-confidentiality");
      if (url.searchParams.has("error")) stats.deny++;
      if (res.statusCode === 303 && res.headers.location === "/" && res.headers["referrer-policy"] === "no-referrer") stats.clean++;
      else errors.push("callback-redirect");
    }
    if (url.origin !== origin && res.statusCode >= 400 && url.pathname !== "/favicon.ico") {
      t.diagnostic("RP " + url.pathname + " " + res.statusCode);
    }
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true, args });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-TW", serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const counts = [0, 0, 0];
  async function select(index) {
    const key = keys[index];
    await cdp.send("WebAuthn.clearCredentials", { authenticatorId });
    await cdp.send("WebAuthn.addCredential", { authenticatorId, credential: {
      credentialId: Buffer.from(key.pub.credentialId, "base64url").toString("base64"), rpId: new URL(origin).hostname,
      isResidentCredential: true, privateKey: key.key, signCount: counts[index]++, userHandle: randomBytes(16).toString("base64"),
    } });
  }
  page.on("pageerror", () => errors.push("script"));
  page.on("request", req => { if (!sites.has(new URL(req.url()).hostname)) errors.push("external"); });
  const check = async (name, shot) => {
    await page.getByRole("heading", { name, exact: true }).waitFor();
    assert.ok(!page.url().includes("?"));
    assert.ok(![...secrets, ...raw].some(item => (typeof item !== "string" || item.length < 20)));
    const html = await page.content();
    assert.ok(![...secrets, ...raw].some(v => html.includes(v)));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (shot && process.env.PILOT_TEST_PICTURES) {
      const dir = process.env.PILOT_TEST_PICTURES;
      assert.ok(lstatSync(dir).isDirectory());
      await page.screenshot({ path: join(dir, shot + ".png"), fullPage: true });
    }
  };
  const enter = (name, value) => page.locator('[name="' + name + '"]').fill(value);
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const reports = [];
  await runServer(root, env, async () => {
    for (const [i, s] of stations.entries()) {
      node(true);
      await page.setViewportSize(i ? { width: 1120, height: 780 } : { width: 390, height: 844 });
      await page.goto(s.base);
      await check("輸入本站進入碼", "enter-" + i);
      await enter("code", s.code);
      await click("進入驗收站");
      await check("連結這家機構", "enroll-" + i);
      await enter("client", s.c.clientId);
      await enter("secret", s.c.secret);
      await click("加密儲存");
      await check("準備三個驗收身分", "run-" + i);
      await enter("run", run);
      await click("開始驗收");
      let abandoned;
      if (i === 0) {
        await check("用測試身分 A 登入");
        await click("前往 CAFECA 登入");
        await page.getByRole("button", { name: "用 Passkey 確認登入", exact: true }).waitFor();
        abandoned = page.url();
        await page.goBack();
        await check("請回到 CAFECA", "return");
        await click("結束這次請求");
        await check("重新開始本輪驗收");
        await click("從 A 重新開始");
        await check("用測試身分 A 登入");
      }
      for (const [j, index] of [0, 1, 2, 0, 0].entries()) {
        node(true);
        const allow = j !== 4;
        await check(allow ? "用測試身分 " + "ABC"[index] + " 登入" : "取消這次登入", "check-" + i + "-" + j);
        await select(index);
        await click(allow ? "前往 CAFECA 登入" : "前往 CAFECA 取消登入");
        const yes = page.getByRole("button", { name: "用 Passkey 確認登入", exact: true });
        await yes.waitFor();
        assert.ok(page.url() !== abandoned);
        assert.equal(new URL(page.url()).origin, origin);
        const html = await page.content();
        assert.ok(![...secrets, ...raw].some(v => html.includes(v)));
        const returned = page.waitForURL(s.base + "/");
        await (allow ? yes : page.getByRole("button", { name: "取消並返回網站" })).click();
        await returned;
      }
      await check("本站驗收摘要已備妥", "result-" + i);
      const downloaded = page.waitForEvent("download");
      await click("下載本站摘要");
      const download = await downloaded;
      assert.equal(download.suggestedFilename(), "station-" + (i ? "b" : "a") + ".json");
      const file = readFileSync(await download.path(), "utf8");
      assert.ok(![...secrets, ...raw].some(v => file.includes(v)));
      reports.push(JSON.parse(file));
      await download.delete();
      const sealed = readdirSync(s.folder);
      assert.deepEqual(sealed.sort(), ["institution.sealed", "packet.sealed", "run.sealed"]);
      for (const name of sealed) {
        const bytes = readFileSync(join(s.folder, name));
        assert.ok(![...secrets, ...raw, run, s.c.clientId].some(v => bytes.includes(v)));
      }
      await click("離開本站");
      await check("輸入本站進入碼");
    }
    const reference = { issuer: origin, scope: "openid", pilot: run, parties: draft.parties };
    const summary = mergeInstitutions(reference, reports);
    assert.equal(summary.checks.consent, 8);
    assert.equal(summary.checks.accountsDistinct, 6);
    assert.equal(summary.checks.sameAccount, 2);
    assert.equal(Object.keys(summary.checks).length, 10);
    assert.equal(summary.outstanding.length, 22);
    assert.equal(new Set(raw).size, 6);
    assert.equal(raw[0], raw[3]);
    assert.equal(raw[4], raw[7]);
    assert.throws(() => mergeInstitutions(reference, [reports[0], reports[0]]));
    assert.throws(() => mergeInstitutions({ ...reference, pilot: token() }, reports));
    assert.deepEqual(stats, { par: 11, token: 8, status: 8, clean: 10, deny: 2 });
    assert.deepEqual(errors, []);
    t.diagnostic("兩站共 10 次回呼清理、8 次授權、2 次取消、6 個相異代號。另有 1 次返回後放棄，合成 SDK 核對 10 項。");
  });
});
