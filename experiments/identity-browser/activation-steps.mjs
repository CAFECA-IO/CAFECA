import assert from "node:assert/strict";
import { install } from "./browser-fixtures.mjs";

// Info: (20261228 - Luphia) 一般開站及專用鏈部署共用網站操作。所有瀏覽器請求只允許本機臨時服務。
export function activationSteps(issuer) {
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
      }).catch(() => null);
      if (!response) return route.abort("connectionfailed");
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
    await id(page, "current-task").waitFor();
    assert.ok((await session(page)).staff);
  }

  async function approve(page, keys) {
    await go(page, "/admin/activation");
    await id(page, "key-version").waitFor();
    assert.equal(await page.getByRole("combobox", { name: /操作/ }).count(), 0);
    assert.equal(await page.getByRole("navigation", { name: "管理後台" }).count(), 0);
    assert.equal(await page.getByRole("listitem").filter({ hasText: "私密目錄" }).getAttribute("aria-current"), "step");
    await id(page, "key-version").fill(keys);
    await id(page, "activation-preview").click();
    await id(page, "activation-approve").waitFor();
    const reason = page.getByLabel(/操作原因/);
    if (await reason.count()) await reason.fill("合成站台目錄查核");
    const call = page.waitForResponse(r => r.url() === issuer + "/api/admin/activation" && r.request().method() === "POST");
    await id(page, "activation-approve").click();
    const response = await call;
    assert.equal(response.status(), 200);
    return (await response.json()).approved;
  }
  return { api, id, go, button, session, status, isolated, enroll, invite, login, approve };
}
