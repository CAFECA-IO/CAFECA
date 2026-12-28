import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chain } from "./identity-anvil.mjs";
import { deploymentTag, NETWORK } from "../src/lib/config.ts";
import { publicDeployment } from "../src/lib/deployment.ts";
import { BORG_NODE } from "../src/server/borg-node.ts";
import { read, update } from "../src/server/store.ts";
import { callbacks, soloFixture, testOrigin } from "../src/test/pilot.ts";
import { device } from "../src/test/station.ts";
import { pilotSite } from "../examples/private-pilot/site.ts";
import { mergeInstitutions } from "../sdk/acceptance.ts";
import { GET as configuration } from "../src/app/api/signin/config/route.ts";
import { GET, POST } from "../src/app/api/federation/[op]/route.ts";
import { confirmClient, domainChallenge, liveClient } from "../src/server/federation/clients.ts";
import { consent, preview, uriPrefix } from "../src/server/federation/grants.ts";
import { directory, hash } from "../src/server/federation/vault.ts";
import { registerIdentity } from "../src/server/passkey-auth/identities.ts";
import { currentApprover } from "../src/server/activation/intent.ts";
import { prepareAcceptance } from "../src/server/activation/pilot-tools.ts";
import { party, privatePermission, testerTags } from "../src/server/activation/private.ts";
import { activationStatus, approveOperation, previewOperation } from "../src/server/activation/console.ts";
import { inspectAt } from "../src/server/activation/contract-chain.ts";
import { deployment, verifyArtifact } from "../src/server/activation/contract-policy.ts";
import { requireLiveContracts, requireOwner } from "../src/server/activation/contracts.ts";
import { deliveryState, publishDelivery, resolveDelivery } from "../src/server/activation/delivery.ts";
import { verifiedOrder } from "../src/server/activation/deployment.ts";
import { planPin } from "../src/server/activation/pilot.ts";
import { program, protocol } from "../src/server/activation/program.ts";
import { reconcile, recheckReceipts } from "../src/server/activation/reconciliation.ts";
import { unsignedBatch, verifyRaw } from "../src/server/activation/transactions.ts";
import { hashOf } from "../src/server/activation/trust.ts";
import { deliver, dispatchProof } from "../src/server/activation/worker.ts";

