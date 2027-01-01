// Info: (20270102 - Luphia) 只接續 test-wallet-mining --web-borg 的臨時站，四席、發行者、代付、保管人全為合成身分。
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, openSync, closeSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { concatHex, decodeFunctionData, encodeFunctionData, getAddress, keccak256, numberToHex, stringToHex,
  zeroAddress, zeroHash } from "viem";
import { registrationAbi } from "../src/server/borg/registration.ts";
import { credentialDigest } from "../src/server/borg/issuer.ts";
import { protocol } from "../src/server/activation/program.ts";
import { identityRegistryAbi } from "../src/lib/contracts/abis.ts";
import { claimsRootOf } from "../src/server/identity.ts";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { hashOf } from "../src/server/activation/trust.ts";
import { update } from "../src/server/store.ts";
import { PilotAgent } from "./borg-agent-client.ts";

const dashboard = "/api/admin/borg/operations";
const pathOf = url => new URL(url).pathname;
const head = url => new URL(url).origin;
const jsonFile = (name, value) => ({ name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(value)) });
const browserJSON = (page, url) => page.evaluate(async path => {
  const r = await fetch(path, { cache: "no-store" });
  return { status: r.status, body: await r.json() };
}, url);

async function waitFor(task, code, timeout = 90_000, gap = 2500) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const value = await task();
    if (value) return value;
    await delay(gap);
  }
  throw Error(code);
}

async function download(page, click, expected) {
  const result = page.waitForEvent("download");
  await click();
  const file = await result;
  if (expected instanceof RegExp) assert.match(file.suggestedFilename(), expected);
  else assert.equal(file.suggestedFilename(), expected);
  return JSON.parse(readFileSync(await file.path(), "utf8"));
}

function offline({ app, scratch, keys, borgMaterial }) {
  const dir = join(scratch, "offline-operator");
  mkdirSync(dir, { mode: 0o700 });
  const put = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data), { flag: "wx", mode: 0o600 });
  const get = name => JSON.parse(readFileSync(join(dir, name), "utf8"));
  const run = (args, input) => {
    const fd = input ? openSync(join(dir, input), "r") : null;
    try {
      execFileSync(process.execPath, ["--conditions", "react-server", "--import", "tsx",
        "scripts/borg-operations.mts", ...args.map(a => a.includes(".") ? join(dir, a) : a)], {
        cwd: app, env: { HOME: dir, PATH: "/bin:/usr/bin", TMPDIR: scratch },
        stdio: [fd ?? "ignore", "pipe", "pipe"], timeout: 30_000,
      });
    } finally { if (fd != null) closeSync(fd); }
  };
  return {
    pack(request, config) {
      put("request.json", request);
      put("plan.json", config);
      const recipient = ["request.json", hashOf(request)];
      run(["prepare", ...recipient, "plan.json", "body.json"]);
      const body = get("body.json");
      const inputs = [...recipient, "body.json", hashOf(body)];
      for (const i of [0, 1]) {
        put("k" + i + ".json", keys[i].privateKey.export({ format: "jwk" }));
        run(["approve", ...inputs, i + ".json"], "k" + i + ".json");
      }
      const { issuer, relayer } = borgMaterial;
      put("service.json", { issuer, relayer });
      run(["pack", ...inputs, "0.json", "1.json", "package.json"], "service.json");
      const packet = get("package.json");
      for (const secret of [issuer, relayer]) assert(!JSON.stringify(packet).includes(secret.slice(2)));
      assert.equal(packet.permit.proofs.length, 2);
      return packet;
    },
    sign(draft) {
      put("public.json", draft);
      run(["review-recipient", "public.json"]);
      put("seat.json", { proposer: borgMaterial.proposer });
      run(["sign-recipient", "public.json", hashOf(draft), "transaction.txt"], "seat.json");
      return readFileSync(join(dir, "transaction.txt"), "utf8").trim();
    },
  };
}

