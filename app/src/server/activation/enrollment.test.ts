import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { device, encode, fixture, origin } from "../../test/station";
import { verifyAudit } from "../audit";
import { inviteStaff, manageStaff, staffStatus } from "../kyc-review";
import { read, update } from "../store";
import { controlRecord, currentFileDigest, reserveWrite, startStation } from "./control";
import { beginEnrollment, checkRegistration, finishEnrollment, flushEnrollmentAudit, retryConfirmation } from "./enrollment";
import { registeredKey, siteOrigin, verifyStaffProof } from "./passkey";
import { startRecovery } from "./recovery";
import { hashOf, station } from "./trust";

async function pending(code: string, kind: "first" | "invite" = "first", key = device()) {
  const first = await beginEnrollment(kind, code, origin, "測試");
  const attempt = await checkRegistration(first.nonce, origin, key.register(first.publicOptions.challenge));
  const finish = () => finishEnrollment(attempt.nonce, origin, key.prove(attempt.publicOptions.challenge));
  return { finish, first, attempt, key };
}

test("完整註冊及驗證只接受本站、同源、UV 與一次性 challenge，拒絕竄改和舊計數", async () => {
  await fixture();
  const key = device(), challenge = randomBytes(32).toString("base64url");
  for (const reg of [
    key.register(challenge, 65), key.register(challenge, 68), key.register(challenge, 69, { crossOrigin: true }),
    key.register(challenge, 69, { topOrigin: origin }), key.register(challenge, 69, { type: "webauthn.get" }),
    key.register(challenge, 69, {}, "other.example"), key.register(challenge, 69, { origin: "https://other.example" }),
    key.register("other"), { ...key.register(challenge), id: device().credentialId },
  ]) await assert.rejects(registeredKey(reg, origin, challenge, "handle"), { status: 401 });
  const pk = await registeredKey(key.register(challenge), origin, challenge, "handle");
  for (const proof of [key.prove(challenge, 1), key.prove(challenge, 4), key.prove("other"), key.prove(challenge, 5, { crossOrigin: true }),
    key.prove(challenge, 5, { type: "webauthn.create" }), { ...key.prove(challenge), userHandle: "wrong" },
    { ...device().prove(challenge), credentialId: pk.credentialId }])
    await assert.rejects(verifyStaffProof(pk, proof, origin, challenge), { status: 401 });
  const proof = key.prove(challenge);
  await verifyStaffProof(pk, proof, origin, challenge);
  await assert.rejects(verifyStaffProof(pk, proof, origin, challenge), { status: 401 });
  assert.equal(siteOrigin(new Request(origin, { headers: { origin } })), origin);
  for (const v of ["", "https://other.example"]) assert.throws(() => siteOrigin(new Request(origin, { headers: { origin: v } })));
  assert.throws(() => siteOrigin(new Request(origin, { headers: { origin, "sec-fetch-site": "same-site" } })));
});

test("雙人簽署的授權綁環境、控制卷與流水號，重啟與移除設定均不能延長期限", async () => {
  const { body, keys, profile, setting } = await fixture();
  const { armed } = controlRecord();
  await startStation(read);
  assert.equal(controlRecord().armed, armed);
  for (const code of ["never-accept", setting, "x".repeat(32)]) await assert.rejects(beginEnrollment("first", code, origin), { status: 401 });
  process.env.CAFECA_ADMIN_SETUP = "v2." + encode({ body, proofs: [keys[0].sign("claim", body), keys[0].sign("claim", body)] });
  assert.equal((await staffStatus()).bootstrap, false);
  await assert.rejects(startStation(read), /AUTHORITY_REQUIRED/);
  process.env.CAFECA_ADMIN_SETUP = "";
  await startStation(read);
  process.env.CAFECA_ADMIN_SETUP = setting;
  await startStation(read);
  assert.equal((await staffStatus()).bootstrap, false);
  process.env.CALOUD_ENV = "verify";
  assert.throws(station);
  assert.equal((await staffStatus()).bootstrap, false);
  process.env.CALOUD_ENV = "production";
  process.env.CAFECA_STATION = encode({ ...profile, generation: 2 });
  await assert.rejects(startStation(read));
});

