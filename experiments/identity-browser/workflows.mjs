import { chromium } from "playwright-core";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createPublicKey, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { constants, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { credential, install, localPort, runServer } from "./browser-fixtures.mjs";

const hex = () => randomBytes(32).toString("hex");
const click = (page, name) => page.getByRole("button", { name, exact: true }).click();
const confirm = (page, name) => click(page.getByTestId("confirm-dialog"), name);
const snap = async (p, name) => {
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, name + " horizontal overflow");
  if (process.env.SYNTHETIC_SCREENSHOTS) await p.screenshot({ path: join(process.env.SYNTHETIC_SCREENSHOTS, name + ".png") });
};

async function login(page, issuer) {
  await page.goto(issuer + "/start?next=%2Fprivate");
  await click(page, "以此裝置的 Passkey 登入");
  await page.waitForURL(issuer + "/private");
  await page.getByTestId("terms-read").check();
  await page.getByTestId("terms-accept").click();
  await click(page, "以 Passkey 登記通訊裝置");
  await confirm(page, "登記這台裝置");
  await page.getByText(/已綁定目前裝置/).waitFor();
}

async function trust(page) {
  const code = await page.locator("code").filter({ hasText: /^[0-9A-F]{8} / }).innerText();
  await click(page, "核對安全碼");
  await page.getByTestId("confirm-text").fill(code.slice(-8));
  await confirm(page, "確認這台裝置");
  await page.getByText(/等待對方確認後|雙方已確認同一組安全碼/).waitFor();
  return code;
}

