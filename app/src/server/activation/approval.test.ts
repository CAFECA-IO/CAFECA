import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { administrators, encode } from "../../test/station";
import { env } from "../env";
import { verifyAudit } from "../audit";
import { directory } from "../federation/vault";
import { read, update } from "../store";
import { approvalPayload, decide, release } from "./approval";
import { confirmDirectory, directoryReview, installDirectory, keyVersion } from "./directory";
import { flushEnrollmentAudit } from "./enrollment";
import { hashOf } from "./trust";

test("只有經雙人名冊核准的兩位管理員能分別簽署，部署改版、篡改或複用證據均無效", async () => {
  const { first, second } = await administrators();
  const review = directoryReview(await read(), { keys: hashOf("keys") });
  const request = (id: string | null) => approvalPayload("directory", { keys: hashOf("keys") }, review.base, "建立目錄", id);
  const p = request(null);
  const start = await update(s => decide(s, first.key.intent(first.staff, "activation", p), p, review));
  assert.ok(start.pending);
  const vote = request(start.pending.id);
  await assert.rejects(update(s => decide(s, first.key.intent(first.staff, "activation", vote), vote, review)), { status: 403 });
  const changed = { ...vote, reason: "內容已變更" };
  await assert.rejects(update(s => decide(s, second.key.intent(second.staff, "activation", changed), changed, review)), { status: 409 });
  process.env.CALOUD_COMMIT = "2".repeat(40);
  assert.throws(release);
  process.env.CALOUD_COMMIT = "1".repeat(40);
  const { decision } = await update(s => decide(s, second.key.intent(second.staff, "activation", vote), vote, review));
  assert.equal(decision?.author, first.staff.id);
  assert.equal(decision?.approver, second.staff.id);
  await assert.rejects(update(s => decide(s, second.key.intent(second.staff, "activation", vote), vote, review)), { status: 409 });
});

test("停機建立目錄需新備份及正確稽核鏈，保留原管理員，錯鑰和目錄遺失都不可重建", async () => {
  const { first, second, anchor, certificate } = await administrators();
  const secret = () => randomBytes(32).toString("hex");
  Object.assign(process.env, { CAFECA_KEY_VERSION: "v1", CAFECA_FEDERATION: "private", CAFECA_IDENTITY_VAULT_KEY: secret(),
    CAFECA_RECORD_SECRET: secret(), LOGIN_SIGNING_KEY: secret(), DISCLOSURE_SIGNING_KEY: secret(), CRON_SECRET: secret(), KEY_BACKEND: "local" });
  const candidate = { keys: await keyVersion() };
  const initial = await read();
  assert.throws(() => directoryReview({ ...initial, handles: { test: "0x00" } }, candidate));
  const review = directoryReview(initial, candidate);
  const propose = approvalPayload("directory", candidate, review.base, "核對後建立", null);
  const { pending } = await update(s => decide(s, first.key.intent(first.staff, "activation", propose), propose, review));
  const vote = { ...propose, proposal: pending!.id };
  await update(async s => {
    const { decision } = await decide(s, second.key.intent(second.staff, "activation", vote), vote, review);
    s.activation!.directory = { decision: decision!, ...candidate };
  });
  await flushEnrollmentAudit();
  const s = await read();
  const ticket = {
    anchor, operation: pending!.id, snapshot: hashOf(s), audit: (await verifyAudit()).head, restore: hashOf("restore"),
    ...candidate, issued: Date.now(), expires: Date.now() + 60_000, verified: "stopped-and-restored",
  };
  process.env.CAFECA_INSTALL_DIRECTORY = encode(certificate("directory", { ...ticket, audit: hashOf("wrong") }));
  await assert.rejects(installDirectory(), /AUDIT_CHANGED/);
  process.env.CAFECA_INSTALL_DIRECTORY = encode(certificate("directory", ticket));
  await installDirectory();
  const after = await read();
  assert.ok(after.activation?.directory?.installed);
  assert.deepEqual(after.staff, s.staff);
  assert.deepEqual(directory(after).clients, []);
  await installDirectory();
  await confirmDirectory(after);
  await assert.rejects(confirmDirectory({ ...after, federation: undefined }), /RECOVER_EXISTING_DIRECTORY/);
  assert.throws(() => directoryReview(after, candidate));
  process.env.CAFECA_IDENTITY_VAULT_KEY = secret();
  await assert.rejects(confirmDirectory(after), /RECHECK_KEY_VERSION/);
});

test("託管站台部署、代送與存證分離，單一密鑰未配置時不使用部署者金鑰", () => {
  Object.assign(process.env, { CALOUD_ENV: "production", DEPLOYER_PRIVATE_KEY: "0x" + "1".repeat(64),
    ANCHOR_PRIVATE_KEY: "", OPERATOR_PRIVATE_KEY: "" });
  assert.throws(env.operatorKey);
  assert.throws(env.anchorKey);
  process.env.OPERATOR_PRIVATE_KEY = "0x" + "2".repeat(64);
  assert.equal(env.operatorKey(), process.env.OPERATOR_PRIVATE_KEY);
  process.env.ANCHOR_PRIVATE_KEY = process.env.OPERATOR_PRIVATE_KEY;
  assert.throws(env.anchorKey);
  assert.throws(env.operatorKey);
});