// Info: (20261226 - Luphia) 只在獨立測試程序將唯讀來源指向剛建立的本機 31337，模擬同步觀察值。禁止使用 Caloud 設定或外部 RPC。
test("試辦開站、兩張獨立工單、收據、讀回及私密登入", { timeout: 180_000 }, async t => {
  for (const k of Object.keys(process.env)) if (/^(CAFECA_|BORG_|CALOUD_|RPC_|KEY_BACKEND|DEPLOYER_|PKCS11_)/.test(k)) delete process.env[k];
  const { client, url } = await chain(t);
  assert.equal(new URL(url).hostname, "127.0.0.1");
  const chainId = await client.getChainId();
  assert.equal(chainId, 31337);
  await client.setNextBlockBaseFeePerGas({ baseFeePerGas: 0n });
  await client.mine({ blocks: 1 });
  const genesis = (await client.getBlock({ blockNumber: 0n })).hash;
  assert.notEqual(genesis, BORG_NODE.genesis);
  Object.assign(BORG_NODE, { genesis, chainId, rpc: url });
  Object.assign(NETWORK, { key: "borgchain", chainId, rpc: url });
  const request = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (address, init) => {
    if (address === BORG_NODE.metrics) {
      const head = Number(await client.getBlockNumber({ cacheTime: 0 }));
      return Response.json({ chain_id: chainId, base: 0, head, finalized: head, peers: 1, head_age_secs: 1 });
    }
    const u = new URL(address);
    if (u.origin === testOrigin) {
      const req = new Request(address, init);
      if (u.pathname === "/.well-known/cafeca-configuration") return configuration(req);
      const op = u.pathname === "/.well-known/openid-configuration" ? "configuration" : u.pathname.split("/").at(-1);
      assert.ok(["par", "token", "jwks", "status", "configuration"].includes(op));
      return (req.method === "POST" ? POST : GET)(req, { params: Promise.resolve({ op }) });
    }
    assert.equal(u.origin, url);
    return request(address, { ...init, redirect: "error" });
  });
  const f = await soloFixture();
  const p = f.body.pilot;
  const anchor = f.site.anchor, release = hashOf(f.body);
  const { deployer, members } = f.plans;
  const budget = BigInt(p.budgetWei);
  await client.setBalance({ address: deployer.address, value: budget });
  const ready = async () => Number(await client.getBlockNumber({ cacheTime: 0 }));
  const health = async () => {
    const block = await client.getBlock();
    const height = Number(block.number);
    writeFileSync("node.health", JSON.stringify({ at: Date.now(), healthySince: Date.now() - 360_000,
      height, hash: block.hash, tip: height, ok: true, peers: 1 }));
    return { height, hash: block.hash };
  };
  const certified = (topic, body) => ({ body, proofs: [f.contract.sign(topic, body)] });
  const keys = await f.install();
  mkdirSync("ledger", { mode: 0o700 });
  mkdirSync("deployment-inbox", { mode: 0o700 });
  const receive = (slot, topic, input) => {
    const { reference } = publishDelivery(slot, input, f.body);
    assert.deepEqual(reference, { slot, digest: hashOf(input) });
    assert.deepEqual(deliveryState(slot, f.body).reference, reference);
    assert.throws(() => resolveDelivery({ topic, candidate: input }));
    return resolveDelivery({ topic, candidate: reference }).candidate;
  };
  let total = 0n;
  for (const [revision, kind] of ["wallet", "owner"].entries()) {
    await health();
    const plan = p[kind];
    const built = program(plan, chainId);
    const input = certified("deployment", { anchor, release, revision, chainId, genesis, issued: Date.now(),
      expires: Date.now() + 3600_000, plan, digest: built.digest, completed: [] });
    await f.approve("deploy", receive(kind, "deploy", input));
    const order = (await read()).activation.order;
    assert.equal(verifiedOrder(order, f.body).built.digest, built.digest);
    assert.throws(() => verifiedOrder({ ...order, decision: { ...order.decision, reason: "異動" } }, f.body));
    const sigs = {};
    for (const { council } of built.steps) if (council) {
      sigs[council.digest] = await Promise.all(members.slice(0, 2).map(k => k.signMessage({ message: { raw: council.digest } })));
    }
    if (kind === "wallet") {
      const bad = structuredClone(sigs);
      Object.values(bad)[0].reverse();
      await assert.rejects(unsignedBatch(built, 0, chainId, bad), /COUNCIL_SIGNATURES_REQUIRED/);
    }
    const unsigned = await unsignedBatch(built, 0, chainId, sigs);
    const signed = await Promise.all(unsigned.map(tx => deployer.signTransaction(tx)));
    const hashes = await Promise.all(signed.map((raw, i) => verifyRaw(built, i, chainId, raw)));
    const dispatch = { order: hashOf(order), anchor, release, issued: Date.now(), expires: order.decision.expires, hashes };
    const authorization = f.site.certificate("dispatch", dispatch);
    authorization.proofs.push(f.worker.sign("dispatch", dispatch));
    const packet = { order, authorization, signed };
    const approved = await dispatchProof(packet, anchor);
    assert.equal(approved.pin, planPin(p));
    await assert.rejects(dispatchProof({ ...packet, signed: [] }, anchor));
    const send = (submit, pin = approved.pin) => deliver(client, built, chainId, [], approved.steps, "ledger",
      approved.expires, ready, submit, pin);
    assert.equal((await send(false)).sent, 0);
    const result = await send(true);
    assert.deepEqual(result.receipts, hashes);
    assert.equal(result.sent, kind === "wallet" ? 29 : 1);
    await assert.rejects(send(false, hashOf("new-budget")), /PILOT_PLAN_LOCKED/);
    await delay(2600);
    const head = await health();
    const receipts = await reconcile(client, p, kind, result.receipts, head);
    await assert.rejects(recheckReceipts(client, p, kind, { ...receipts, feeWei: "0" }, head), /PILOT_RECEIPT_MISMATCH/);
    await assert.rejects(reconcile(client, p, kind, hashes.slice(1), head), /PILOT_RECEIPTS_REQUIRED/);
    total += built.principal + BigInt(receipts.feeWei);
    const binding = { anchor, release, revision, block: head.height, blockHash: head.hash,
      issued: Date.now(), expires: Date.now() + 3600_000, receipts };
    if (kind === "wallet") {
      await assert.rejects(reconcile(client, p, kind, [...hashes].reverse(), head));
      const d = deployment({ ...built.wallet, chainId, genesisHash: genesis, startBlock: receipts.first }, chainId);
      const evidence = await inspectAt(client, d, plan.roles, BigInt(head.height), head.hash);
      assert.equal(Object.keys(evidence.code).length, 22);
      const { code, events, walletVector } = evidence;
      const content = { ...binding, deployment: d, roles: plan.roles, code, events, walletVector };
      process.env.CAFECA_DEPLOYMENT = JSON.stringify(d);
      await assert.rejects(previewOperation("import", certified("contracts", { ...content, deployment: { ...d, startBlock: d.startBlock + 1 } })), /PILOT_HISTORY_REQUIRED/);
      assert.throws(() => publishDelivery("contracts", certified("contracts", { ...content, receipts: { ...receipts, hashes: [] } }), f.body));
      await f.approve("import", receive("contracts", "import", certified("contracts", content)));
      await assert.rejects(requireLiveContracts(await read()), /RELOAD_REQUIRED/);
      process.env.CAFECA_ACTIVE_REVISION = "1";
      await update(s => {
        s.keyDirectoryDeployment = deploymentTag(d);
        s.keyDirectorySync = { lastBlock: head.height };
      });
      const action = { action: "readback", deployment: publicDeployment(d), revision: 1 };
      await approveOperation(f.first.intent(f.staff, "activation", action), action);
      assert.equal((await requireLiveContracts(await read())).version, 1);
    } else {
      const factory = built.ownerFactory;
      const code = verifyArtifact("CafecaBorgOwnerFactory", await client.getCode({ address: factory }), { protocol });
      const result = { ...binding, factory, code, protocol, previous: null };
      assert.throws(() => publishDelivery("factory", certified("owner", { ...result, factory: deployer.address }), f.body));
      await f.approve("borg", receive("factory", "borg", certified("owner", result)));
      await requireOwner(await read());
    }
  }
  assert.equal(budget - await client.getBalance({ address: deployer.address }), total);
  assert.ok(total <= budget);
  t.diagnostic("已確認本機 30 筆收據，總支出 " + total + " wei，未使用站外金鑰。");
  await health();
  await acceptance(t, f, keys);
});

