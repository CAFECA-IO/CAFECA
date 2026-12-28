import assert from "node:assert/strict";
import { test } from "node:test";
import { chmodSync, linkSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { webFixture } from "../../test/web-deployment";
import { read, update } from "../store";
import { throttle } from "./enrollment";
import { hashOf } from "./trust";
import { release } from "./approval";
import { deliveryState, publishDelivery } from "./delivery";
import { verifyPlan } from "./deployment";
import { checkGovernance, openCommission } from "./web-authority";
import { prepareCommission } from "./web-commission";
import { grantFile, inbox, outbox, policyVault, readEntry, writeEntry } from "./web-files";
import { gate, publishGate, siteGate } from "./web-gate";
import { awaitIssued, checkMandate, mandate, verifyMandate } from "./web-mandate";
import { progress, report, requireDeliveryReady } from "./web-progress";
import { signerRequest } from "./web-signer";
import { loadVotes } from "./web-votes";
import { heartbeatLifetime } from "@/lib/deployment-progress";

test("簽署與派送時鐘只允許等待，不接受未來或異常的簽發時間", async () => {
  const at = Date.now() + 80;
  await awaitIssued(at);
  assert(Date.now() >= at);
  for (const bad of [Date.now() + 10_000, 0, Number.NaN, "now", null]) await assert.rejects(awaitIssued(bad), /WEB_CLOCK/);
});

test("管理員可連續核對兩批工單與設定，單一階段及全站超額仍拒絕", () => {
  const phases = ["preview", "challenge", "confirmation"] as const;
  for (let i = 0; i < 12; i++) for (const phase of phases) throttle("local", "web-test", phase);
  for (const phase of phases) assert.throws(() => throttle("local", "web-test", phase), { status: 429 });
  for (let i = 39; i < 120; i++) throttle("another-" + i, "web-test", "preview");
  assert.throws(() => throttle("final", "web-test", "challenge"), { status: 429 });
  for (let i = 0; i < 12; i++) throttle("local", "other-test");
  assert.throws(() => throttle("local", "other-test"), { status: 429 });
});

// Info: (20261228 - Luphia) 只建立臨時帳戶和治理憑據。受託簽署者沒有通用簽名操作，測試不需要網路。
test("網頁開站的公開授權鎖定同一個人、兩把不同密鑰、兩個合約計畫與六次治理操作", async () => {
  const { r, m, vault, pkg, input, f, signatures } = await webFixture();
  assert.deepEqual(verifyMandate(pkg.certificate, r), m);
  assert.equal(m.devices.length, 2);
  assert.equal(Object.keys(signatures).length, 6);
  assert.equal(pkg.certificate.proofs.length, 4);
  const secrets = Object.values(signatures).flat();
  for (const data of [JSON.stringify(pkg), JSON.stringify(readEntry(inbox(), grantFile(r))),
    ...readdirSync(policyVault()).map(name => readFileSync(join(policyVault(), name), "utf8"))]) {
    assert(secrets.every(item => !data.includes(item)));
    assert(!/PRIVATE KEY|credentialId|sessionVersion|userHandle|rawTransaction/.test(data));
  }
  for (const change of [{ operator: hashOf("other") }, { v: 2 }, { anchor: hashOf("other") },
    { release: hashOf("other") }, { expires: r.expires + 1 }, { signer: f.contract.x },
    { devices: m.devices.slice(1) }, { devices: [...m.devices].reverse() },
    { devices: m.devices.map(d => ({ ...d, point: m.devices[0].point })) },
    { plan: { ...m.plan, genesis: "0x" + hashOf("other") } },
    { plan: { ...m.plan, owner: { ...m.plan.owner, nonce: 30 } } },
    { plan: { ...m.plan, wallet: { ...m.plan.wallet, maxFee: "30000001" } } }])
    assert.throws(() => checkMandate(Object.assign({}, m, change), r));
  assert.throws(() => verifyMandate({ ...pkg.certificate, proofs: pkg.certificate.proofs.slice(1) }, r));
  assert.throws(() => verifyMandate({ ...pkg.certificate, body: { ...m, governance: hashOf("other") } }, r));
  assert.throws(() => openCommission({ ...vault, wrap: Buffer.alloc(32) }, r, m));
  assert.throws(() => openCommission(vault, r, { ...m, signer: f.worker.x }));
  const [key] = Object.keys(signatures);
  const missing = { ...signatures };
  delete missing[key];
  await assert.rejects(prepareCommission(r, input, missing));
  await assert.rejects(prepareCommission(r, { ...input, recipient: { ...input.recipient, publicKey: "A".repeat(512) } }, signatures));
  await assert.rejects(checkGovernance(m, { ...signatures, [key]: [secrets[0], secrets[0]] }));
  const changed = { ...signatures, [key]: [secrets[0], secrets[0]] };
  await assert.rejects(prepareCommission(r, input, changed));
  assert.throws(() => writeEntry(inbox(), grantFile(r), pkg.certificate, true), /EEXIST/);
  writeEntry(inbox(), grantFile(r), { ...pkg.certificate, body: { ...m, expires: Date.now() + 5_000 } });
  assert.throws(() => mandate(r), /SIGNATURE/);
});

test("隔離端拒絕跳批、偽造進度、過期站台、停權及未核准交易", async () => {
  const { m, vault, ask, r } = await webFixture();
  assert.deepEqual(await ask({ action: "health" }), { scope: hashOf(m), stage: "wallet" });
  await assert.rejects(ask({ action: "plan", kind: "owner", completed: [] }), /WEB_STAGE/);
  await assert.rejects(ask({ action: "plan", kind: "wallet", completed: [`0x${hashOf("fake")}`] }), /WEB_PREFIX/);
  await assert.rejects(ask({ action: "execute", kind: "wallet", approved: hashOf(null) }), /WEB_STATION/);
  await assert.rejects(signerRequest({ ...vault, role: "claim" }, { action: "health" }), /WEB_VAULT/);
  await assert.rejects(ask(Object.assign({ action: "health" as const }, { payload: "arbitrary" })), /UNEXPECTED_FIELDS/);
  assert.throws(loadVotes, /WEB_PROOF_REQUIRED/);
  const input = await ask({ action: "plan", kind: "wallet", completed: [] });
  const { b } = verifyPlan(input, r);
  assert.equal(b.plan.kind, "wallet");
  const { reference } = publishDelivery("wallet", input, r);
  assert.equal(deliveryState("wallet", r).state, "ready");
  assert.equal(progress(m, "wallet").phase, "offline");
  assert.throws(() => requireDeliveryReady(r, "deploy", input), /WEB_NOT_READY/);
  report(m, { kind: "wallet", phase: "review", digest: reference.digest, confirmed: 0 });
  assert.deepEqual(requireDeliveryReady(r, "deploy", input), m);
  assert.throws(() => requireDeliveryReady(r, "import", input), /WEB_NOT_READY/);
  assert.throws(() => requireDeliveryReady(r, "deploy", b), /WEB_NOT_READY/);
  const current = progress(m, "wallet");
  assert.equal(progress(m, "wallet", current.at + heartbeatLifetime).phase, "offline");
  assert.equal(progress(m, "wallet", current.at + heartbeatLifetime).digest, null);
  report(m, { kind: "wallet", phase: "sending", confirmed: 30 });
  assert.throws(() => progress(m, "wallet"), /WEB_PROGRESS/);
  const s = await read();
  const open = siteGate(s, r, m);
  writeEntry(outbox(), "gate.json", { ...open, at: Date.now() - 19_000 });
  assert.throws(() => gate(m), /WEB_STATION/);
  writeEntry(outbox(), "gate.json", { ...open, at: Date.now() + 60_000 });
  await assert.rejects(ask({ action: "health" }), /WEB_STATION/);
  await update(st => { Object.values(st.staff!)[0].active = false; });
  await publishGate();
  assert.throws(() => gate(m), /WEB_STATION/);
  delete process.env.CAFECA_DEPLOYMENT_MODE;
  assert.throws(release, /RELEASE_UNVERIFIED/);
});

test("交接檔禁止跨卷連結、硬連結、公開權限及路徑穿越", async () => {
  await webFixture();
  const dir = outbox();
  for (const name of ["../test.json", "/file.json", "x.json.tmp", ".meta.json"]) {
    assert.throws(() => writeEntry(dir, name, { ok: 1 }), /WEB_VOLUME/);
  }
  const path = join(dir, "test.json");
  writeEntry(dir, "test.json", { v: 1 });
  chmodSync(path, 0o644);
  assert.throws(() => readEntry(dir, "test.json"), /WEB_FILE/);
  chmodSync(path, 0o600);
  symlinkSync(path, join(dir, "other.json"));
  assert.throws(() => readEntry(dir, "other.json"), /WEB_FILE/);
  linkSync(path, join(dir, "linked.json"));
  assert.throws(() => readEntry(dir, "test.json"), /WEB_FILE/);
  assert.throws(() => readEntry(dir, "linked.json"), /WEB_FILE/);
});
