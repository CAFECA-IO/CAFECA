import { chromium } from "playwright-core";
import { test } from "node:test";
import assert from "node:assert/strict";
import { credential, install, localPort, runServer } from "./browser-fixtures.mjs";
import { createHash, randomBytes } from "node:crypto";
import { constants, cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const hex = () => randomBytes(32).toString("hex");
const opaque = () => randomBytes(32).toString("base64url");
const sha = (v) => createHash("sha256").update(v).digest();

test("standalone 隔離站保留會員及管理員兩把原 Passkey，兩次換鑰後舊工作階段皆失效", async (t) => {
  const original = process.cwd();
  assert(existsSync(resolve(".next/standalone/server.js")), "請先在 app 以 CAFECA_STANDALONE=1 建置");
  const root = mkdtempSync(join(tmpdir(), "cafeca-browser-"));
  t.after(() => {
    process.chdir(original);
    rmSync(root, { recursive: true, force: true });
  });
  // Info: (20261222 - Luphia) 只讀建置輸出，絕不向原站、使用中的瀏覽器或原始資料卷寫入。
  const copy = { recursive: true, mode: constants.COPYFILE_FICLONE,
    filter: (p) => !/^(\.env.*|data|data-next|migration-control)$/.test(basename(p)) };
  cpSync(".next/standalone", root, copy);
  cpSync(".next/static", join(root, ".next/static"), copy);
  cpSync("public", join(root, "public"), copy);
  const port = await localPort();
  const issuer = "http://localhost:" + port;
  const env = { CAFECA_BACKGROUND_JOBS: "off", BORG_ENABLED: "0", KEY_BACKEND: "local", PUBLIC_ORIGIN: issuer, SESSION_SECRET: hex(), RPC_URL: "http://127.0.0.1:1",
    CAFECA_FEDERATION: "private", CAFECA_MODE: "development", CAFECA_IDENTITY_VAULT_KEY: hex(), CAFECA_RECORD_SECRET: hex(),
    LOGIN_SIGNING_KEY: hex(), DISCLOSURE_SIGNING_KEY: hex(), HOSTNAME: "127.0.0.1", PORT: port,
    NEXT_TELEMETRY_DISABLED: "1", CAFECA_DEPLOYMENT: JSON.stringify({ chainId: 31337, deployed: true,
      factory: "0x" + "1".repeat(40), accountImpl: "0x" + "2".repeat(40), keyring: "0x" + "3".repeat(40) }) };
  for (const k of Object.keys(process.env)) if (/^(CAFECA_|BORG_|NEXT_LOGIN_|PKCS11_|CALOUD_|KEY_BACKEND)/.test(k)) delete process.env[k];
  Object.assign(process.env, env);
  const { initialize, hash, saveDirectory, vaultKey } = await import("../../app/src/server/federation/vault.ts");
  const { rootKeyIdOf, predictAccount } = await import("../../app/src/server/passkey-auth/identities.ts");
  const { read, update } = await import("../../app/src/server/store.ts");
  const { verifyLogin } = await import("../../app/sdk/cafeca-private.ts");
  const { rotateIdentityData, rotationPacket, temporaryKeys, verifyRotationPacket } =
    await import("../../app/src/server/rotation/identity-rotation.ts");
  process.chdir(root);
  const user = credential(), admin = credential();
  const { qx, qy, credentialId } = user.pub;
  const account = predictAccount("0x" + "1".repeat(40), "0x" + "2".repeat(40), qx, qy).toLowerCase();
  const keyId = rootKeyIdOf(qx, qy), rpIdHash = "0x" + hash("localhost");
  const clientId = "cl_" + opaque(), secret = opaque(), redirect = "https://shop.example/return";
  const roles = ["admin", "audit"];
  await update(async (s) => {
    s.identities = { [account]: { id: account, rootKeyId: keyId, factoryKind: "v2", createdAt: 1, source: "register" } };
    s.identityKeys = { [account]: { [keyId]: { qx, qy, rpIdHash, keyClass: 1, credentialId, addedAt: 1, source: "register" } } };
    s.staff = { test: { id: "test", name: "測試管理員", passkeys: [{ ...admin.pub, label: "測試", addedAt: 1 }],
      active: true, createdAt: 1, createdBy: "test", roles } };
    const d = await initialize(s, "private");
    d.clients.push({ id: clientId, name: "甲方商店", origin: "https://shop.example", redirect, secretHash: hash(secret),
      revision: 1, login: "A", evidence: "test-case", verifiedAt: Date.now(), active: true });
    saveDirectory(s, d);
  });
  const api = async (op, form) => {
    const r = await fetch(issuer + "/api/federation/" + op, form && { method: "POST",
      headers: { authorization: "Basic " + Buffer.from(clientId + ":" + secret).toString("base64") }, body: new URLSearchParams(form) });
    assert(r.ok, op + " " + r.status);
    return r.json();
  };
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true,
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] });
  t.after(() => browser.close());
  let callback, referer, customer, access;
  const adminPage = await install(browser, admin, issuer, assert.fail, { width: 1360, height: 920 });
  const page = await install(browser, user, issuer, (u, ref) => { callback = u; referer = ref; }, { width: 390, height: 844 });
  for (let round = 0; round <= 2; round++) {
    if (round) {
      const source = { vault: vaultKey(), record: env.CAFECA_RECORD_SECRET, session: env.SESSION_SECRET };
      const target = temporaryKeys();
      const s = await read();
      const { projection } = await rotateIdentityData(s, { source, target, documents: [], origins: [new URL(redirect).origin] });
      const changed = verifyRotationPacket(s, rotationPacket(s, projection, target), target);
      await update((raw) => Object.assign(raw, changed));
      Object.assign(env, { SESSION_SECRET: target.session, CAFECA_RECORD_SECRET: target.record,
        CAFECA_IDENTITY_VAULT_KEY: target.vault.toString("hex"), LOGIN_SIGNING_KEY: hex(), DISCLOSURE_SIGNING_KEY: hex() });
      Object.assign(process.env, env);
    }
    await runServer(root, env, async () => {
      for (const [path, code] of [["/.well-known/openid-configuration", 200], ["/.well-known/cafeca-configuration", 200],
        ["/dl/auth", 410], ["/dl/sign", 410], ["/sdk/cafeca-connect.js", 410],
        ["/admin/migration", 404], ["/api/admin/migrations", 404], ["/api/migration/enroll", 404], ["/api/channel", 410], ["/api/kyc/credential", 410]]) {
        const response = await fetch(issuer + path);
        assert.equal(response.status, code);
        if (code === 200) {
          const doc = await response.json();
          assert.equal(doc.issuer, issuer);
          assert.deepEqual(doc.cafeca_modes_supported, ["A"]);
          for (const field of ["chain", "contracts", "channel", "account"]) assert.ok(!(field in doc));
        }
      }
      const member = async () => (await page.request.get(issuer + "/api/auth/me")).json();
      assert.equal((await member()).address, null);
      if (access) assert.deepEqual(await api("status", access), { active: false });
      const staff = async () => (await adminPage.request.get(issuer + "/api/admin/session")).json();
      assert.equal((await staff()).staff, null);
      assert.equal((await staff()).bootstrap, false);
      await adminPage.goto(issuer + "/admin/rp");
      await adminPage.getByTestId("staff-login").click();
      await adminPage.getByText("網站隱私登入", { exact: true }).first().waitFor();
      const signedIn = (await staff()).staff;
      assert.deepEqual(signedIn.roles, roles);
      assert.equal(signedIn.passkeys[0].credentialId, admin.pub.credentialId);
      await adminPage.goto("about:blank");
      for (const approve of round ? [true] : [false, true]) {
        const a = { issuer, clientId, redirect, verifier: opaque(), state: opaque(), nonce: opaque(),
          scope: approve ? "openid" : "openid l2 pairwise_id", expires: Date.now() + 120000 };
        const par = await api("par", { redirect_uri: redirect, client_id: clientId, response_type: "code",
          state: a.state, nonce: a.nonce, scope: a.scope, code_challenge_method: "S256",
          code_challenge: sha(a.verifier).toString("base64url"), mode: "A", action: "login" });
        const url = issuer + "/authorize?" + new URLSearchParams({ client_id: clientId, request_uri: par.request_uri });
        if (round === 2) await page.addInitScript((w) => {
          if (location.hostname === "localhost" && location.pathname === "/authorize") localStorage.setItem("cafeca.wallet.v1", JSON.stringify(w));
        }, { address: account, passkeys: [{ credentialId }] });
        const resp = await page.goto(url, { waitUntil: "networkidle" });
        assert.equal(resp.headers()["referrer-policy"], "no-referrer");
        assert.equal(resp.headers()["x-frame-options"], "DENY");
        await page.getByRole("heading", { name: "登入 甲方商店" }).waitFor();
        const html = await page.content();
        for (const secret of [account, credentialId, qx, keyId]) assert(!html.includes(secret));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        const confirm = page.getByRole("button", { name: round === 2 ? "使用本機錢包的 Passkey" : "用 Passkey 確認登入" });
        assert.equal(await confirm.isEnabled(), approve);
        if (!approve) {
          for (const box of await page.getByRole("checkbox").all()) await box.check();
          assert(await confirm.isEnabled());
        }
        const wait = page.waitForURL("https://shop.example/return**");
        await (approve ? confirm : page.getByRole("button", { name: "取消並返回網站" })).click();
        await wait;
        assert.equal(callback.searchParams.get("state"), a.state);
        assert.equal(callback.searchParams.get("iss"), issuer);
        assert.equal(referer, undefined);
        if (approve) {
          const token = await api("token", { code: callback.searchParams.get("code"), grant_type: "authorization_code",
            code_verifier: a.verifier, redirect_uri: redirect });
          const result = await verifyLogin(token.id_token, token.access_token, a, await api("jwks"));
          customer ??= result.sub;
          assert.equal(result.sub, customer);
          access = { sub: result.sub, access_token: token.access_token };
          assert.deepEqual(await api("status", access), { active: true, sub: customer });
        } else assert.equal(callback.searchParams.get("error"), "access_denied");
        await page.goto(url);
        await page.getByText("無法使用這個登入連結").waitFor();
      }
      // Info: (20261224 - Luphia) 會員站內登入與機構登入各自核准。第二輪保留授權供下次換鑰驗證失效。
      await page.evaluate(() => localStorage.clear());
      await page.goto(issuer + "/start?next=%2Fsecurity");
      await page.getByRole("button", { name: "以此裝置的 Passkey 登入", exact: true }).click();
      await page.waitForURL(issuer + "/security");
      if (!round) {
        await page.getByTestId("terms-read").check();
        await page.getByTestId("terms-accept").click();
      }
      assert.equal((await member()).address.toLowerCase(), account);
      const cancel = page.getByRole("button", { name: "撤回授權", exact: true });
      await cancel.waitFor();
      await page.getByText("https://shop.example", { exact: true }).waitFor();
      if (round !== 1) {
        await cancel.click();
        await cancel.waitFor({ state: "detached" });
        assert.deepEqual(await api("status", access), { active: false });
        assert.deepEqual((await (await page.request.get(issuer + "/api/me/federation")).json()).clients, []);
        assert.equal((await member()).address.toLowerCase(), account);
      }
      await page.evaluate(() => localStorage.clear());
      await page.goto("about:blank");
      t.diagnostic("Passkeys OK, key rotations=" + round);
    });
  }
});
