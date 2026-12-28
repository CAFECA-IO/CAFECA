import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, readdirSync } from "node:fs";
import { soloFixture } from "@/test/pilot";
import { read } from "../store";
import { release, trustDigest } from "./approval";
import { approveOperation } from "./console";
import { grantFile, inbox, outbox, writeEntry } from "./web-files";
import { checkDeploymentKeys, rehearsalExclusion, rehearsalStatus } from "./web-rehearsal";
import { hashOf } from "./trust";

async function uncommissioned() {
  const f = await soloFixture();
  await f.install();
  for (const dir of [inbox(), outbox()]) mkdirSync(dir, { mode: 0o700 });
  process.env.CAFECA_DEPLOYMENT_MODE = "web-v1";
  f.body.trust = trustDigest();
  f.publish();
  const r = release();
  const query = async () => rehearsalStatus(await read(), f.staff, r);
  const step = async () => ({ action: "check-keys", release: hashOf(r), id: (await query()).id });
  return { ...f, r, query, step };
}

test("部署前核對兩把 Passkey 不產生決議、交易憑據或可供派送的檔案", async () => {
  const { staff, first, backup, query, step } = await uncommissioned();
  const original = (await read()).activation;
  const one = await step();
  assert.equal(one.id, null);
  assert.equal(rehearsalExclusion(one, staff), undefined);
  const proof = first.intent(staff, "activation", one);
  assert.deepEqual(await checkDeploymentKeys(proof, one), { verified: 1, transactions: 0 });
  await assert.rejects(checkDeploymentKeys(proof, one));
  const two = await step();
  assert.ok(two.id);
  assert.equal(rehearsalExclusion(two, staff), hashOf(proof.proof.credentialId));
  assert.throws(() => rehearsalExclusion({ ...two, id: "wrong" }, staff));
  assert.throws(() => rehearsalExclusion({ ...two, release: hashOf("other") }, staff));
  assert.throws(() => rehearsalExclusion({ ...two, topic: "deploy" }, staff));
  await assert.rejects(checkDeploymentKeys(first.intent(staff, "activation", two), two), /另一把/);
  await assert.rejects(checkDeploymentKeys(backup.intent(staff, "activation", { ...two, action: "pause" }), two));
  const check = backup.intent(staff, "activation", two);
  await assert.rejects(approveOperation(check, two));
  assert.deepEqual(await checkDeploymentKeys(check, two), { verified: 2, transactions: 0 });
  assert.equal((await query()).complete, true);
  await assert.rejects(checkDeploymentKeys(backup.intent(staff, "activation", two), two));
  assert.deepEqual((await read()).activation, original);
  assert.deepEqual(readdirSync(inbox()), []);
  assert.deepEqual(readdirSync(outbox()), []);
});

test("演練不能沿用逾期第一把憑證，出現限定授權即關閉驗證", async t => {
  const { staff, first, backup, r, query, step } = await uncommissioned();
  const one = await step();
  await checkDeploymentKeys(first.intent(staff, "activation", one), one);
  const two = await step();
  const time = t.mock.method(Date, "now", () => (r.issued + 310_000));
  try {
    assert.equal((await query()).id, null);
    await assert.rejects(checkDeploymentKeys(backup.intent(staff, "activation", two), two));
  } finally { time.mock.restore(); }
  writeEntry(inbox(), grantFile(r), { invalid: true });
  await assert.rejects(query());
  await assert.rejects(checkDeploymentKeys(backup.intent(staff, "activation", two), two));
  assert.deepEqual(readdirSync(outbox()), []);
});