async function approved(page, steps, source) {
  const send = async label => {
    const pending = page.waitForResponse(r => new URL(r.url()).pathname === dashboard &&
      !new URL(r.url()).search && r.request().method() === "POST", { timeout: 30_000 });
    await steps.button(page, label).click();
    const response = await pending;
    const payload = await response.json();
    assert.equal(response.status(), 200, source + " " + (payload.error || response.status()));
    return payload;
  };
  const first = await send("以 Passkey 提案");
  assert(first.proposal && first.digest && !first.tx);
  const second = await send("用另一把 Passkey 確認");
  assert.equal(second.digest, first.digest);
  await page.getByRole("navigation", { name: "營運項目" }).waitFor();
  await page.getByText(second.tx ? "已記錄交易。" : "設定已儲存", { exact: false }).first().waitFor();
  return second;
}

const widthOK = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
async function snapshot(page, name) {
  if (!process.env.WEB_CAPTURE) return;
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.screenshot({ path: join(process.env.WEB_CAPTURE, "borg-" + name + ".png"), fullPage: true });
}

async function audit(page) {
  const { status, body: s } = await browserJSON(page, dashboard);
  assert.equal(status, 200, s.error);
  assert(!JSON.stringify(s).includes("sealed"));
  return s;
}

async function paid(cfg, expected) {
  return waitFor(async () => {
    const s = await audit(cfg.one);
    const row = s.payments.find(expected);
    if (!row || row.status === "pending") {
      if (s.issue) cfg.output({ stage: "BORG_WAIT", issue: s.issue });
      return false;
    }
    assert.equal(row.status, "confirmed", "BORG_PAYMENT " + row.kind + " " + row.status);
    for (const { client } of [cfg.reader, cfg.producer]) {
      const receipt = await client.getTransactionReceipt({ hash: row.tx });
      assert.equal(receipt.status, "success");
      assert.equal(receipt.effectiveGasPrice * receipt.gasUsed, BigInt(row.feeWei));
      assert.equal(getAddress(receipt.from), row.payer);
    }
    return row;
  }, "BORG_SETTLEMENT", 160_000, 5000);
}

// Info: (20270102 - Luphia) 在這次的拋棄式鏈使用獨立測試簽發人核發及暫停資格。簽發人的鑰匙不交給網站。
async function changeQualification(cfg, suspended) {
  const { reader, producer, borgMaterial, plan, genesis, l2 } = cfg;
  const { account, registry: address, root } = l2;
  const client = reader.client;
  const signer = privateKeyToAccount(borgMaterial.kyc);
  assert.equal(signer.address, getAddress(plan.accounts.kyc));
  for (const node of [reader, producer]) {
    assert.equal(await node.client.getChainId(), 13303498);
    assert.equal((await node.client.getBlock({ blockNumber: 0n })).hash, genesis);
  }
  const contract = { address, abi: identityRegistryAbi };
  const subject = { ...contract, functionName: "statusOf", args: [account] };
  const before = await client.readContract(subject);
  assert.equal(before[2], suspended ? 2 : 0);
  const nonce = before[7] + 1n;
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const args = suspended ? [account, 2, 2, nonce] : [account, 0, 2, expires, root, "0x5457", nonce];
  const hash = await client.readContract({ ...contract, functionName: suspended ? "statusDigest" : "attestDigest", args });
  const sig = await signer.sign({ hash });
  const call = { ...contract, functionName: suspended ? "suspend" : "attest",
    args: suspended ? [account, 2, nonce, sig] : [...args, sig] };
  await client.simulateContract({ ...call, account: signer.address });
  const raw = await signer.signTransaction({ type: "eip1559", chainId: 13303498, to: address,
    value: 0n, data: encodeFunctionData(call), nonce: suspended ? 1 : 0, gas: 600000n,
    maxFeePerGas: 30000000n, maxPriorityFeePerGas: 10000000n });
  const tx = await client.sendRawTransaction({ serializedTransaction: raw });
  assert.equal(tx, keccak256(raw));
  for (const node of [reader, producer]) {
    const receipt = await node.client.waitForTransactionReceipt({ hash: tx, timeout: 45_000 });
    assert.equal(receipt.status, "success");
    const latest = await node.client.readContract(subject);
    assert.equal(latest[2], suspended ? 0 : 2);
    assert.equal(latest[3], suspended ? 2 : 1);
    assert.equal(latest[9], 2);
    assert.equal(latest[10], root);
  }
}