test("取消試登入不建立帳號，並行首次認領只有一位人員及一次稽核，舊快照不能重開", async () => {
  const { code } = await fixture();
  const a = await pending(code);
  const b = await pending(code);
  const next = retryConfirmation(a.attempt.nonce, origin);
  await assert.rejects(a.finish(), { status: 410 });
  assert.equal((await read()).staff, undefined);
  const results = await Promise.allSettled([
    finishEnrollment(next.nonce, origin, a.key.prove(next.publicOptions.challenge)), b.finish(),
  ]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(controlRecord().claimed, true);
  assert.deepEqual(Object.values((await read()).staff!).map(s => s.roles), [["admin"]]);
  assert.equal((await staffStatus()).setup, "complete");
  await flushEnrollmentAudit();
  const audit = await verifyAudit();
  assert.ok(audit.ok && audit.count === 1);
  for (const file of ["data/store.json", "data/audit/audit.jsonl", "deployments/.cafeca-control"])
    assert.ok(!readFileSync(file, "utf8").includes(code));
  writeFileSync("data/store.json", "{}");
  await assert.rejects(read(), /STORAGE_LOCKED/);
  await assert.rejects(startStation(read), /STORAGE_LOCKED/);
});

test("人員操作需本人重新驗證，邀請碼逾權、重放、換人、停用及最後管理員刪除均拒絕", async () => {
  const { code } = await fixture();
  const { finish, key } = await pending(code);
  const admin = await finish();
  const invite = { action: "invite", name: "管理二", roles: ["admin"] };
  const permit = key.intent(admin, "staff", invite);
  await assert.rejects(inviteStaff(permit, { ...invite, roles: ["kyc"] }), { status: 409 });
  await assert.rejects(inviteStaff(permit, invite), { status: 409 });
  const remove = { action: "active", staffId: admin.id, active: false };
  await assert.rejects(manageStaff(key.intent(admin, "staff", remove), remove), { status: 409 });
  const addRole = { action: "roles", staffId: admin.id, roles: ["admin", "kyc"] };
  await assert.rejects(manageStaff(key.intent(admin, "staff", addRole), addRole), { status: 403 });
  const privileged = { ...invite, roles: ["kyc"] };
  await assert.rejects(inviteStaff(key.intent(admin, "staff", privileged), privileged));
  const token = await inviteStaff(key.intent(admin, "staff", invite), invite);
  await assert.rejects(pending(token.code, "invite", key), { status: 409 });
  const second = await pending(token.code, "invite");
  const other = await second.finish();
  await assert.rejects(pending(token.code, "invite"), { status: 401 });
  const otherDevice = { action: "invite", staffId: other.id };
  await assert.rejects(inviteStaff(key.intent(admin, "staff", otherDevice), otherDevice), { status: 403 });
  const revoke = { ...remove, staffId: other.id };
  const next = await inviteStaff(second.key.intent(other, "staff", invite), invite);
  await manageStaff(key.intent(admin, "staff", revoke), revoke);
  await assert.rejects(pending(next.code, "invite"), { status: 401 });
  await assert.rejects(inviteStaff(second.key.intent(other, "staff", invite), invite), { status: 403 });
});

test("停寫或兩卷提交中斷後只承認保留的候選檔，拒絕原檔被替換", async () => {
  await fixture();
  const s = await read();
  const raw = JSON.stringify(s);
  writeFileSync("data/store.json.tmp", raw);
  reserveWrite(s, raw, hashOf(s), currentFileDigest());
  await assert.rejects(read(), /CONTROL_RECOVERY_REQUIRED/);
  await startStation(read);
  assert.deepEqual(await read(), s);
  await assert.rejects(update(() => writeFileSync("data/store.json", "{}")), /SNAPSHOT_CHANGED/);
  await assert.rejects(startStation(read), /RECOVER_WRITE_JOURNAL/);
});

test("兩位保管人核准復原只更換指定管理員的裝置，原人員 ID、角色和已用紀錄延續", async () => {
  const { code, anchor, certificate } = await fixture();
  const a = await pending(code);
  const admin = await a.finish();
  const token = randomBytes(24).toString("base64url");
  const body = { anchor, snapshot: hashOf(await read()), target: admin.id, serial: randomBytes(16).toString("hex"),
    restore: hashOf("restored"), verified: "restore-and-replace-staff-key", issued: Date.now(), expires: Date.now() + 60_000, digest: hashOf(token) };
  process.env.CAFECA_ADMIN_RECOVERY = encode(certificate("recovery", body));
  await startRecovery();
  await flushEnrollmentAudit();
  assert.equal((await staffStatus()).setup, "recovery");
  const b = await pending(token, "invite");
  const after = await b.finish();
  assert.equal(after.id, admin.id);
  assert.deepEqual(after.roles, admin.roles);
  assert.deepEqual(after.passkeys.map(k => k.credentialId), [b.key.credentialId]);
  await startRecovery();
  await assert.rejects(pending(code));
  await assert.rejects(pending(token, "invite"));
  assert.equal((await staffStatus()).setup, "complete");
});