// Info: (20261226 - Luphia) 驗收資料僅存在暫存站。十個 SDK 案例走真正的機構 API，其他查核用合成摘要測試報告綁定，不聲稱實站通過。
async function acceptance(t, f, keys) {
  const { staff, first, backup, body, approve } = f;
  const release = hashOf(body), scope = "openid";
  const devices = { A: device(testOrigin), B: device(testOrigin), C: device(testOrigin) };
  const accepted = [];
  for (const redirect of callbacks) {
    const input = { name: "試辦機構" + accepted.length, login: "A", redirect, evidence: "test-id" };
    const challenge = domainChallenge(staff.id, input, undefined, undefined, { release, key: hashOf(first.credentialId) });
    const payload = { action: "confirm", proof: challenge.proof };
    const intent = backup.intent(staff, "client", payload);
    const c = await confirmClient(staff.id, challenge.proof, async () => [[challenge.value]],
      s => currentApprover(s, intent, "client", payload), hashOf(backup.credentialId));
    accepted.push({ issuer: testOrigin, redirect, clientId: c.id, secret: c.secret });
  }
  const state = await read();
  const clients = accepted.map(c => liveClient(directory(state), c.clientId));
  const wallet = state.activation.contracts.current.deployment;
  const tags = testerTags(Object.values(devices).map(d => d.coordinates), wallet);
  const input = { epoch: 0, anchor: f.site.anchor, release, issuer: testOrigin, keys, scope,
    parties: clients.map(c => party(c, state, scope)), contracts: state.activation.contracts.current.decision.digest, expires: Date.now() + 600_000, target: null, pilot: null };
  const certified = (topic, body) => ({ body, proofs: [f.acceptance.sign(topic, body)] });
  const trial = prepareAcceptance(input, tags);
  const register = d => registerIdentity({ ...d.coordinates, kind: "v3", revision: 1, credentialId: d.credentialId,
    rpIdHash: "0x" + hash(new URL(testOrigin).hostname) });
  await assert.rejects(register(devices.A));
  await assert.rejects(previewOperation("pilot", certified("pilot", { ...trial, contracts: null })), /CONTRACT_EVIDENCE_CHANGED/);
  const run = await approve("pilot", certified("pilot", trial));
  await assert.rejects(register(device(testOrigin)));
  const accounts = [];
  for (const d of Object.values(devices)) accounts.push(await register(d));
  await assert.rejects(privatePermission(await read(), clients[0], "openid l2", accounts[0]));
  await assert.rejects(privatePermission(await read(), clients[1], "openid receipt", accounts[1]));
  const runner = institution => ({
    institution,
    async authorize(url, label, allow) {
      const ref = new URL(url).searchParams.get("request_uri").slice(uriPrefix.length);
      const { clientId } = institution;
      const view = await preview(ref, clientId);
      assert.equal(view.scope, scope);
      const assertion = allow ? devices[label].prove(view.challenge) : undefined;
      return (await consent({ ref, clientId, scope, approve: allow, assertion })).redirect;
    },
  });
  const reports = [];
  for (const site of accepted) reports.push(await runSite(runner(site), run));
  const reference = { ...input, pilot: run };
  const sdk = mergeInstitutions(reference, reports);
  assert.throws(() => mergeInstitutions(reference, [reports[0], reports[0]]));
  assert.throws(() => mergeInstitutions({ ...reference, pilot: hashOf(1).slice(0, 43) }, reports));
  const collision = structuredClone(reports);
  collision[1].tags[1] = collision[0].tags[1];
  assert.throws(() => mergeInstitutions(reference, collision));
  for (const hidden of [...accounts, ...accepted.map(a => a.secret)]) assert.ok(!JSON.stringify(reports).includes(hidden));
  assert.equal(sdk.checks.sitesDistinct, 3);
  assert.equal(sdk.checks.accountsDistinct, 6);
  assert.equal(sdk.outstanding.length, 22);
  const manual = { run, scope, sdkDigest: hashOf(sdk),
    evidence: Object.fromEntries(sdk.outstanding.map(k => [k, { passed: 1, failed: 0, digest: hashOf(["fixture", k]) }])) };
  const summary = await activationStatus(staff);
  for (const c of summary.clients) {
    assert.deepEqual(c.options[0].progress, { total: 4, distinct: 3, cancelled: 1, ready: true });
    const text = JSON.stringify(c);
    for (const hidden of [...accounts, ...tags.testers, ...accepted.map(a => a.secret)]) assert.ok(!text.includes(hidden));
  }
  for (const [i, c] of clients.entries()) {
    const target = { ...input, epoch: i + 1, target: c.id, pilot: run };
    const result = prepareAcceptance(target, tags, { sdk, manual });
    const wrong = structuredClone(result);
    wrong.report.checks.consent = 1;
    await assert.rejects(previewOperation("private", certified("private", wrong)), /PILOT_SDK_COUNTS/);
    await approve("private", certified("private", result));
  }
  const verified = await activationStatus(staff);
  assert.ok(verified.clients.every(c => c.options[0].status === "trial" && c.options[0].passed === 32));
  const pause = { action: "pause", epoch: verified.epoch };
  await approveOperation(first.intent(staff, "activation", pause), pause);
  await assert.rejects(privatePermission(await read(), clients[0], scope, accounts[0]));
  await assert.rejects(privatePermission(await read(), clients[1], scope, accounts[0]));
  t.diagnostic("兩家機構各完成 4 次兌換及 1 次取消，共 6 個不同代號。另測合成報告逐站核准及立即停發。");
}

