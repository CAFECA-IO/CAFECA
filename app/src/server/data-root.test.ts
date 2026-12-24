import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { frozen, startupLocked } from "./data-root";
import { launchGateProblems } from "./mode";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "cafeca-storage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("單站資料只允許本機目錄，舊版配對、掛載及停寫標記仍會上鎖", t => {
  const root = fixture(t);
  assert.equal(frozen(root, {}), false);
  for (const key of ["MOUNT", "PAIR", "PIN", "ROLE", "PROJECT"])
    assert.equal(frozen(root, { ["CAFECA_MIGRATION_" + key]: "1" }), true);
  for (const dir of ["data", "data-next", "migration-control"]) {
    const path = join(root, dir);
    symlinkSync(root, path);
    assert.equal(frozen(root, {}), true);
    unlinkSync(path);
    mkdirSync(path);
    assert.equal(frozen(root, {}), false);
    for (const mark of dir === "data" ? [".maintenance", ".migration-fence"] : ["pending"]) {
      writeFileSync(join(path, mark), "");
      assert.equal(frozen(root, {}), true);
      unlinkSync(join(path, mark));
    }
  }
});

test("鎖定中啟動的程序不能繞過啟動檢查自動開站", t => {
  const root = fixture(t), env = {};
  mkdirSync(join(root, "data"));
  const file = join(root, "data/.maintenance");
  writeFileSync(file, "");
  assert.ok(startupLocked(root, env));
  unlinkSync(file);
  assert.equal(frozen(root, env), true);
  assert.equal(startupLocked(root, {}), false);
});

test("正式模式要求目前和下一把簽發者都使用 HSM，拒絕示範協定與未校準自動核准", () => {
  const safe = { PUBLIC_ORIGIN: "https://id.example", CRON_SECRET: "test", CAFECA_ALLOW_NO_BOOTSTRAP: "1", KEY_BACKEND: "pkcs11" };
  assert.deepEqual(launchGateProblems(safe), []);
  for (const change of [{ KEY_BACKEND: "local", KEY_BACKEND_NEXT: "pkcs11" }, { KEY_BACKEND_NEXT: "local" },
    { CAFECA_FEDERATION: "demo" }, { KYC_AUTO_APPROVE: "true" }]) assert.ok(launchGateProblems({ ...safe, ...change }).length);
});