async function operate(cfg, visitor) {
  const { one, steps, site, deploy, plan, output, genesis } = cfg;
  const { button, go } = steps;
  const op = offline(cfg);
  const payer = getAddress(plan.accounts.relayer), issuer = getAddress(plan.accounts.issuer);
  const recipient = privateKeyToAccount(generatePrivateKey());
  const target = recipient.address;
  one.setDefaultTimeout(25_000);
  await go(one, "/admin/borg/operations");
  if (!(await steps.session(one)).staff) {
    await steps.login(one);
    await go(one, "/admin/borg/operations");
  }
  await go(visitor, "/start");
  assert.equal((await browserJSON(visitor, dashboard)).status, 401);
  const original = await waitFor(async () => {
    const { status, body } = await browserJSON(one, dashboard);
    if (status === 200) return body;
    const node = (await browserJSON(one, "/api/rpc/health")).body;
    output({ stage: "BORG_SYNC", status, code: body.error, seconds: node.stableSeconds });
    assert(status === 503 && !(node.stableSeconds > 335), "SITE_REVIEW " + body.error);
    return false;
  }, "BORG_NOT_READY", 440_000, 15_000);
  assert(!original.active && !original.agents && original.payments.length === 0);
  assert.equal(original.binding.genesis, genesis);
  assert.equal(original.seats.length, 4);
  assert.equal(original.totals[1].count, 1);
  assert(BigInt(original.totals[1].receivedWei) > 0n);
  assert.equal(original.scanned, original.height);
  await go(one, "/admin/borg/operations");
  await one.setViewportSize({ width: 390, height: 844 });
  await one.getByRole("navigation", { name: "營運項目" }).waitFor();
  await button(one, "營運授權").click();
  assert(await widthOK(one), "BORG_MOBILE_POLICY");
  await snapshot(one, "authority");
  const request = await download(one, () => button(one, "下載授權請求").click(), "borg-request.json");
  assert.equal(request.binding.origin, site.origin);
  assert.equal(request.binding.genesis, genesis);
  assert.equal(request.payer, null);
  const recipients = [...new Set(original.seats.map(r => r.recipient)), target];
  const packet = op.pack(request, { agents: true, payer, issuer, seats: [2, 3], recipients, days: 1,
    maxFeePerGasWei: "30000000", maxDailyWei: "10000000000000000", maxTotalWei: "20000000000000000" });
  const preview = one.waitForResponse(r => r.url().endsWith(dashboard + "?preview=1"));
  await one.locator('input[type="file"]').setInputFiles(jsonFile("borg-package.json", packet));
  const checked = await preview;
  assert.equal(checked.status(), 200, (await checked.json()).error);
  const saved = await approved(one, steps, "install");
  assert(!saved.tx);
  const current = await audit(one);
  assert(current.active && !current.agents && !current.settings.rules.length);
  assert.equal(current.balanceWei, (await cfg.reader.client.getBalance({ address: payer })).toString());
  output({ stage: "BORG_AUTHORITY", automatic: false, agent: false, signed: 2, keys: 2, history: true });
  await button(one, "代理通訊").click();
  await button(one, "核對並開放代理").click();
  await approved(one, steps, "agents");
  assert((await audit(one)).agents);
  await button(one, "收款與費用").click();
  await one.getByRole("checkbox", { name: "管理第 2 席" }).check();
  await one.getByRole("checkbox", { name: "第 2 席達標自動領獎" }).check();
  await one.getByRole("checkbox", { name: "管理第 3 席" }).check();
  await one.getByRole("combobox").last().selectOption(target);
  await snapshot(one, "settings");
  assert(await widthOK(one), "BORG_MOBILE_SETTINGS");
  await button(one, "核對費用與領獎設定").click();
  await approved(one, steps, "rules");
  const auto = await paid(cfg, r => r.kind === "claim" && r.seat === 2);
  assert(BigInt(auto.amountWei) > 0n && auto.payer === payer);
  assert.equal(auto.recipient, original.seats[1].recipient);
  output({ stage: "BORG_AUTO_REWARD", seat: 2, twoReceipts: true, feeChecked: true });
  one.once("dialog", d => d.accept());
  await button(one, "暫停全部自動領獎").click();
  await button(one, "暫停全部自動領獎").waitFor({ state: "hidden" });
  assert((await audit(one)).automaticHeld);
  const draft = await download(one, async () => {
    await button(one, "取得第 3 席收款變更單").click();
    await button(one, "下載公開變更單").click();
  }, "borg-recipient.json");
  assert.equal(draft.recipient, target);
  assert.equal(draft.from, getAddress(plan.accounts.proposer));
  const signed = op.sign(draft);
  await one.locator("textarea").fill(signed);
  await button(one, "核對收款交易").click();
  const owner = await approved(one, steps, "recipient");
  assert.equal(owner.tx, keccak256(signed));
  await paid(cfg, r => r.tx === owner.tx);
  const after = await audit(one);
  assert.equal(after.seats[2].recipient, target);
  await button(one, "收益概況").click();
  await button(one, "重新整理").first().click();
  await snapshot(one, "overview");
  await button(one, "核對第 3 席領獎").click();
  const reward = await approved(one, steps, "claim");
  const received = await paid(cfg, r => r.tx === reward.tx);
  assert.equal(received.recipient, target);
  assert.equal(received.payer, payer);
  const historical = await cfg.reader.client.getBalance({ address: target, blockNumber: BigInt(received.block) - 1n });
  const actual = await cfg.reader.client.getBalance({ address: target, blockNumber: BigInt(received.block) });
  assert(actual - historical >= BigInt(received.amountWei) && BigInt(received.amountWei) > 0n);
  const balance = await audit(one);
  assert.equal(balance.totals[2].count, 1);
  assert.equal(balance.totals[3].count, 1);
  assert.equal(balance.paidTodayWei, String(balance.payments.reduce((n, r) => n + BigInt(r.feeWei), 0n)));
  output({ stage: "BORG_RECIPIENT", seat: 3, ownerSigned: true, beneficiary: true, manualReward: true, fees: true });
  await button(one, "收益概況").click();
  const fresh = one.waitForResponse(r => pathOf(r.url()) === dashboard && r.request().method() === "GET");
  await button(one, "重新整理").first().click();
  assert.equal((await fresh).status(), 200);
  const report = await download(one, () => button(one, "下載統計").click(), /^borg-income-\d+\.json$/);
  assert.equal(report.genesis, genesis);
  assert.equal(report.unit, "wei");
  assert.deepEqual(report.totals, balance.totals);
  assert.equal(report.recentPayouts.length, 3);
  assert.equal(report.periods[2].count, 3);
  assert(!JSON.stringify(report).includes("sealed"));
  output({ stage: "BORG_REPORT", claims: 3, seats: 4, file: true });
  const agent = await member(cfg, visitor, recipient);
  await one.bringToFront();
  const { payments, agentStats } = await audit(one);
  assert.equal(payments.filter(r => r.kind === "claim" && r.seat === 2).length, 1);
  const relayed = payments.filter(r => r.kind === "deploy" || r.kind === "execute");
  assert.equal(relayed.length, 2);
  assert.deepEqual(agentStats, {
    owners: 1, active: 1, issued: 0, paused: 0, unlinked: 0, pendingPairs: 0, relays24h: 2,
    fees24hWei: String(relayed.reduce((n, row) => n + BigInt(row.feeWei), 0n)),
  });
  await go(one, "/admin/borg/operations");
  await button(one, "代理通訊").click();
  assert(await widthOK(one), "BORG_MOBILE_AGENTS");
  await snapshot(one, "agents");
  await button(one, "交易明細").click();
  assert(await widthOK(one), "BORG_MOBILE_LEDGER");
  await snapshot(one, "ledger");
  output({ stage: "BORG_STATISTICS", owner: true, active: true, fees: true });
  for (const { client } of [cfg.reader, cfg.producer]) assert.equal(await client.getTransactionCount({ address: deploy.address }), 30);
  await button(one, "營運授權").click();
  one.once("dialog", d => d.accept());
  await button(one, "撤銷營運授權").click();
  await one.getByText("已撤銷", { exact: true }).first().waitFor();
  const stopped = await audit(one);
  assert(!stopped.agents && !stopped.active && stopped.automaticHeld);
  await assert.rejects(agent.inbox(), /DENIED/);
  assert.equal((await browserJSON(visitor, "/api/borg")).body.enabled, false);
  return stopped.revision;
}

