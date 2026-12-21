import assert from "node:assert/strict";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { dataset, folder, pair } from "@/test/migration";
import { controlFor } from "./control";
import { paths, sha, type Pair } from "./model";
import { envelope } from "./transport";

// Info: (20261221 - Luphia) 在測試沙箱用實際的稽核寫入器產生紀錄，目標原卷和候選卷各自隔離。
delete process.env.CAFECA_DEPLOYMENT;
delete process.env.CAFECA_MIGRATION_PIN;
const stop = () => assert.fail();
const history = () => readFileSync(join(paths().original, "audit/audit.jsonl"), "utf8");

function setup(text: string) {
  const dir = folder();
  const p: Pair = { ...pair().target, rehearsalOnly: true };
  const log = join(dir.original, "audit/audit.jsonl");
  mkdirSync(join(dir.original, "audit"));
  writeFileSync(log, text);
  const digest = sha(text);
  const command = (value = digest, revision = 0, site = p) =>
    envelope(
      site,
      "preserve-audit",
      revision,
      JSON.stringify({ hostname: "cafeca.io", confirm: "preserve-audit", digest: value }),
    );
  return { p, dir, log, digest, command };
}

test("只有演練目標維運可確認匿名失敗稽核。摘要必須相符，原卷停寫、重送與重啟維持相同狀態", async () => {
  const { writeAudit } = await import("../audit");
  const { operator } = await import("./operator");
  const { requireEmpty, targetAudit } = await import("./inventory");
  const { cleanTarget } = await import("./readiness");
  await writeAudit({ who: "anonymous", action: "staff.bootstrap.fail" });
  await writeAudit({ who: "anonymous", action: "staff.login.fail", reason: "這把 Passkey 不是管理後台人員的 Passkey" });
  const text = history();
  const { p, dir, log, digest, command } = setup(text);
  assert.throws(() => requireEmpty(dir.original), /TARGET_NOT_EMPTY/);
  const expected = { count: 2, login: 1, bootstrap: 1, other: 0, digest, eligible: true };
  assert.deepEqual(targetAudit(dir.original), expected);
  const status = () => operator(p, envelope(p, "status", 0), stop, dir);
  const before = await status();
  assert.ok("occupied" in before && before.occupied && "audit" in before.occupied);
  assert.deepEqual(before.occupied.audit, expected);
  assert.deepEqual(before.problems, ["TARGET_NOT_EMPTY"]);
  assert.ok(!JSON.stringify(before).includes("Passkey"));
  for (const site of [
    { ...p, rehearsalOnly: undefined },
    { ...p, side: "source" as const },
  ]) {
    await assert.rejects(operator(site, command(digest, 0, site), stop, dir), /REHEARSAL_ONLY/);
    assert.throws(() => cleanTarget(dir, site, digest), /REHEARSAL_ONLY/);
  }
  await assert.rejects(operator(p, command("none"), stop, dir), /CONFIRMATION_REQUIRED/);
  await assert.rejects(operator(p, command("a".repeat(64)), stop, dir), /TARGET_AUDIT_CHANGED/);
  await assert.rejects(operator(p, command(digest, 2), stop, dir), /STALE_REVISION/);
  assert.equal(controlFor(p, dir).revision, 0);
  assert.equal(existsSync(join(dir.original, ".migration-fence")), false);
  const req = command();
  for (let i = 0; i < 2; i++) {
    const accepted = await operator(p, req, stop, dir);
    assert.equal(accepted.phase, "PREFLIGHT");
    assert.equal(accepted.revision, 1);
    assert.equal(accepted.epoch, 0);
  }
  assert.equal(controlFor(p, dir).preservedAudit, digest);
  assert.equal(readFileSync(log, "utf8"), text);
  assert.equal(readFileSync(join(dir.original, ".migration-fence"), "utf8"), p.id);
  assert.equal(existsSync(dir.candidate), false);
  cleanTarget(dir, p);
  const after = await status();
  assert.ok("problems" in after);
  assert.deepEqual(after.problems, []);
  assert.equal(after.preservedAudit, digest);
  await assert.rejects(operator(p, command(digest, 1), stop, dir), /JOB_CONFLICT/);
  assert.throws(() => requireEmpty(dir.original), /TARGET_NOT_EMPTY/);
  writeFileSync(join(dir.original, "store.json"), JSON.stringify(dataset()));
  assert.throws(() => cleanTarget(dir, p), /TARGET_NOT_EMPTY/);
  unlinkSync(join(dir.original, "store.json"));
  await writeAudit({ who: "anonymous", action: "staff.bootstrap.fail" });
  writeFileSync(log, history());
  assert.throws(() => cleanTarget(dir, p), /TARGET_AUDIT_CHANGED/);
  unlinkSync(log);
  assert.throws(() => cleanTarget(dir, p), /TARGET_AUDIT_CHANGED/);
  renameSync(join(dir.original, "audit"), join(dir.original, "../moved"));
  assert.throws(() => cleanTarget(dir, p), /TARGET_AUDIT_CHANGED/);
});

test("拒絕其他操作、附加欄位、無效稽核鏈、混入檔案和連結，不回傳任何原始紀錄", async () => {
  const { writeAudit } = await import("../audit");
  const { operator } = await import("./operator");
  const { targetAudit } = await import("./inventory");
  await writeAudit({ who: "anonymous", action: "staff.login.fail", reason: "unexpected" });
  await writeAudit({ who: "anonymous", action: "staff.bootstrap.fail", extra: "private" });
  await writeAudit({ who: "test-user", action: "staff.bootstrap" });
  const text = history();
  const { p, dir, log, command } = setup(text);
  const report = targetAudit(dir.original);
  assert.equal(report?.eligible, false);
  assert.equal(report?.other, 3);
  const status = await operator(p, envelope(p, "status", 0), stop, dir);
  assert.doesNotMatch(JSON.stringify(status), /test-user|unexpected|private/);
  await assert.rejects(operator(p, command(), stop, dir), /TARGET_AUDIT_CHANGED/);
  assert.equal(controlFor(p, dir).revision, 0);
  for (const bad of [text.replace("test-user", "someone"), text.slice(0, -1), text + "{}\n", "\n"]) {
    writeFileSync(log, bad);
    assert.throws(() => targetAudit(dir.original), /AUDIT_MISMATCH/);
  }
  writeFileSync(log, text);
  const other = join(dir.original, "audit/other");
  writeFileSync(other, "");
  assert.throws(() => targetAudit(dir.original), /TARGET_NOT_EMPTY/);
  unlinkSync(other);
  const copy = join(dir.original, "../copy");
  renameSync(log, copy);
  symlinkSync(copy, log);
  assert.throws(() => targetAudit(dir.original), /INVALID_FILE/);
  unlinkSync(log);
  linkSync(copy, log);
  assert.throws(() => targetAudit(dir.original), /INVALID_FILE/);
});