test("隔離的兩台虛擬裝置核對安全碼、收送密文、簽訂及查驗純文字文件", async t => {
  const cwd = process.cwd();
  assert(existsSync(resolve(".next/standalone/server.js")), "需先建置 standalone");
  const root = mkdtempSync(join(tmpdir(), "cafeca-workflows-"));
  t.after(() => { process.chdir(cwd); rmSync(root, { recursive: true, force: true }); });
  const copy = { recursive: true, mode: constants.COPYFILE_FICLONE,
    filter: p => !/^(\.env.*|data|data-next|migration-control)$/.test(basename(p)) };
  cpSync(".next/standalone", root, copy);
  cpSync(".next/static", join(root, ".next/static"), copy);
  cpSync("public", join(root, "public"), copy);
  cpSync("content", join(root, "content"), copy);
  const port = await localPort();
  const issuer = "http://localhost:" + port;
  const cli = (file, ...args) => spawnSync(process.execPath, ["--conditions", "react-server", "--import", "tsx", "scripts/" + file + ".mts", ...args],
    { cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: root, NODE_ENV: "test" }, timeout: 15000 });
  const keys = mkdtempSync(join(tmpdir(), "cafeca-doc-cli-"));
  t.after(() => rmSync(keys, { recursive: true, force: true }));
  const dest = join(keys, "document");
  assert.equal(cli("document-keys", dest).status, 0);
  assert.notEqual(cli("document-keys", dest).status, 0);
  const pem = join(dest, "document-public.pem"), config = join(dest, "document.env");
  assert.equal(statSync(config).mode & 0o777, 0o600);
  const publicKey = createPublicKey(readFileSync(pem));
  const fixture = Object.fromEntries(readFileSync(config, "utf8").trim().split("\n").map(x => x.split("=")));
  const env = { CALOUD_ENV: "", CAFECA_BACKGROUND_JOBS: "off", CAFECA_MODE: "development", KEY_BACKEND: "local", PUBLIC_ORIGIN: issuer,
    HOSTNAME: "127.0.0.1", PORT: port, SESSION_SECRET: hex(), NEXT_TELEMETRY_DISABLED: "1",
    ...fixture,
    RPC_URL: "http://127.0.0.1:1", CAFECA_DEPLOYMENT: JSON.stringify({ chainId: 31337, deployed: true,
      factory: "0x" + "1".repeat(40), accountImpl: "0x" + "2".repeat(40), keyring: "0x" + "3".repeat(40) }) };
  for (const k of Object.keys(process.env)) if (/^(CAFECA_|BORG_|NEXT_LOGIN_|PKCS11_|CALOUD_|KEY_BACKEND)/.test(k)) delete process.env[k];
  Object.assign(process.env, env);
  const { rootKeyIdOf, predictAccount } = await import("../../app/src/server/passkey-auth/identities.ts");
  const { update } = await import("../../app/src/server/store.ts");
  const { verifyPacket } = await import("../../app/src/server/document-evidence.ts");
  process.chdir(root);
  const people = [credential(), credential()], backup = credential();
  const addresses = [];
  await update(s => {
    s.identities = {};
    s.identityKeys = {};
    for (const { pub: { qx, qy, credentialId } } of people) {
      const keyId = rootKeyIdOf(qx, qy), rpIdHash = "0x" + createHash("sha256").update("localhost").digest("hex");
      const account = predictAccount("0x" + "1".repeat(40), "0x" + "2".repeat(40), qx, qy);
      addresses.push(account);
      const id = account.toLowerCase();
      s.identities[id] = { id, rootKeyId: keyId, factoryKind: "v2", createdAt: Date.now(), source: "register" };
      s.identityKeys[id] = { [keyId]: { qx, qy, rpIdHash, keyClass: 1, credentialId, addedAt: 1, source: "register" } };
    }
    const { qx, qy, credentialId } = backup.pub;
    const rpIdHash = "0x" + createHash("sha256").update("localhost").digest("hex");
    s.identityKeys[addresses[0].toLowerCase()][rootKeyIdOf(qx, qy)] = {
      qx, qy, rpIdHash, credentialId, keyClass: 1, addedAt: Date.now(), source: "register", label: "備用憑證" };
    const entity = "0x" + "c".repeat(40), ubn = "12345678", txHash = "0x" + hex();
    s.entities = { [entity]: { entity, creator: addresses[1], verified: { ubn, txHash, name: "測試企業" },
      monitor: { lastCheck: Date.now(), status: "ok" },
      application: { id: "case", ubn, applicant: addresses[1], status: "approved", review: { decision: "approved" }, result: { txHash },
        authority: { digest: hex(), expiresAt: Date.now() + 86400_000, manageAgents: true } } } };
    s.aiAgents = { agt_demo: { id: "agt_demo", entity, name: "合成助理", purpose: "訂單提醒", scopes: ["notify", "chat"],
      status: "active", secretRotatedAt: Date.now() } };
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true,
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] });
  t.after(() => browser.close());
  const a = await install(browser, people[0], issuer, assert.fail, { width: 1400, height: 940 });
  const b = await install(browser, people[1], issuer, assert.fail, { width: 390, height: 844 });
  for (const p of [a,b]) {
    p.on("pageerror", e => t.diagnostic("頁面例外 " + e.name + " " + e.message.slice(0,120)));
    p.on("response", r => { if (r.status() >= 400 && !r.url().endsWith("/api/rpc")) t.diagnostic(r.status() + " " + new URL(r.url()).pathname); });
  }
  await runServer(root, env, async () => {
    for (const [i,p] of [a,b].entries()) {
      await p.goto(issuer);
      await snap(p, i ? "home-mobile" : "home-desktop");
      await click(p, "企業覆核");
      await p.getByText("海嶼設計").waitFor();
      await snap(p, i ? "mobile" : "desktop");
      await click(p, "模擬停止");
      await p.getByText("不開工").waitFor();
      await login(p, issuer);
    }
    await a.locator("summary").filter({ hasText: "聯絡邀請" }).click();
    await a.getByPlaceholder("@代稱 或 0x…").fill(addresses[1]);
    await click(a, "核對並邀請");
    await confirm(a, "送出");
    await a.getByText("已送出邀請").waitFor();
    await b.locator("summary").filter({ hasText: "聯絡邀請" }).click();
    await click(b, "接受");
    await confirm(b, "接受");
    await b.getByLabel("選擇對方").selectOption(addresses[0]);
    await click(a, "重新整理");
    await a.getByLabel("選擇對方").selectOption(addresses[1]);
    assert.equal(await trust(a), await trust(b));
    await click(a, "重新整理");
    const secret = "合成裝置測試-" + hex();
    await a.getByLabel("私人文字訊息").fill(secret);
    await click(a, "加密送出");
    await a.getByText(secret).waitFor();
    await click(b, "更新");
    await b.getByText(secret).waitFor();
    assert(!readFileSync(join(root, "data/store.json"), "utf8").includes(secret));
    await b.getByLabel("私人文字訊息").scrollIntoViewIfNeeded();
    await snap(b, "private");
    await a.goto(issuer + "/documents");
    await click(a, "新增文件");
    await a.getByLabel("相對人").selectOption(addresses[1]);
    await a.getByLabel("文件名稱").fill("合成服務合約");
    await a.getByLabel("總額").fill("2500");
    await a.getByLabel("合約全文").fill("合成全文，僅供本機測試");
    await a.locator('input[type=file]').setInputFiles({ name: "sample.txt", mimeType: "text/plain", buffer: Buffer.from("合成條款附件") });
    await a.getByText(/1. sample.txt/).waitFor();
    await click(a, "建立定稿並閱讀");
    await a.getByText("合成條款附件").waitFor();
    await a.getByLabel(/我已閱讀本版/).check();
    await click(a, "簽署文件 · 第 1 版");
    await confirm(a, "以 Passkey 確認");
    await a.getByText("確認本次簽署").waitFor({ state: "hidden" });
    await b.goto(issuer + "/documents");
    await b.getByText("合成服務合約").click();
    await b.getByText("合成條款附件").waitFor();
    await snap(b, "document");
    await b.getByLabel(/我已閱讀本版/).check();
    await click(b, "相對人同意簽約 · 第 1 版");
    await confirm(b, "以 Passkey 確認");
    const link = await b.getByText("下載簽署證據包").getAttribute("href");
    const packet = await (await b.request.get(issuer + link)).json();
    assert(verifyPacket(packet, publicKey, issuer));
    const file = join(keys, "agreement.json");
    writeFileSync(file, JSON.stringify(packet), { mode: 0o600 });
    const verified = cli("verify-document", file, pem, issuer);
    assert.equal(verified.status, 0);
    assert.equal(JSON.parse(verified.stdout).status, "verified");
    assert.equal(cli("verify-document", file, pem, "https://other.example").status, 1);
    const changed = structuredClone(packet);
    changed.receipt.manifest.text += "變更";
    writeFileSync(file, JSON.stringify(changed));
    assert.equal(cli("verify-document", file, pem, issuer).status, 1);
    assert.equal(packet.receipt.manifest.attachments[0].text, "合成條款附件");
    assert(!readFileSync(join(root, "data/store.json"), "utf8").includes("合成條款附件"));
    await a.goto(issuer + "/agent/agt_demo");
    await a.getByTestId("agent-connect").waitFor();
    assert(await a.getByTestId("agent-connect").isDisabled());
    await a.getByTestId("scope-chat").click();
    await a.getByTestId("agent-connect").click();
    await confirm(a, "以 Passkey 授權");
    await a.getByTestId("agent-connected").waitFor();
    const connections = async page => (await (await page.request.get(issuer + "/api/agents/connections")).json()).connections;
    assert.deepEqual((await connections(a))[0].scopes, ["chat"]);
    const spare = await install(browser, backup, issuer, assert.fail, { width: 390, height: 844 });
    await spare.goto(issuer + "/start?next=%2Fsecurity");
    await click(spare, "以此裝置的 Passkey 登入");
    await spare.waitForURL(issuer + "/security");
    await a.goto(issuer + "/private");
    await a.getByText(/已綁定目前裝置/).waitFor();
    const sessions = spare.getByTestId("active-sessions");
    await sessions.locator("summary").click();
    await click(sessions, "登出");
    await confirm(spare, "結束這次登入");
    await sessions.getByText("有效登入（1）").waitFor();
    assert.equal((await a.request.get(issuer + "/api/documents")).status(), 401);
    await a.bringToFront();
    const unlock = a.getByRole("button", { name: "以 Passkey 解鎖", exact: true });
    const refresh = a.getByRole("button", { name: "重新整理", exact: true });
    if (await refresh.isVisible()) await refresh.click({ timeout: 1000 }).catch(() => unlock.waitFor());
    await unlock.click();
    await a.getByText(/已綁定目前裝置/).waitFor();
    assert.equal((await a.request.get(issuer + link)).status(), 200);
    assert.equal((await connections(a))[0].status, "active");
    await click(spare, "掛失");
    await confirm(spare, "掛失並停止登入");
    await spare.getByText("已掛失", { exact: true }).waitFor();
    const records = await (await spare.request.get(issuer + "/api/identity/protection")).json();
    assert.deepEqual(records.events.slice(0, 2).map(e => e.kind), ["security.loss", "security.logout"]);
    assert.equal(new Set(records.events.map(e => e.ref)).size, records.events.length);
    assert.equal(records.events.filter(e => e.kind === "security.loss").length, 1);
    const history = spare.getByTestId("approval-history");
    await history.locator("summary").click();
    assert.equal(await history.count(), 1);
    assert.equal(await history.evaluate(d => d.querySelectorAll("ol").length), 1);
    await history.locator("ol").waitFor();
    await history.scrollIntoViewIfNeeded();
    await snap(spare, "loss-mobile");
    const labels = await history.locator("li > span:first-child").allTextContents();
    assert.deepEqual(labels.slice(0, 2), ["掛失裝置憑證", "結束其他登入"]);
    assert.equal(labels.length, records.events.length);
    assert.equal((await a.request.get(issuer + "/api/documents")).status(), 401);
    assert.equal((await a.request.get(issuer + "/api/private")).status(), 401);
    assert.equal((await connections(spare))[0].status, "revoked");
    const privateStatus = await (await b.request.get(issuer + "/api/private")).json();
    assert.equal(privateStatus.peers[0].endpoint, null);
    assert.equal((await b.request.get(issuer + link)).status(), 200);
    assert.equal((await spare.request.get(issuer + link)).status(), 200);
    await t.test("節點離線時新裝置先證明持有 Passkey，舊裝置核准後能登入，移除即停權", async () => {
      const fresh = await install(browser, null, issuer, assert.fail, { width: 390, height: 844 });
      await fresh.goto(issuer + "/link");
      await fresh.getByLabel(/裝置名稱/).fill("合成新裝置");
      await click(fresh, "建立 Passkey");
      const qr = await fresh.getByTestId("pair-link").innerText();
      const code = (await fresh.getByTestId("device-code").innerText()).replace(/\s/g, "");
      const id = new URL(qr).searchParams.get("s");
      assert(id);
      await b.goto(issuer + "/security");
      await b.getByPlaceholder(/或貼上配對連結/).fill(qr);
      await click(b, "開啟");
      await b.getByTestId("pair-code").fill(code === "000000" ? "111111" : "000000");
      assert(await b.getByRole("button", { name: "核准加入裝置" }).isDisabled());
      await b.getByTestId("pair-code").fill(code);
      await click(b, "核准加入裝置");
      await fresh.waitForURL(issuer + "/id");
      assert.equal((await b.request.get(issuer + "/api/link?id=" + id)).status(), 404);
      await click(fresh, "以 Passkey 解鎖");
      await fresh.getByText("解鎖身分", { exact: true }).waitFor({ state: "hidden" });
      const proof = await (await fresh.request.get(issuer + "/api/identity/me")).json();
      assert.equal(proof.address, addresses[1]);
      await b.reload();
      const row = b.getByRole("listitem").filter({ hasText: "合成新裝置" }).filter({ has: b.getByRole("button", { name: "移除", exact: true }) });
      await click(row, "移除");
      await confirm(b, "移除這把憑證");
      await b.getByText("已停用", { exact: true }).waitFor();
      assert.equal((await fresh.request.get(issuer + "/api/identity/me")).status(), 401);
    });
  });
});