// Info: (20270102 - Luphia) 短期演練先在本機鏈準備無主代理。網站必須拒收這筆沒有配對的交易，配對後只接受 claimOwner。
async function ownerlessFixture(cfg, key, send) {
  const { reader, producer, borgMaterial, plan, genesis, site } = cfg;
  const issuer = privateKeyToAccount(borgMaterial.issuer);
  assert.equal(issuer.address, getAddress(plan.accounts.issuer));
  for (const { client } of [reader, producer]) {
    assert.equal(await client.getChainId(), 13303498);
    assert.equal((await client.getBlock({ blockNumber: 0n })).hash, genesis);
    assert.equal(await client.getTransactionCount({ address: key.address }), 0);
  }
  const expires = await reader.client.getBlockNumber({ cacheTime: 0 }) + 600n;
  const sig = await issuer.sign({ hash: credentialDigest(13303498, key.address, zeroAddress, zeroHash, expires) });
  const credential = concatHex([sig, numberToHex(expires, { size: 8 })]);
  const input = encodeFunctionData({ abi: registrationAbi, functionName: "register",
    args: [zeroAddress, zeroHash, credential, stringToHex(key.address.toLowerCase())] });
  const raw = await key.signTransaction({ type: "eip1559", chainId: 13303498, to: protocol, data: input,
    gas: 800_000n, maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, value: 0n, nonce: 0 });
  const refused = await send(site.origin + "/api/borg/registration", JSON.stringify({
    jsonrpc: "2.0", id: 4, method: "eth_sendRawTransaction", params: [raw],
  }));
  assert.equal(refused.error.code, -32002);
  assert.equal(await reader.client.getTransactionCount({ address: key.address, blockTag: "pending" }), 0);
  const hash = await reader.client.sendRawTransaction({ serializedTransaction: raw });
  assert.equal(hash, keccak256(raw));
  for (const { client } of [reader, producer]) {
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 45_000 });
    assert.equal(receipt.status, "success");
    assert.equal(receipt.effectiveGasPrice, 0n);
  }
  cfg.output({ stage: "BORG_OWNERLESS", unpairedDenied: true, separateFixture: true });
}

