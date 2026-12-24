import assert from "node:assert/strict";
import { test } from "node:test";
import { enrollmentDigest } from "@/lib/key-change";
import { authenticator, memoryStore, origin, participant } from "../../test/identity-fixtures";
import { checkSession, opaqueId, startSession } from "../access";
import { applyKeyChange, cancelEnrollment, enrollmentStatus, inspectEnrollment, requestEnrollment, verifyEnrollment } from "./enrollment";

function setup() {
  const s = memoryStore();
  s.pairings = {};
  const old = participant(s, 1), device = authenticator();
  const token = opaqueId(), data = { ...device, name: "備用憑證" };
  const { id, exp } = requestEnrollment(s, origin, data, token);
  const digest = enrollmentDigest(origin, id, { ...data, exp }, device.credentialId);
  const sig = device.assertion(digest).sig;
  const verify = () => verifyEnrollment(s, origin, id, token, sig);
  const fields = () => inspectEnrollment(s, old.actor, origin, id).fields;
  return { s, device, old, token, data, id, digest, sig, verify, fields };
}

test("裝置配對要證明新舊兩把憑證，核准包含新憑證、標籤及配對，掃碼者看不到身分結果", () => {
  const { s, old, device, token, id, digest, sig, verify, fields } = setup();
  assert.throws(fields, /尚未確認/);
  assert.throws(() => verifyEnrollment(s, origin, id, "wrong", sig), /找不到/);
  assert.throws(() => verifyEnrollment(s, origin, id, token, old.assertion(digest).sig), /剛建立/);
  assert.throws(() => verifyEnrollment(s, origin, id, token, device.assertion(digest, 1).sig), /剛建立/);
  verify();
  assert.throws(verify, /已使用/);
  const hidden = old.approve("security.add", { ...fields(), name: "另一把金鑰" });
  assert.throws(() => applyKeyChange(s, old.actor, origin, "add", device.keyId, id, hidden), /已變更/);
  const proof = old.approve("security.add", fields());
  const submit = () => applyKeyChange(s, old.actor, origin, "add", device.keyId, id, proof);
  submit();
  assert.throws(submit, /已使用/);
  assert.throws(() => enrollmentStatus(s, id), /找不到/);
  assert.equal(enrollmentStatus(s, id, token).address, old.address);
  const linked = startSession(s, old.address, device.keyId, opaqueId());
  const remove = old.approve("security.remove", { keyId: device.keyId });
  applyKeyChange(s, old.actor, origin, "remove", device.keyId, "", remove);
  assert.throws(() => checkSession(s, linked), /失效/);
  assert.equal(enrollmentStatus(s, id, token).status, "expired");
  assert.throws(() => applyKeyChange(s, old.actor, origin, "remove", old.keyId, "", remove), /其他有效/);
  assert(checkSession(s, old.actor));
});

test("取消、過期、原站變動、掛失與卡片管控不得透過配對加入", () => {
  for (const rule of ["cancel", "expired", "origin", "lost", "card"]) {
    const { s, old, device, token, id, verify, fields } = setup();
    verify();
    const proof = old.approve("security.add", fields());
    if (rule === "cancel") cancelEnrollment(s, id, token);
    if (rule === "expired") s.pairings[id].exp = 1;
    if (rule === "origin") s.pairings[id].origin = "https://elsewhere.test";
    if (rule === "lost") s.lostCredentials = { [old.id]: { [device.keyId]: Date.now() } };
    if (rule === "card") s.identityKeys![old.id].master = { keyClass: 2 } as never;
    assert.throws(() => applyKeyChange(s, old.actor, origin, "add", device.keyId, id, proof), /配對|掛失|卡/);
    assert.equal(s.identityKeys![old.id][device.keyId], undefined);
  }
});
