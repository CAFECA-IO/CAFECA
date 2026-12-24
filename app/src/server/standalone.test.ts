import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sandbox } from "../test/sandbox";

const root = sandbox();

test("standalone 建置後拒收環境檔和執行期掛載資料，日誌不包含檔名或內容", () => {
  const script = fileURLToPath(new URL("../../scripts/check-standalone.mjs", import.meta.url));
  const run = (dir: string) => spawnSync(process.execPath, [script], { cwd: dir, encoding: "utf8",
    env: { PATH: process.env.PATH, NODE_ENV: "test", CAFECA_STANDALONE: "1" } });
  for (const [i, name] of ["", "data", "data-next", "migration-control", ".env.production", "document.env"].entries()) {
    const dir = join(root, "build" + i);
    const out = join(dir, ".next/standalone");
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "server.js"), "test");
    if (name) writeFileSync(join(out, name), "SYNTHETIC_PRIVATE_VALUE");
    const { status, stderr } = run(dir);
    if (!name) assert.equal(status, 0);
    else {
      assert.equal(status, 1);
      assert.match(stderr, /STANDALONE_UNSAFE_OUTPUT/);
      assert(!stderr.includes("SYNTHETIC_PRIVATE_VALUE") && !stderr.includes(name));
    }
  }
});
