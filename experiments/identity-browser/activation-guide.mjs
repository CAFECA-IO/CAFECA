import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { hashOf } from "../../app/src/server/activation/trust.ts";
import { testOrigin } from "../../app/src/test/pilot.ts";

const button = (p, name) => p.getByRole("button", { name, exact: true });
const at = (p, title) => p.getByTestId("current-task").filter({ hasText: title }).waitFor();
const jsQR = createRequire(new URL("../../app/package.json", import.meta.url))("jsqr");
const shot = async (p, step, primaryExpected = 1) => {
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), step);
  const primary = p.locator('[aria-label="目前任務"] .btn-primary:visible');
  assert.equal(await p.locator('input[type="file"]').count(), 0, step);
  assert.equal(await primary.count(), primaryExpected, step);
  if (primaryExpected) {
    const box = await primary.boundingBox();
    assert.ok(box && box.y + box.height <= p.viewportSize().height, "主要操作應在首屏內 · " + step);
  }
  if (process.env.ACTIVATION_SCREENSHOTS) await p.screenshot({ fullPage: true,
    path: join(process.env.ACTIVATION_SCREENSHOTS, step + "-" + p.viewportSize().width + ".png") });
};

// Info: (20261228 - Luphia) 接續註冊測試，用合成的工單和讀回狀態驗證畫面。攔截後續開站請求，沒有派送器或鏈上連線。
export async function deploymentGuide(desktop, phone, baseline) {
  const path = testOrigin + "/admin/activation";
  const state = structuredClone(baseline);
  const genesis = "0x" + "a".repeat(64), chainId = 13303498;
  const wallet = state.pilot.limits.orders[0];
  state.directory.installed = true;
  state.node = { source: "project", status: "ready", chainId, genesisHash: genesis, height: 521, finalized: 521, peers: 1 };
  state.stable = { ready: true, seconds: 305, checkedAt: Date.now() };
  const proof = { body: { plan: { kind: "wallet" }, release: state.release.digest, digest: wallet.digest, chainId,
    genesis, anchor: state.anchor, completed: [], expires: Date.now() + 3_600_000 }, proofs: ["a".repeat(86)] };
  let previews = 0;
  let submits = 0;
  let replyLost = false;
  const badges = new Set();
  const preview = {
    topic: "deploy", base: hashOf("base"), digest: hashOf(proof), expires: proof.body.expires, summary: "合成工單",
    execution: { count: wallet.count, completed: 0, chainId, maximum: wallet.maximum, fees: wallet.fee, principal: wallet.principal,
      kind: "wallet", payer: "0x" + "1".repeat(40) }, details: { steps: Array(29).fill("synthetic") },
  };
  const ready = { state: "ready", address: preview.execution.payer, chainId, height: 521, balanceWei: "1000000000000000000",
    targetWei: state.pilot.limits.maximum, shortfallWei: "0", checkedAt: Date.now() };
  const delivery = { state: "ready", reference: { slot: "wallet", digest: preview.digest }, expires: proof.body.expires };
  state.deliveries = { wallet: delivery, owner: { ...delivery, reference: { slot: "owner", digest: hashOf("owner") } } };
  state.funding = ready;
  for (const p of [desktop, phone]) {
    if (p === phone) await p.setViewportSize({ width: 390, height: 844 });
    await p.route(testOrigin + "/api/admin/activation/preview", r => {
      previews++;
      const { payload } = r.request().postDataJSON();
      assert.equal(payload.topic, "deploy");
      assert.deepEqual(payload.candidate, delivery.reference);
      return r.fulfill({ json: preview });
    });
    await p.route(testOrigin + "/api/admin/authorize", r => r.fulfill({ json: {
      challenge: randomBytes(32).toString("base64url"), credentials: [], nonce: "virtual",
    } }));
    await p.route(testOrigin + "/api/admin/activation", r => {
      if (r.request().method() === "GET") {
        state.funding.checkedAt = Date.now();
        return r.fulfill({ json: state });
      }
      submits++;
      if (replyLost) return r.abort();
      const { payload, proof: assertion } = r.request().postDataJSON();
      assert.equal(payload.topic, "deploy");
      assert.deepEqual(payload.candidate, delivery.reference);
      assert.equal(payload.base, preview.base);
      assert.ok(payload.reason.trim());
      badges.add(assertion.credentialId);
      const [prior] = state.pending;
      if (!prior) {
        assert.equal(payload.proposal, null);
        const pending = { topic: "deploy", id: "review", summary: preview.summary, candidate: preview.digest, author: state.me,
          base: preview.base, reason: payload.reason, expires: Date.now() + 300_000, key: hashOf(assertion.credentialId) };
        state.pending = [pending];
        return r.fulfill({ json: { approved: false, automatic: false, pending } });
      }
      assert.equal(payload.proposal, prior.id);
      assert.equal(payload.reason, prior.reason);
      assert.equal(badges.size, 2);
      state.pending = [];
      state.lastOrderKind = "wallet";
      state.order = { request: proof, decision: prior };
      return r.fulfill({ json: { approved: true, automatic: false } });
    });
    await p.goto(path);
    await at(p, "準備部署錢包與存證合約");
    assert.equal(await p.getByRole("combobox").count(), 0);
    assert.equal(await p.getByRole("navigation").count(), 0);
    assert.equal(await p.getByTestId("pilot-progress").locator('[aria-current="step"]').count(), 1);
    assert.equal(await p.getByText("owner.request.json").count(), 0);
    assert.equal(await p.locator("details[open]").count(), 0);
    assert.equal(await p.getByText("wallet.request.json").count(), 0);
    assert.equal(await p.locator("canvas").count(), 0);
    await p.getByTestId("funded").waitFor();
    await shot(p, "funded");
  }
  const waiting = { ...ready, state: "mining", balanceWei: "5000000000000000", shortfallWei: "17055820050000000",
    claimableWei: "3000000000000000", until: Date.now() + 3_600_000 };
  for (const p of [desktop, phone]) {
    state.funding = waiting;
    await p.reload();
    await at(p, "正在累積出塊獎勵");
    assert.equal(await p.getByTestId("payment-request").count(), 0);
    await shot(p, "mining", 0);
    state.funding = { ...waiting, state: "claiming", claimableWei: waiting.shortfallWei };
    await p.reload();
    await at(p, "正在領取出塊獎勵");
    assert.equal(await p.locator("canvas").count(), 0);
    state.funding = { state: "blocked" };
    await p.reload();
    await at(p, "正在核對部署錢包");
    assert.equal(await p.locator("canvas").count(), 0);
    state.funding = { ...waiting, state: "transfer", reason: "ended" };
    await p.reload();
    await p.getByTestId("payment-request").waitFor();
    const qr = await p.getByTestId("payment-request").locator("canvas").evaluate(c => ({
      width: c.width, height: c.height, data: Array.from(c.getContext("2d").getImageData(0,0,c.width,c.height).data),
    }));
    const decoded = jsQR(new Uint8ClampedArray(qr.data), qr.width, qr.height);
    assert.equal(decoded.data, "ethereum:" + ready.address + "@13303498?value=" + waiting.shortfallWei);
    await shot(p, "qr", 0);
    state.funding = ready;
    if (p === phone) {
      await p.evaluate(() => window.dispatchEvent(new Event("pagehide")));
      await p.getByTestId("payment-request").waitFor({ state: "hidden" });
      await p.evaluate(() => window.dispatchEvent(new Event("pageshow")));
    }
    await p.getByTestId("funded").waitFor({ timeout: 18000 });
    assert.equal(await p.locator("canvas").count(), 0);
  }
  await desktop.getByText("其他操作", { exact: true }).click();
  await desktop.getByRole("button", { name: /匯入錢包/ }).click();
  await at(desktop, "等待合約驗證結果");
  await button(desktop, "返回建議步驟").click();
  await at(desktop, "準備部署錢包與存證合約");
  assert.equal(previews + submits, 0);
  await desktop.getByTestId("activation-preview").click();
  await at(desktop, "核對錢包與存證工單");
  assert.equal(await desktop.getByTestId("proof-digest").textContent(), preview.digest);
  assert.equal(await desktop.locator("pre:visible").count(), 0);
  await desktop.getByText("最多 0.021954884 BOLT").waitFor();
  await shot(desktop, "review");
  await button(desktop, "取消預覽").click();
  await at(desktop, "準備部署錢包與存證合約");
  assert.equal(badges.size, 0);
  await desktop.getByTestId("activation-preview").click();
  await button(desktop, "以 Passkey 提案").click();
  await at(desktop, "用第二把 Passkey 確認");
  await button(desktop, "用另一把 Passkey 確認").waitFor();
  assert.equal(await desktop.getByTestId("choose-proof").count(), 0);
  await shot(desktop, "second");
  await button(desktop, "用另一把 Passkey 確認").click();
  const dialog = desktop.getByRole("alertdialog");
  await dialog.waitFor();
  await dialog.getByText(/13303498 · 29 筆 · 最多 0\.021954884 BOLT/).waitFor();
  await button(dialog, "取消").click();
  assert.equal(badges.size, 1);
  assert.equal(submits, 1);
  state.deliveries.wallet = { ...delivery, reference: { ...delivery.reference, digest: hashOf("changed") } };
  await phone.reload();
  await at(phone, "簽署內容與本站不符");
  assert.equal(await phone.getByTestId("activation-preview").count(), 0);
  assert.equal(previews, 2);
  state.deliveries.wallet = delivery;
  await phone.reload();
  await at(phone, "用第二把 Passkey 確認");
  await phone.getByTestId("activation-preview").click();
  await button(phone, "用另一把 Passkey 確認").waitFor();
  await shot(phone, "second");
  await button(phone, "用另一把 Passkey 確認").click();
  await button(phone, "用第二把 Passkey 核准").click();
  await at(phone, "等待錢包與存證部署結果");
  await shot(phone, "result", 0);
  state.deliveries.contracts = { ...delivery, reference: { slot: "contracts", digest: hashOf("receipts") } };
  await button(phone, "核對部署結果").waitFor({ timeout: 18000 });
  assert.equal(await phone.locator('input[type="file"]').count(), 0);
  delete state.deliveries.contracts;
  state.order = null;
  await phone.reload();
  await at(phone, "等待錢包與存證部署結果");
  assert.equal(await button(phone, "匯出已核准工單").count(), 0);
  for (const [status, title] of [["loading", "重新載入錢包設定"], ["scanning", "等待金鑰事件掃描完成"],
    ["readback", "啟用已載入的錢包設定"], ["enabled", "準備部署主人合約工廠"]]) {
    Object.assign(state.contracts, { status, revision: 1, wallet: true });
    await desktop.reload();
    await at(desktop, title);
    assert.equal(await desktop.getByTestId("activation-approve").count(), 0);
    assert.equal(await desktop.getByTestId("activation-readback").count(), status === "readback" ? 1 : 0);
  }
  await shot(desktop, "owner");
  state.lastOrderKind = "owner";
  await desktop.reload();
  await at(desktop, "等待主人合約工廠部署結果");
  state.ownerReady = true;
  await desktop.reload();
  await at(desktop, "等待兩個回呼網址獲准");
  assert.equal(await desktop.getByTestId("choose-proof").count(), 0);
  state.pilot.callbacks = ["https://one.example/callback", "https://two.example/callback"];
  await desktop.reload();
  await at(desktop, "登記兩個驗收站");
  assert.equal(await desktop.getByRole("link", { name: "前往機構登記" }).count(), 1);
  assert.equal(await desktop.getByText(state.pilot.callbacks[0]).isVisible(), false);
  await desktop.getByText("核對已授權的回呼網址").click();
  assert.ok(await desktop.getByText(state.pilot.callbacks[0]).isVisible());
  state.pilot.callbacks = [];
  state.node.status = "wrong-chain";
  state.stable.ready = false;
  await desktop.reload();
  await at(desktop, "BORG 鏈與站台設定不符");
  assert.equal(await desktop.getByTestId("choose-proof").count(), 0);
  assert.equal(await desktop.getByText("其他操作", { exact: true }).count(), 0);
  state.node.status = "ready";
  state.stable.ready = true;
  assert.equal(previews, 3);
  assert.equal(submits, 2);
  // Info: (20261228 - Luphia) 若交付回應遺失，停在查核入口，不再提供送出按鈕。提案逾時也不恢復成新提案。
  state.ownerReady = false;
  state.lastOrderKind = null;
  Object.assign(state.contracts, { status: "unconfigured", revision: 0, wallet: false });
  replyLost = true;
  // Info: (20261228 - Luphia) 身分列可能比開站資料晚到，不能讓已核對的工單消失。
  const session = Promise.withResolvers();
  await desktop.route(testOrigin + "/api/admin/session", async route => {
    await session.promise;
    await route.fallback();
  }, { times: 1 });
  await desktop.reload();
  await at(desktop, "準備部署錢包與存證合約");
  await desktop.getByTestId("activation-preview").waitFor();
  session.resolve();
  await desktop.getByTestId("staff-me").waitFor();
  assert.ok(await desktop.getByTestId("activation-preview").isVisible(), "遲到的身分列應保留已驗證工單");
  await desktop.getByTestId("activation-preview").click();
  await button(desktop, "以 Passkey 提案").click();
  await desktop.getByText(/請重新讀取目前進度/).waitFor();
  assert.equal(await desktop.getByTestId("activation-approve").count(), 0);
  assert.equal(submits, 3);
  state.pending = [{ topic: "deploy", id: "expiring", summary: preview.summary, candidate: preview.digest, author: state.me,
    base: preview.base, reason: "測試逾時", expires: Date.now() + 2400 }];
  await desktop.reload();
  await at(desktop, "用第二把 Passkey 確認");
  await desktop.getByText("提案期限已過", { exact: true }).waitFor();
  assert.equal(await desktop.getByTestId("activation-approve").count(), 0);
  assert.equal(await desktop.getByTestId("choose-proof").count(), 0);
  assert.equal(submits, 3);
}
