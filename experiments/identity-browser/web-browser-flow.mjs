import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Info: (20261228 - Luphia) 測試人只在管理頁操作。分別驗證同頁兩把憑證及桌機和行動裝置接續。所有交易都在內部測試鏈驗收。
export async function operate({ site, reader, producer, deploy, sponsor, steps, one, backup, output, leaks }, alive) {
  assert.equal(site.origin, "https://testsite.caloud.tw");
  const { go, id, button, status } = steps;
  const directory = process.env.WEB_SCREENSHOTS === "1" ? mkdtempSync(join(tmpdir(), "web-screens-")) : null;
  const screenshot = async (page, name) => {
    if (directory) await page.screenshot({ path: join(directory, name + ".png"), fullPage: true, animations: "disabled" });
  };
  const expectView = async page => {
    assert.equal(await page.locator('input[type="file"]').count(), 0);
    assert.equal(await id(page, "choose-proof").count(), 0);
    assert.equal(await page.getByRole("navigation", { name: "管理後台" }).count(), 0);
    assert.equal(await page.getByRole("combobox").count(), 0);
    assert.equal(await page.locator("li[aria-current=step]").count(), 1);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    assert(!/SSH|終端機|上傳錢包|另一位管理員/.test(await page.locator("#contracts").innerText()));
  };
  const watch = async (page, expected, timeout = 150_000) => {
    let last = "";
    const deadline = Date.now() + timeout;
    do {
      alive();
      const s = await status(page).catch(() => null);
      if (s?.web) {
        const stamp = [s.web.kind, s.web.phase, s.web.issue, Math.floor(s.web.confirmed / 5), s.contracts.status].join("/");
        if (last !== stamp) output({ stage: "WEB_VIEW", phase: s.web.phase, issue: s.web.issue,
          confirmed: s.web.confirmed, contracts: s.contracts.status, owner: s.ownerReady });
        last = stamp;
        assert.equal(s.order, null);
        if (expected(s)) return s;
      }
      await delay(1600);
    } while (Date.now() < deadline);
    throw Error("WAIT_FOR_STEP_" + last);
  };
  const vote = async (page, topic, reference, isSecond) => {
    if (!isSecond || one !== backup) {
      await id(page, "activation-preview").waitFor({ timeout: 25000 });
      await expectView(page);
      await screenshot(page, reference + (isSecond ? "-narrow" : "-wide"));
      await id(page, "activation-preview").click();
    }
    const submit = id(page, "activation-approve");
    await submit.waitFor({ timeout: 15000 });
    const digest = await id(page, "proof-digest").textContent();
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.equal((await status(page)).web.digest, digest);
    await expectView(page);
    await screenshot(page, reference + (isSecond ? "-confirm" : "-review"));
    if (topic === "deploy" && isSecond) {
      const before = await nonce();
      const sent = [];
      const probe = request => {
        if (request.method() === "POST" && ["/api/admin/authorize", "/api/admin/activation"].includes(new URL(request.url()).pathname))
          sent.push(request.method());
      };
      page.on("request", probe);
      try {
        await submit.click();
        await button(page, "用第二把 Passkey 核准").waitFor();
        await screenshot(page, reference + "-dialog");
        await button(page, "取消").click();
        await button(page, "用第二把 Passkey 核准").waitFor({ state: "hidden" });
        assert.equal((await status(page)).pending.length, 1);
        assert.equal(await id(page, "proof-digest").textContent(), digest);
        assert.equal(await nonce(), before);
        assert.deepEqual(sent, []);
        output({ stage: "WEB_CANCELLED", before, requests: 0, sameDigest: true });
      } finally { page.off("request", probe); }
    }
    const posted = page.waitForResponse(r => r.request().method() === "POST" &&
      (r.url() === site.origin + "/api/admin/activation" ||
        (r.url() === site.origin + "/api/admin/authorize" && r.status() >= 400)),
      { timeout: 30000 }).catch(() => null);
    await submit.click();
    if (topic === "deploy" && isSecond) await button(page, "用第二把 Passkey 核准").click();
    const result = await posted;
    assert(result, "網站未完成這次確認");
    assert.equal(result.status(), 200, "網站未接受這次確認 " + result.status());
    assert.equal((await result.json()).approved, isSecond);
    return digest;
  };
  const nonce = () => reader.client.getTransactionCount({ address: deploy.address });
  const balance = await reader.client.getBalance({ address: deploy.address });
  const review = async (kind, topic) => {
    await go(one, "/admin/activation");
    const step = topic === "deploy" ? "review" : "import";
    const block = await watch(one, s => s.web.kind === kind && s.web.phase === step);
    assert(block.web.digest && block.audit.ok);
    const before = await nonce();
    const reference = kind + "-" + step;
    const first = await vote(one, topic, reference, false);
    assert.equal(first, block.web.digest);
    await id(one, "current-task").filter({ hasText: "第二把 Passkey" }).waitFor();
    assert.equal((await status(one)).pending.length, 1);
    if (backup !== one) {
      await one.goto("about:blank");
      await go(backup, "/admin/activation");
    }
    assert.equal(await nonce(), before, "不能在第一次核准後送出");
    const second = await vote(backup, topic, reference, true);
    assert.equal(first, second);
    output({ stage: "BOTH_CONFIRMED", kind, topic, before, sameDigest: true });
  };
  try {
    for (const kind of ["wallet", "owner"]) {
      const target = kind === "wallet" ? 29 : 30;
      await review(kind, "deploy");
      if (kind === "wallet") {
        await watch(backup, s => s.web.phase === "sending" && s.web.confirmed >= 1);
        await id(backup, "current-task").filter({ hasText: "正在部署" }).waitFor();
        const bar = backup.getByRole("progressbar", { name: "已確認的交易" });
        await bar.and(backup.locator('[aria-valuemax="29"]:not([aria-valuenow="0"])')).waitFor({ timeout: 25_000 });
        assert(Number(await bar.getAttribute("aria-valuenow")) < 29);
        await screenshot(backup, "in-progress");
      }
      await backup.goto("about:blank");
      const deadline = Date.now() + 195_000;
      while (await nonce() !== target) {
        alive();
        assert(Date.now() < deadline, "BATCH_STALLED");
        await delay(1800);
      }
      assert.equal(await producer.client.getTransactionCount({ address: deploy.address }), target);
      await review(kind, kind === "wallet" ? "import" : "borg");
      if (kind === "wallet") {
        await watch(backup, s => s.contracts.status === "readback" && s.contracts.active === 1);
        const readback = id(backup, "activation-readback");
        await readback.waitFor({ timeout: 35000 });
        await screenshot(backup, "readback");
        await readback.click();
        await watch(backup, s => s.contracts.status === "enabled");
        await backup.goto("about:blank");
      }
    }
    const last = await watch(backup, s => s.contracts.status === "enabled" && s.ownerReady && s.web.phase === "complete");
    assert.equal(last.clients.length, 0);
    assert.equal(last.pending.length, 0);
    assert(last.audit.ok && last.directory.installed && last.contracts.automatic);
    assert.equal(await nonce(), 30);
    assert.equal(await reader.client.getTransactionCount({ address: sponsor.address }), 1);
    assert.deepEqual(leaks, []);
    assert.equal(await id(backup, "activation-approve").count(), 0);
    await id(backup, "current-task").filter({ hasText: "合約部署與設定已完成" }).waitFor({ timeout: 15000 });
    assert.equal(await backup.locator('input[type="file"]').count(), 0);
    assert.equal(await id(backup, "activation-preview").count(), 0);
    await screenshot(backup, "next-step");
    const spent = balance - await reader.client.getBalance({ address: deploy.address });
    assert(spent <= 22_055_820_050_000_000n);
    output({ stage: "WEB_CONFIGURED", administrators: 1, passkeys: 2, samePage: one === backup, revision: last.contracts.revision, ownerReady: last.ownerReady,
      signedTransactions: 30, claims: 1, amountAfterTipsWei: String(spent), callbacks: 0, fileInputs: 0, leaks: leaks.length });
  } catch (err) {
    for (const p of [one, backup]) if (p.url().startsWith(site.origin)) {
      const s = await status(p).catch(() => ({}));
      output({ stage: "WEB_PAUSED", issue: s.web?.issue, progress: s.web?.confirmed, contracts: s.contracts?.status,
        title: (await id(p, "current-task").textContent({ timeout: 400 }).catch(() => ""))?.slice(0, 52) });
      await screenshot(p, p === one ? "held-one" : "held-backup");
    }
    throw err;
  }
}