async function member(cfg, page, recipient) {
  const { steps, output, genesis, site } = cfg;
  const { go, button } = steps;
  const send = (url, body) => {
    assert.equal(head(url), site.origin);
    return page.evaluate(async ({ url, body }) => {
      const response = await fetch(url, { method: "POST", credentials: "omit", headers: { "content-type": "application/json" }, body });
      return response.json();
    }, { url, body });
  };
  page.setDefaultTimeout(35_000);
  await go(page, "/start");
  const auth = page.waitForResponse(r => pathOf(r.url()) === "/api/auth/passkey" && r.request().method() === "POST");
  await button(page, "以此裝置的 Passkey 登入").click();
  assert.equal((await auth).status(), 200);
  await page.waitForURL(url => url.pathname !== "/start");
  await go(page, "/settings/borg");
  const rpc = site.origin + "/api/borg/registration";
  const denied = await send(rpc, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendTransaction", params: [] }));
  assert.equal(denied.error.code, -32601);
  const malformed = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "eth_sendRawTransaction", params: ["0x1234"] });
  const denied2 = await send(rpc, malformed);
  assert.equal(denied2.error.code, -32002);
  const publicDenied = await send(site.origin + "/api/rpc", malformed);
  assert.equal(publicDenied.error.code, -32601);
  const batch = await send(rpc, JSON.stringify([{ jsonrpc: "2.0", id: 3, method: "eth_chainId", params: [] }]));
  assert(batch.error);
  assert([401, 403].includes((await browserJSON(page, dashboard)).status));
  output({ stage: "BORG_BOUNDARIES", publicReadOnly: true, registrationRestricted: true, memberDenied: true });
  const stale = await browserJSON(page, "/api/borg");
  assert.equal(stale.status, 200, "BORG_QUALIFICATION_INITIAL_" + stale.status);
  assert.equal(stale.body.l2, false);
  assert.equal((await browserJSON(page, "/api/borg/owner")).status, 403);
  assert.equal(await page.getByTestId("borg-enable").count(), 0);
  await changeQualification(cfg, false);
  await waitFor(async () => (await browserJSON(page, "/api/borg")).body.l2 === true, "BORG_L2_ACTIVE", 30_000);
  await go(page, "/settings/borg");
  await page.getByText("L2", { exact: true }).first().waitFor();
  output({ stage: "BORG_QUALIFIED", localAloneDenied: true, bothNodes: true, liveLevel: 2 });
  const enabled = page.waitForResponse(r => pathOf(r.url()) === "/api/borg/owner" && r.request().method() === "POST", { timeout: 80_000 });
  await page.getByTestId("borg-enable").click();
  await button(page, "以 Passkey 建立").click();
  const response = await enabled;
  assert.equal(response.status(), 200, (await response.json()).error);
  const st = (await browserJSON(page, "/api/borg")).body;
  assert(st.enabled && st.l2 && st.owner?.deployed && st.binding.genesis === genesis);
  const owner = getAddress(st.owner.owner);
  await paid(cfg, r => r.kind === "deploy");
  output({ stage: "BORG_MEMBER", l2: true, sponsored: true });
  const key = privateKeyToAccount(generatePrivateKey());
  const agent = new PilotAgent({ origin: site.origin, genesis }, key, send);
  const ownerless = process.argv[3] === "--web-borg-short";
  if (ownerless) await ownerlessFixture(cfg, key, send);
  const beforeLink = await agent.status();
  assert.equal(beforeLink.kind, ownerless ? 1 : 0);
  assert.equal(beforeLink.owner, zeroAddress);
  await page.bringToFront();
  const pair = await agent.open(owner);
  await page.getByTestId("pair-requests").waitFor();
  const approval = page.waitForResponse(r => pathOf(r.url()) === "/api/borg/pair" && r.request().method() === "POST");
  await button(page, "同意加入").click();
  assert.equal((await approval).status(), 200);
  const credential = await agent.wait(pair, owner, 0);
  const seen = [];
  const result = await agent.register(owner, credential, hash => seen.push(hash));
  assert(result.active && result.connected && seen.length === 1 && seen[0] === result.hash);
  await page.getByText("已連結", { exact: true }).first().waitFor();
  for (const { client } of [cfg.producer, cfg.reader]) {
    const receipt = await client.waitForTransactionReceipt({ hash: result.hash, timeout: 35_000 });
    const tx = await client.getTransaction({ hash: result.hash });
    const call = decodeFunctionData({ abi: registrationAbi, data: tx.input });
    assert.equal(call.functionName, ownerless ? "claimOwner" : "register");
    assert.equal(getAddress(call.args[0]), owner);
    assert.equal(tx.nonce, ownerless ? 1 : 0);
    assert(receipt.status === "success" && receipt.effectiveGasPrice === 0n);
  }
  await assert.rejects(agent.register(owner, credential, hash => seen.push(hash)), /ALREADY_LINKED/);
  assert.equal(seen.length, 1);
  assert.equal((await agent.inbox()).messages.length, 0);
  output({ stage: "BORG_REGISTERED", pair: true, claimedOwner: ownerless, free: true, submissions: 1, samePage: true });
  await go(page, "/borg/" + agent.address);
  await page.getByTestId("drone-input").fill("isolated ping");
  const written = page.waitForResponse(r => pathOf(r.url()).endsWith("/messages") && r.request().method() === "POST");
  await button(page, "送出").click();
  assert.equal((await written).status(), 200);
  const inbox = await agent.inbox();
  assert.equal(inbox.messages.length, 1);
  assert.equal(inbox.messages[0].text, "isolated ping");
  assert.equal((await agent.inbox(inbox.next)).messages.length, 0);
  await assert.rejects(agent.reply("wrong conversation", "nonexistent-message"), /DENIED/);
  await agent.reply("isolated pong", inbox.messages[0].id);
  await page.getByText("isolated pong", { exact: true }).waitFor();
  await go(page, "/settings/borg");
  const toggle = async text => {
    const changed = page.waitForResponse(r => pathOf(r.url()).endsWith("/messages") && r.request().method() === "POST");
    await button(page, text).click();
    await button(page, "用 Passkey 確認").click();
    assert.equal((await changed).status(), 200);
  };
  await toggle("暫停通訊");
  assert.equal((await audit(cfg.one)).agentStats.paused, 1);
  await assert.rejects(agent.inbox(), /DENIED/);
  await assert.rejects(agent.reply("blocked"), /DENIED/);
  await toggle("恢復通訊");
  assert.equal((await agent.inbox(inbox.next)).messages.length, 0);
  await agent.reply("isolated alert");
  await go(page, "/borg/" + agent.address);
  await page.getByText("isolated alert", { exact: true }).waitFor();
  assert(await widthOK(page), "BORG_MOBILE_MESSAGES");
  await snapshot(page, "conversation");
  output({ stage: "BORG_MESSAGES", sent: true, reply: true, alert: true, pause: true, resume: true });
  // Info: (20270102 - Luphia) 僅使用拋棄式第三席收款帳戶的模擬收益，自行匯入測試主人合約，再用會員 Passkey 操作。
  const client = cfg.reader.client;
  assert.equal(await client.getChainId(), 13303498);
  assert.equal((await client.getBlock({ blockNumber: 0n })).hash, genesis);
  const raw = await recipient.signTransaction({ type: "eip1559", chainId: 13303498, nonce: 0, to: owner,
    value: 10n ** 16n, gas: 100000n, maxFeePerGas: 30000000n, maxPriorityFeePerGas: 10000000n });
  const seeded = await client.sendRawTransaction({ serializedTransaction: raw });
  const receipt = await client.waitForTransactionReceipt({ hash: seeded, timeout: 35_000 });
  assert.equal(receipt.status, "success");
  await go(page, "/settings/borg");
  const before = await client.getBalance({ address: owner });
  await page.getByPlaceholder("數量").fill("0.001");
  await button(page, "撥款").click();
  const done = page.waitForResponse(r => pathOf(r.url()) === "/api/borg/execute" &&
    r.request().method() === "POST", { timeout: 80_000 });
  await button(page, "確認並以 Passkey 簽署").click();
  const execution = await done;
  const resultBody = await execution.json();
  assert([200, 202].includes(execution.status()), "BORG_EXECUTE_" + execution.status());
  assert(["confirmed", "pending"].includes(resultBody.status));
  const paidExecution = await paid(cfg, row => row.kind === "execute" && row.tx === resultBody.tx);
  assert.equal(paidExecution.payer, getAddress(cfg.plan.accounts.relayer));
  assert.equal(before - await client.getBalance({ address: owner }), 10n ** 15n);
  output({ stage: "BORG_FUNDED", signed: true, paidByService: true, userValueOnly: true });
  const payer = getAddress(cfg.plan.accounts.relayer);
  const nonce = await client.getTransactionCount({ address: payer, blockTag: "pending" });
  await changeQualification(cfg, true);
  await waitFor(async () => (await browserJSON(page, "/api/borg")).body.l2 === false, "BORG_L2_SUSPENDED", 30_000);
  await assert.rejects(agent.inbox(), /DENIED/);
  const blocked = await page.evaluate(async drone => {
    const response = await fetch("/api/borg/execute/prepare", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "fund", amount: "0.001", drone }) });
    return { status: response.status, error: (await response.json()).error };
  }, agent.address);
  assert.equal(blocked.status, 403);
  assert.match(blocked.error, /實名資格/);
  assert.equal(await client.getTransactionCount({ address: payer, blockTag: "pending" }), nonce);
  output({ stage: "BORG_SUSPENDED", inboxDenied: true, relayDenied: true, payerUnchanged: true });
  return agent;
}