async function runSite(runner, run) {
  let report, cookie;
  const { institution, authorize } = runner;
  const serve = pilotSite(institution, run, data => { report = data; });
  const origin = new URL(institution.redirect).origin;
  const call = async (url, body, alter = {}) => {
    const headers = { cookie: cookie ?? "", origin, "content-type": "application/x-www-form-urlencoded", ...alter };
    const response = await serve(new Request(new URL(url, origin), { method: body ? "POST" : "GET", body, headers }));
    const fresh = response.headers.get("set-cookie");
    if (fresh) {
      assert.match(fresh, /Secure; HttpOnly; SameSite=Lax/);
      cookie = fresh.split(";")[0];
    }
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    return response;
  };
  const next = async () => {
    const html = await (await call("/")).text();
    const csrf = html.match(/name="csrf" value="([\w-]{43})"/)?.[1];
    assert.ok(csrf);
    assert.equal((await call("/next", "csrf=" + csrf, { origin: "https://elsewhere.example" })).status, 403);
    const response = await call("/next", "csrf=" + csrf);
    assert.equal(response.status, 303);
    return response.headers.get("location");
  };
  assert.equal((await call("/")).status, 303);
  assert.equal(await next(), "/");
  for (const label of ["A", "B", "C", "A", "deny"]) {
    const url = await next();
    assert.equal(new URL(url).origin, institution.issuer);
    const callback = await authorize(url, label === "deny" ? "A" : label, label !== "deny");
    assert.equal((await call(callback, undefined, { cookie: "" })).headers.get("location"), "/invalid");
    const response = await call(callback);
    assert.equal(response.headers.get("location"), "/");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal((await call(callback)).headers.get("location"), "/invalid");
  }
  assert.match(await (await call("/")).text(), /驗收已完成/);
  assert.ok(report);
  return report;
}
