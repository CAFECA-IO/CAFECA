import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("多個沙盒共用一個退出監聽器，程序結束後清除所有沙盒", () => {
  const root = mkdtempSync(join(tmpdir(), "cafeca-cleanup-"));
  try {
    const child = spawnSync(process.execPath, ["--import", "tsx", "--eval", `
      const { sandbox } = require("./src/test/sandbox.ts");
      const before = process.listenerCount("exit");
      const dirs = Array.from({ length: 16 }, () => sandbox());
      process.stdout.write(JSON.stringify({ dirs, added: process.listenerCount("exit") - before }));
    `], {
      cwd: join(import.meta.dirname, "../.."),
      env: { HOME: root, TMPDIR: root, PATH: process.env.PATH, NODE_ENV: "test" },
      encoding: "utf8",
    });
    assert.equal(child.status, 0, child.stderr);
    assert.doesNotMatch(child.stderr, /MaxListenersExceededWarning/);
    const { dirs, added } = JSON.parse(child.stdout) as { dirs: string[]; added: number };
    assert.equal(added, 1);
    assert.equal(new Set(dirs).size, 16);
    for (const dir of dirs) assert.equal(existsSync(dir), false);
    assert.ok(existsSync(root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