export async function verifyOperations(cfg, { visitor, address, allowed, website }) {
  const { scratch, root, site, genesis, settings, asStation, borgMaterial, one, backup } = cfg;
  assert(root === join(scratch, "site") && basename(scratch).startsWith("cafeca-mining-") &&
    site.origin === "https://testsite.caloud.tw" && one === backup && borgMaterial);
  cfg.output({ stage: "BORG_BASE_POLICY", scope: allowed.body.scope });
  // Info: (20270102 - Luphia) 僅在拋棄式站停機後建立合成核准案。先驗證此紀錄本身不能使用代理，再簽鏈上 L2。
  const l2 = await asStation(root, { ...settings, CAFECA_BORG_GENESIS: genesis }, async () => {
    return update(s => {
      const key = address.toLowerCase();
      assert.equal(s.identities[key].registration, "public-pilot");
      delete s.identities[key].registration;
      const randomHash = () => randomBytes(32).toString("hex");
      const idHash = randomHash();
      const item = { id: randomHash(), purpose: "onboard", status: "approved", account: key,
        createdAt: Date.now(), decidedBy: "reviewer", fields: { idNumberHash: idHash },
        hashes: { front: randomHash(), back: randomHash(), face: randomHash() } };
      s.kyc[key] = { level: 2, ts: Date.now(), cases: [item], idHash };
      return { registry: getAddress(s.activation.contracts.current.deployment.identityRegistry),
        account: getAddress(address), root: claimsRootOf(item) };
    });
  });
  // Info: (20270102 - Luphia) 同一份建置跨發布重啟，禁止在測試途中置換測試站程式。
  const build = dir => readFileSync(join(dir, ".next/BUILD_ID"), "utf8").trim();
  assert.equal(build(join(cfg.app, ".next/standalone")), build(root), "BORG_TEST_BUILD_CHANGED");
  let stopped;
  await website(cfg, allowed, async () => {
    try { stopped = await operate({ ...cfg, l2 }, visitor); }
    catch (error) {
      if (process.env.WEB_CAPTURE) {
        for (const [role, page] of [["admin", one], ["member", visitor]]) {
          await page.screenshot({ path: join(process.env.WEB_CAPTURE, "borg-" + role + "-failed.png"),
            fullPage: true, timeout: 5000 }).catch(() => undefined);
        }
      }
      throw error;
    } finally { await cfg.blank(); await visitor.goto("about:blank"); }
  });
  // Info: (20270102 - Luphia) 再次由網站自動啟動。撤銷與兩個開關須在索引就緒前就生效。
  const payer = getAddress(cfg.plan.accounts.relayer);
  const nonce = () => cfg.reader.client.getTransactionCount({ address: payer, blockTag: "pending" });
  const last = await nonce();
  await website(cfg, allowed, async () => {
    try {
      await cfg.steps.go(one, "/admin/borg/operations");
      if (!(await cfg.steps.session(one)).staff) {
        await cfg.steps.login(one);
        await cfg.steps.go(one, "/admin/borg/operations");
      }
      const { status, body } = await browserJSON(one, dashboard + "?safety=1");
      assert.equal(status, 200, body.error);
      assert.equal(body.revision, stopped);
      assert(!body.agents && !body.automatic && !body.canRevoke);
      // Info: (20270102 - Luphia) 管理員與會員使用不同登入狀態。會員端重啟後必須回傳明確的停用結果。
      const adminOnly = await browserJSON(one, "/api/borg");
      assert([401, 403].includes(adminOnly.status), "BORG_STAFF_IS_NOT_A_MEMBER");
      await cfg.steps.go(visitor, "/settings/borg");
      const memberView = await browserJSON(visitor, "/api/borg");
      assert.equal(memberView.status, 200, "BORG_MEMBER_RESTART_" + memberView.status);
      assert.deepEqual(memberView.body, { enabled: false });
      assert.equal(await nonce(), last);
    } finally { await cfg.blank(); await visitor.goto("about:blank"); }
  });
  cfg.output({ stage: "BORG_WEBSITE_VERIFIED", paused: true, revoked: true, restart: true, deployedNonce: 30, mobile: true });
}
